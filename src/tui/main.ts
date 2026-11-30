import { randomUUID } from "node:crypto";
import { ensureDaemon, type DaemonClient } from "../daemon/client.js";
import type { ViewSnapshot } from "../shared/schema.js";

const ALT_SCREEN_ON = "\x1b[?1049h";
const ALT_SCREEN_OFF = "\x1b[?1049l";
const CURSOR_HIDE = "\x1b[?25l";
const CURSOR_SHOW = "\x1b[?25h";
const CLEAR = "\x1b[2J\x1b[H";

function formatSnapshot(snapshot: ViewSnapshot): string {
  const session = snapshot.session;
  const unread = snapshot.alerts.filter(
    (alert) => alert.status === "pending" || alert.status === "seen",
  ).length;
  const lines = [
    "sideQuest — terminal view (Phase 0 spike)",
    "────────────────────────────────────────────",
    `Daemon:      ${snapshot.health.daemon}   OpenVisio: ${snapshot.health.openvisio}`,
    `Session:     ${session ? session.status : "none"}`,
    `Workspace:   ${session?.workspace ?? "(no active session)"}`,
    `Engagement:  ${session?.engagement ?? "idle"}`,
    `Wait since:  ${session ? new Date(session.startedAt).toLocaleTimeString() : "—"}`,
    `Alerts:      ${unread} unresolved`,
    `Quests:      ${snapshot.quests.length}`,
    `Sequence:    ${snapshot.seq}`,
    "",
    "Keys: [s] start wait  [e] end wait  [p] quiet mode  [r] refresh  [g] views  [q] quit",
    "",
    snapshot.recommendationStatus === "idle"
      ? "Waiting for an agent session. Recommendations arrive in Phase 2–3."
      : `Recommendations: ${snapshot.recommendationStatus}`,
  ];
  return lines.join("\n");
}

async function printOnce(client: DaemonClient): Promise<void> {
  const snapshot = await client.snapshot();
  process.stdout.write(`${formatSnapshot(snapshot)}\n`);
}

export async function runTui(): Promise<void> {
  const client = await ensureDaemon({ workspace: process.cwd() });

  if (process.env.SIDEQUEST_TUI_ONCE === "1" || !process.stdin.isTTY || !process.stdout.isTTY) {
    await printOnce(client);
    return;
  }

  let snapshot = await client.snapshot();
  let message = "Connected to daemon.";
  let closed = false;
  const abort = new AbortController();

  const render = (): void => {
    process.stdout.write(`${CLEAR}\x1b[1m${formatSnapshot(snapshot)}\x1b[0m\n\n${message}\n`);
  };

  const dispatch = async (action: unknown): Promise<void> => {
    try {
      const result = await client.act({ requestId: randomUUID(), action });
      if (result.ok) {
        snapshot = result.snapshot;
        message = result.summary;
      } else {
        message = `${result.error.code}: ${result.error.message}`;
      }
    } catch (error) {
      message = error instanceof Error ? error.message : "Action failed.";
    }
    render();
  };

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    abort.abort();
    process.stdin.setRawMode(false);
    process.stdout.write(`${CURSOR_SHOW}${ALT_SCREEN_OFF}`);
    process.exit(0);
  };

  process.stdout.write(`${ALT_SCREEN_ON}${CURSOR_HIDE}`);
  render();

  void client
    .subscribe((event) => {
      if (event.event === "snapshot") {
        snapshot = event.data;
        render();
      }
    }, abort.signal)
    .catch(() => {
      if (!closed) {
        message = "Event stream disconnected. Press [r] to refresh.";
        render();
      }
    });

  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (key: string) => {
    void (async () => {
      if (key === "q" || key === "\u0003") {
        cleanup();
        return;
      }
      if (key === "s") {
        await dispatch({
          type: "start_wait",
          input: { workspace: process.cwd(), filesInFlight: [] },
        });
        return;
      }
      if (key === "e") {
        await dispatch({ type: "end_wait" });
        return;
      }
      if (key === "p") {
        const next = !snapshot.preferences.quietMode;
        await dispatch({ type: "update_preferences", patch: { quietMode: next } });
        return;
      }
      if (key === "r") {
        try {
          snapshot = await client.snapshot();
          message = "Snapshot refreshed.";
        } catch {
          message = "Refresh failed. Is the daemon running?";
        }
        render();
        return;
      }
      if (key === "g") {
        message = "Run `sidequest-mcp web` in another terminal for the browser view.";
        render();
      }
    })();
  });

  process.once("SIGINT", cleanup);
  process.once("SIGTERM", cleanup);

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
