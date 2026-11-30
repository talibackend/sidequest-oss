import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ensureDaemon } from "../daemon/client.js";
import type { ActionResult, ViewSnapshot } from "../shared/schema.js";
import {
  INITIAL_UI,
  activeQuests,
  moveSelection,
  renderApp,
  unresolvedAlerts,
  type TuiUiState,
} from "./app.js";
import { keyToCommand, type TuiCommand } from "./keys.js";

const ALT_SCREEN_ON = "\x1b[?1049h";
const ALT_SCREEN_OFF = "\x1b[?1049l";
const CURSOR_HIDE = "\x1b[?25l";
const CURSOR_SHOW = "\x1b[?25h";
const CLEAR = "\x1b[2J\x1b[H";

function dimensions(): { columns: number; rows: number } {
  return {
    columns: process.stdout.columns ?? 100,
    rows: process.stdout.rows ?? 30,
  };
}

function openBrowser(url: string): boolean {
  const command =
    process.platform === "darwin"
      ? { file: "open", args: [url] }
      : process.platform === "win32"
        ? { file: "cmd", args: ["/c", "start", "", url] }
        : { file: "xdg-open", args: [url] };
  try {
    const child = spawn(command.file, command.args, { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function runTui(): Promise<void> {
  const client = await ensureDaemon({ workspace: process.cwd() });

  if (process.env.SIDEQUEST_TUI_ONCE === "1" || !process.stdin.isTTY || !process.stdout.isTTY) {
    const snapshot = await client.snapshot();
    process.stdout.write(`${renderApp(snapshot, INITIAL_UI, dimensions())}\n`);
    return;
  }

  let snapshot: ViewSnapshot = await client.snapshot();
  let ui: TuiUiState = { ...INITIAL_UI };
  let closed = false;
  const abort = new AbortController();

  const render = (): void => {
    if (closed) return;
    process.stdout.write(`${CLEAR}${renderApp(snapshot, ui, dimensions())}\n`);
  };

  const setMessage = (message: string, isError = false): void => {
    ui = { ...ui, message, messageIsError: isError };
    render();
  };

  const applyResult = (result: ActionResult): void => {
    if (result.ok) {
      snapshot = result.snapshot;
      ui = {
        ...ui,
        mode: "normal",
        pendingQuestId: undefined,
        message: result.summary,
        messageIsError: false,
      };
    } else {
      ui = {
        ...ui,
        mode: "normal",
        pendingQuestId: undefined,
        message: `${result.error.code}: ${result.error.message}`,
        messageIsError: true,
      };
    }
    render();
  };

  const act = async (action: unknown, pendingMessage: string): Promise<void> => {
    setMessage(pendingMessage);
    try {
      const result = await client.act({ requestId: randomUUID(), action });
      applyResult(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Action failed.", true);
    }
  };

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    abort.abort();
    try {
      process.stdin.setRawMode(false);
    } catch {
      // stdin may already be gone.
    }
    process.stdout.write(`${CURSOR_SHOW}${ALT_SCREEN_OFF}`);
    process.exit(0);
  };

  const selectAlert = (): void => {
    const alerts = unresolvedAlerts(snapshot);
    if (alerts.length === 0) return;
    ui = { ...ui, alertCursor: Math.max(0, Math.min(alerts.length - 1, ui.alertCursor)) };
  };

  const handle = (command: TuiCommand): void => {
    switch (command.type) {
      case "quit":
        cleanup();
        return;
      case "move": {
        if (ui.mode === "alerts") {
          const alerts = unresolvedAlerts(snapshot);
          ui = {
            ...ui,
            alertCursor: Math.max(0, Math.min(alerts.length - 1, ui.alertCursor + command.delta)),
          };
          render();
        } else {
          ui = moveSelection(snapshot, ui, command.delta);
          render();
        }
        return;
      }
      case "accept": {
        const quest =
          activeQuests(snapshot).find((item) => item.id === ui.selectedQuestId) ??
          activeQuests(snapshot)[0];
        if (!quest) {
          setMessage("No quest selected.", true);
          return;
        }
        if (quest.status === "accepted") {
          setMessage("That quest is already active.");
          return;
        }
        void act({ type: "accept_quest", questId: quest.id }, "Accepting quest…");
        return;
      }
      case "skip": {
        const quest =
          activeQuests(snapshot).find((item) => item.id === ui.selectedQuestId) ??
          activeQuests(snapshot)[0];
        if (!quest) {
          setMessage("No quest selected.", true);
          return;
        }
        ui = { ...ui, mode: "skip", pendingQuestId: quest.id, showDetail: false };
        render();
        return;
      }
      case "complete": {
        const active = activeQuests(snapshot).find(
          (item) => item.id === (snapshot.session?.activeQuestId ?? ui.selectedQuestId),
        );
        if (!active) {
          setMessage("No active quest to complete.", true);
          return;
        }
        ui = { ...ui, mode: "complete", pendingQuestId: active.id };
        render();
        return;
      }
      case "refresh":
        void act({ type: "recommend", input: { refresh: true } }, "Refreshing recommendations…");
        return;
      case "open_web":
        void handoff();
        return;
      case "alerts":
        ui = { ...ui, mode: "alerts", alertCursor: 0, showDetail: false };
        selectAlert();
        render();
        return;
      case "help":
        ui = { ...ui, mode: "help" };
        render();
        return;
      case "toggle_quiet": {
        const quietMode = !snapshot.preferences.quietMode;
        void act(
          { type: "update_preferences", patch: { quietMode } },
          quietMode ? "Quiet mode on…" : "Quiet mode off…",
        );
        return;
      }
      case "cancel":
        ui = { ...ui, mode: "normal", pendingQuestId: undefined };
        render();
        return;
      case "skip_reason":
        if (ui.pendingQuestId) {
          void act(
            { type: "skip_quest", questId: ui.pendingQuestId, reason: command.reason },
            "Skipping quest…",
          );
        }
        return;
      case "confirm_complete":
        if (ui.pendingQuestId) {
          void act({ type: "complete_quest", questId: ui.pendingQuestId }, "Completing quest…");
        }
        return;
      case "confirm_resolve": {
        const alert = unresolvedAlerts(snapshot)[ui.alertCursor];
        if (alert) void act({ type: "resolve_alert", alertId: alert.id }, "Resolving alert…");
        return;
      }
      case "dismiss_alert": {
        const alert = unresolvedAlerts(snapshot)[ui.alertCursor];
        if (alert) void act({ type: "dismiss_alert", alertId: alert.id }, "Dismissing alert…");
        return;
      }
      case "resolve_alert": {
        const alert = unresolvedAlerts(snapshot)[ui.alertCursor];
        if (!alert) {
          setMessage("No alert selected.", true);
          return;
        }
        ui = { ...ui, mode: "resolve" };
        render();
        return;
      }
      case "noop":
        return;
    }
  };

  const handoff = async (): Promise<void> => {
    setMessage("Creating a one-time web link…");
    try {
      const session = await client.createWebSession();
      const opened = openBrowser(session.url);
      setMessage(
        opened
          ? `Opened the web view. Fallback link (expires ${session.expiresAt}): ${session.url}`
          : `Open this one-time link (expires ${session.expiresAt}): ${session.url}`,
      );
      ui = { ...ui, mode: "normal" };
    } catch (error) {
      setMessage(
        `Could not open the web view: ${error instanceof Error ? error.message : "unknown error"}`,
        true,
      );
    }
  };

  process.stdout.write(`${ALT_SCREEN_ON}${CURSOR_HIDE}`);
  render();

  const subscribe = async (): Promise<void> => {
    while (!closed && !abort.signal.aborted) {
      try {
        await client.subscribe((event) => {
          if (event.event === "snapshot") {
            snapshot = event.data;
            const selected = snapshot.quests.find((quest) => quest.id === ui.selectedQuestId);
            if (!selected) {
              ui = { ...ui, selectedQuestId: activeQuests(snapshot)[0]?.id };
            }
            render();
          }
        }, abort.signal);
      } catch {
        if (closed || abort.signal.aborted) return;
        setMessage("Event stream disconnected. Reconnecting…", true);
      }
      if (closed || abort.signal.aborted) return;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 1200));
      try {
        snapshot = await client.snapshot();
        render();
      } catch {
        // Keep reconnecting; the daemon may be restarting.
      }
    }
  };

  void subscribe();

  const poll = setInterval(() => {
    if (closed) return;
    void client
      .snapshot()
      .then((next) => {
        if (next.seq >= snapshot.seq) {
          snapshot = next;
          render();
        }
      })
      .catch(() => undefined);
  }, 5000);
  poll.unref();

  process.stdout.on("resize", render);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (key: string) => {
    // Flush Arrow keys arrive as one chunk; normal keys as one character.
    handle(keyToCommand(key, ui.mode));
  });

  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);
  process.once("SIGHUP", cleanup);

  await new Promise<void>((resolvePromise) => {
    const timer = setInterval(() => {
      if (closed) {
        clearInterval(timer);
        resolvePromise();
      }
    }, 250);
    timer.unref();
  });
}
