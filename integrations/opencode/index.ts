import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";

/**
 * sideQuest OpenCode plugin.
 *
 * OpenCode calls these hooks without asking the model, so sideQuest sees agent
 * work even when the model never calls an MCP tool. The plugin only reports
 * lifecycle events; sideQuest still never edits code or approves a request.
 *
 * Configure in opencode.json(c):
 *
 * {
 *   "plugins": [
 *     { "package": "@your-scope/opencode-sidequest", "options": { "command": ["sidequest-mcp"] } }
 *   ]
 * }
 *
 * `command` is a prefix such as ["node", "/path/to/sidequest-mcp/dist/cli.js"]
 * or ["npx", "-y", "sidequest-mcp"]. The plugin appends `hook <event> ...`.
 */

interface SidequestOptions {
  enabled?: boolean;
  command?: string | string[];
  workspace?: string;
}

/**
 * OpenCode V2 runs its server from a compiled `opencode` executable, so
 * `process.execPath` is the OpenCode binary rather than Node. Spawning it with
 * `dist/cli.js` as the first argument makes OpenCode try to parse the script
 * path as one of its own subcommands and fail with a "help requested" error.
 * Only reuse `process.execPath` when it really is a Node runtime.
 */
export function runtimeCommand(
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const name = execPath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (name === "node" || name === "node.exe" || name === "nodejs") return [execPath];
  const override = env.SIDEQUEST_NODE_BIN;
  if (override) return [override];
  // dist/cli.js has a `#!/usr/bin/env node` shebang and needs a real Node.
  return ["node"];
}

export function commandPrefix(
  options: SidequestOptions,
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (Array.isArray(options.command) && options.command.length > 0) return options.command;
  if (typeof options.command === "string" && options.command.length > 0) return [options.command];
  const override = env.SIDEQUEST_MCP_BIN;
  if (override) return [override];
  // Works for both a checkout (integrations/opencode -> dist) and the published
  // package, which ships dist/ beside integrations/.
  const local = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
  if (existsSync(local)) return [...runtimeCommand(execPath, env), local];
  return ["sidequest-mcp"];
}

function extractPath(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  for (const key of ["filePath", "file_path", "path", "file"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  const files = record.files;
  if (Array.isArray(files)) {
    const first = files.find((value) => typeof value === "string");
    if (typeof first === "string") return first;
  }
  return undefined;
}

const FILE_TOOLS = new Set(["edit", "write", "apply_patch", "multiedit", "patch", "create"]);

/** Shape printed by `sidequest-mcp quests --json`. */
export interface QuestReport {
  quests: Array<{
    id: string;
    dedupeKey?: string;
    title: string;
    summary: string;
    type: string;
    estimatedMinutes: number;
  }>;
  web?: { url: string; expiresAt: string; command: string };
  recommendationStatus?: string;
}

export function formatQuestAnnouncement(report: QuestReport): string {
  const count = report.quests.length;
  const lines = [`sideQuest found ${count} quest${count === 1 ? "" : "s"} for this wait:`];
  for (const quest of report.quests) {
    lines.push(`- [${quest.type}] ${quest.title} (~${quest.estimatedMinutes} min)`);
  }
  if (report.web?.url) {
    lines.push(
      "",
      `Quest board (web): ${report.web.url}`,
      "That link is one-time and expires in about ten minutes. Run `sidequest-mcp web` for a fresh link.",
    );
  } else {
    lines.push("", "Run `sidequest-mcp web` to open the quest board.");
  }
  return lines.join("\n");
}

function parseQuestReport(value: string): QuestReport | undefined {
  try {
    const parsed = JSON.parse(value) as Partial<QuestReport>;
    if (!parsed || !Array.isArray(parsed.quests)) return undefined;
    const quests = parsed.quests.filter(
      (quest): quest is QuestReport["quests"][number] =>
        Boolean(quest) &&
        typeof quest.id === "string" &&
        typeof quest.title === "string" &&
        typeof quest.type === "string" &&
        typeof quest.estimatedMinutes === "number",
    );
    return {
      quests,
      ...(parsed.web &&
      typeof parsed.web.url === "string" &&
      typeof parsed.web.expiresAt === "string"
        ? {
            web: {
              url: parsed.web.url,
              expiresAt: parsed.web.expiresAt,
              command:
                typeof parsed.web.command === "string" ? parsed.web.command : "sidequest-mcp web",
            },
          }
        : {}),
      ...(typeof parsed.recommendationStatus === "string"
        ? { recommendationStatus: parsed.recommendationStatus }
        : {}),
    };
  } catch {
    return undefined;
  }
}

export default Plugin.define({
  id: "sidequest",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as SidequestOptions;
    if (options.enabled === false) return;

    const workspace = options.workspace ?? ctx.location.directory;
    const prefix = commandPrefix(options);
    const files = new Set<string>();
    const taskSummaries = new Map<string, string>();

    const signal = (event: string, payload: Record<string, unknown>): Promise<void> => {
      if (!workspace) return Promise.resolve();
      return new Promise<void>((resolvePromise) => {
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn(
            prefix[0] ?? "sidequest-mcp",
            [...prefix.slice(1), "hook", event, "--workspace", workspace, "--source", "opencode"],
            { stdio: ["pipe", "ignore", "pipe"], env: process.env },
          );
        } catch (error) {
          reportFailure(event, error instanceof Error ? error.message : String(error));
          resolvePromise();
          return;
        }

        // The hook command fails soft (exit 0) when the daemon is unavailable.
        // A non-zero exit means the command itself could not run, which is the
        // only case worth surfacing: otherwise sideQuest stays silently inert.
        let stderr = "";
        child.stderr?.on("data", (chunk: Buffer | string) => {
          if (stderr.length < 2000) stderr += String(chunk);
        });
        child.on("error", (error) => {
          reportFailure(event, error.message);
          resolvePromise();
        });

        let timedOut = false;
        // Longer than ensureDaemon's 10s start deadline: the first signal may
        // need to boot the daemon before it can be applied.
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill();
        }, 15_000);
        child.once("exit", (code) => {
          clearTimeout(timer);
          if (timedOut) reportFailure(event, "timed out after 15s");
          else if (code !== 0) reportFailure(event, stderr.trim() || `exit ${code ?? "unknown"}`);
          resolvePromise();
        });
        child.stdin?.end(JSON.stringify(payload));
      });
    };

    let lastFailure = "";
    const reportFailure = (event: string, detail: string): void => {
      const message = `[sidequest] hook "${event}" could not reach the daemon: ${detail}`;
      if (message === lastFailure) return;
      lastFailure = message;
      console.error(message);
    };

    const ANNOUNCE_COOLDOWN_MS = 90_000;
    const announcedKey = new Map<string, string>();
    const announcedAt = new Map<string, number>();

    const readQuests = (): Promise<QuestReport | undefined> =>
      new Promise((resolvePromise) => {
        if (!workspace) {
          resolvePromise(undefined);
          return;
        }
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn(
            prefix[0] ?? "sidequest-mcp",
            [...prefix.slice(1), "quests", "--workspace", workspace, "--json"],
            { stdio: ["ignore", "pipe", "pipe"], env: process.env },
          );
        } catch {
          resolvePromise(undefined);
          return;
        }

        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (chunk: Buffer | string) => {
          if (stdout.length < 200_000) stdout += String(chunk);
        });
        child.stderr?.on("data", (chunk: Buffer | string) => {
          if (stderr.length < 2000) stderr += String(chunk);
        });

        let settled = false;
        let timedOut = false;
        const finish = (report: QuestReport | undefined): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolvePromise(report);
        };
        // Longer than the command's recommendation wait, so a slow OpenVisio
        // pass still produces quests instead of a truncated announcement.
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill();
        }, 20_000);
        child.once("error", () => finish(undefined));
        child.once("exit", (code) => {
          if (timedOut) {
            reportFailure("quests", "timed out after 20s");
            finish(undefined);
            return;
          }
          if (code !== 0) {
            reportFailure("quests", stderr.trim() || `exit ${code ?? "unknown"}`);
            finish(undefined);
            return;
          }
          finish(parseQuestReport(stdout));
        });
      });

    /**
     * Surface the current quest board inside the OpenCode conversation. The
     * message is synthetic so it is visible to the engineer without starting a
     * model turn; delivery is queued so a running agent is not steered.
     */
    const announceQuests = async (sessionID: string): Promise<void> => {
      if (!workspace || !sessionID) return;
      const last = announcedAt.get(sessionID) ?? 0;
      if (Date.now() - last < ANNOUNCE_COOLDOWN_MS) return;

      const report = await readQuests();
      if (!report || report.quests.length === 0) return;

      const key = report.quests
        .map((quest) => quest.dedupeKey ?? quest.title)
        .sort()
        .join("|");
      if (announcedKey.get(sessionID) === key) return;

      announcedAt.set(sessionID, Date.now());
      announcedKey.set(sessionID, key);
      try {
        await ctx.session.synthetic({
          sessionID,
          text: formatQuestAnnouncement(report),
          description: "sideQuest quest board",
          metadata: {
            source: "sidequest",
            questIds: report.quests.map((quest) => quest.id),
          },
          delivery: "queue",
          // Keep the notice visible without waking the agent into a new turn.
          resume: false,
        });
      } catch (error) {
        reportFailure("quests", error instanceof Error ? error.message : String(error));
      }
    };

    const snapshot = (sessionID: string): Record<string, unknown> => ({
      agentTaskId: sessionID,
      ...(taskSummaries.get(sessionID) ? { taskSummary: taskSummaries.get(sessionID) } : {}),
      ...(files.size > 0 ? { filesInFlight: [...files].slice(-50) } : {}),
    });

    // Prompt admission is the earliest reliable "agent work is starting" point.
    await ctx.session.hook("prompt", (event) => {
      const sessionID = String((event as { sessionID?: string }).sessionID ?? "");
      if (sessionID) {
        const text = event.prompt?.text?.trim();
        if (text) taskSummaries.set(sessionID, text.slice(0, 500));
        void signal("session-start", snapshot(sessionID)).then(() => announceQuests(sessionID));
      }
    });

    // Track files the agent is touching so recommendations avoid conflicts.
    await ctx.tool.hook("execute.before", (event) => {
      if (!FILE_TOOLS.has(event.tool)) return;
      const path = extractPath(event.input);
      if (path) files.add(path);
    });

    await ctx.tool.hook("execute.after", (event) => {
      if (event.status !== "completed" || !FILE_TOOLS.has(event.tool)) return;
      const sessionID = String((event as { sessionID?: string }).sessionID ?? "");
      signal("heartbeat", {
        ...(sessionID ? { agentTaskId: sessionID } : {}),
        ...(files.size > 0 ? { filesInFlight: [...files].slice(-50) } : {}),
      });
    });

    const controller = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: [
          "session.execution.started",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
          "session.idle",
          "session.deleted",
          "permission.asked",
          "permission.replied",
        ],
        signal: controller.signal,
      })) {
        const data = event.data as { sessionID?: string };
        const sessionID = String(data.sessionID ?? "");
        if (!sessionID) continue;

        switch (event.type) {
          case "session.execution.started":
            signal("working", snapshot(sessionID));
            break;
          case "session.execution.succeeded":
          case "session.execution.failed":
          case "session.execution.interrupted":
          case "session.idle":
            void signal("session-idle", snapshot(sessionID)).then(() => announceQuests(sessionID));
            break;
          case "session.deleted":
            signal("session-end", { agentTaskId: sessionID });
            announcedKey.delete(sessionID);
            announcedAt.delete(sessionID);
            break;
          case "permission.asked": {
            const permission = event.data as {
              id: string;
              action: string;
              resources: string[];
              message?: string;
            };
            signal("waiting", snapshot(sessionID));
            signal("alert", {
              alert: {
                eventId: `opencode-permission-${permission.id}`,
                agentId: "opencode",
                agentTaskId: sessionID,
                type: "approval_required",
                priority: "attention",
                title: `OpenCode needs permission: ${permission.action}`,
                summary: (permission.message ?? permission.resources.join(", ")).slice(0, 2000),
              },
            });
            break;
          }
          case "permission.replied":
            signal("working", snapshot(sessionID));
            break;
        }
      }
    })().catch(() => undefined);

    return () => controller.abort();
  },
});
