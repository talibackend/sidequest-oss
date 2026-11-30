import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempWorkspace, type TempWorkspace } from "../helpers/temp-fs.js";
import { spawnInPty } from "../helpers/pty.js";
import { CLI_PATH as cli, TSX_ARGS as tsxImport } from "../helpers/tsx.js";
import { workspaceHash } from "../../src/store/paths.js";

interface LineReader {
  next(timeoutMs?: number): Promise<string>;
  lines: string[];
}

function lineReader(stream: NodeJS.ReadableStream): LineReader {
  let buffer = "";
  const lines: string[] = [];
  const waiters: Array<(line: string) => void> = [];
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (line.trim().length > 0) {
        const waiter = waiters.shift();
        if (waiter) waiter(line);
        else lines.push(line);
      }
      index = buffer.indexOf("\n");
    }
  });
  return {
    lines,
    next(timeoutMs = 15_000): Promise<string> {
      const existing = lines.shift();
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => {
          const index = waiters.indexOf(onLine);
          if (index !== -1) waiters.splice(index, 1);
          reject(new Error("Timed out waiting for a stdio line"));
        }, timeoutMs);
        const onLine = (line: string): void => {
          clearTimeout(timer);
          resolvePromise(line);
        };
        waiters.push(onLine);
      });
    },
  };
}

async function send(child: ChildProcessWithoutNullStreams, message: unknown): Promise<void> {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function killDaemonFor(temp: TempWorkspace): Promise<void> {
  try {
    const runtimePath = join(
      temp.home,
      "workspaces",
      workspaceHash(temp.workspace),
      "runtime.json",
    );
    const runtime = JSON.parse(await fs.readFile(runtimePath, "utf8")) as {
      pid: number;
    };
    try {
      process.kill(runtime.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  } catch {
    // No daemon was started.
  }
}

describe("stdio bridge process model", () => {
  it("serves MCP frames while the TUI attaches, with no stdout corruption", async () => {
    const temp = await createTempWorkspace();
    cleanups.push(async () => {
      await killDaemonFor(temp);
      await temp.cleanup();
    });
    const env = { ...process.env, SIDEQUEST_HOME: temp.home };
    const bridge = spawn(process.execPath, [...tsxImport, cli], {
      cwd: temp.workspace,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanups.push(async () => {
      if (!bridge.killed) bridge.kill("SIGTERM");
    });
    const stdout = lineReader(bridge.stdout);
    const stderrChunks: string[] = [];
    bridge.stderr.setEncoding("utf8");
    bridge.stderr.on("data", (chunk: string) => stderrChunks.push(chunk));

    await send(bridge, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "stdio-process-test", version: "1.0.0" },
      },
    });
    const initLine = await stdout.next();
    const init = JSON.parse(initLine) as {
      id: number;
      result: { serverInfo: { name: string } };
    };
    expect(init.id).toBe(1);
    expect(init.result.serverInfo.name).toBe("sidequest-mcp");

    await send(bridge, { jsonrpc: "2.0", method: "notifications/initialized" });

    // Attach the TUI as a separate process on a real PTY while the stdio
    // bridge stays live. The bridge's stdout remains a clean pipe.
    const tui = await spawnInPty(process.execPath, [...tsxImport, cli, "tui"], {
      cwd: temp.workspace,
      env: { ...env, SIDEQUEST_TUI_ONCE: "1" },
    });
    let tuiOutput = "";
    tui.onData((data) => {
      tuiOutput += data;
    });
    const tuiCode = await Promise.race([
      new Promise<number>((resolvePromise) => tui.onExit(resolvePromise)),
      new Promise<number>((_, reject) =>
        setTimeout(() => {
          tui.kill();
          reject(new Error("TUI did not exit"));
        }, 15_000),
      ),
    ]);
    expect(tuiCode, `TUI output: ${tuiOutput}`).toBe(0);
    expect(tuiOutput).toContain("sideQuest");

    await send(bridge, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const toolsLine = await stdout.next();
    const tools = JSON.parse(toolsLine) as {
      id: number;
      result: { tools: Array<{ name: string }> };
    };
    expect(tools.id).toBe(2);
    expect(tools.result.tools.map((tool) => tool.name)).toContain("sidequest_get_status");

    await send(bridge, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "sidequest_get_status", arguments: {} },
    });
    const callLine = await stdout.next();
    const call = JSON.parse(callLine) as {
      id: number;
      result: { structuredContent?: { seq: number } };
    };
    expect(call.id).toBe(3);
    expect(call.result.structuredContent?.seq).toBe(0);

    const allStdout = [...stdout.lines, initLine, toolsLine, callLine];
    for (const line of allStdout) {
      const parsed = JSON.parse(line) as { jsonrpc?: string };
      expect(parsed.jsonrpc).toBe("2.0");
    }
    expect(stderrChunks.join("")).not.toContain("sideQuest — terminal view");
  }, 30_000);
});
