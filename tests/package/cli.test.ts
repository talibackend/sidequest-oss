import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempWorkspace } from "../helpers/temp-fs.js";
import { CLI_PATH as cli, TSX_ARGS as tsxImport } from "../helpers/tsx.js";

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [...tsxImport, cli, ...args], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => stdout.push(chunk));
    child.stderr.on("data", (chunk: string) => stderr.push(chunk));
    child.once("error", reject);
    child.once("exit", (code) => {
      resolvePromise({ code: code ?? 0, stdout: stdout.join(""), stderr: stderr.join("") });
    });
  });
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

describe("CLI surface", () => {
  it("prints help and version", async () => {
    const help = await run(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Commands:");
    expect(help.stdout).toContain("daemon");
    expect(help.stdout).toContain("tui");
    expect(help.stdout).toContain("web");

    const version = await run(["--version"]);
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("supports --help for every subcommand", async () => {
    for (const command of ["daemon", "tui", "web", "quests", "status", "doctor", "init", "hook"]) {
      const result = await run([command, "--help"]);
      expect(result.code, `${command} --help`).toBe(0);
      expect(result.stdout).toContain("Usage: sidequest-mcp");
    }
  });

  it("prints an example MCP client config without writing", async () => {
    const temp = await createTempWorkspace();
    cleanups.push(temp.cleanup);
    const result = await run(["init", "--print"], { cwd: temp.workspace });
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout) as {
      mcpServers: { sidequest: { command: string; args: string[] } };
    };
    expect(parsed.mcpServers.sidequest.command).toBe("npx");
    expect(parsed.mcpServers.sidequest.args).toContain("sidequest-mcp");
    await expect(fs.access(join(temp.workspace, "sidequest-mcp.json"))).rejects.toThrow();
  });

  it("writes init config and refuses to clobber it without --force", async () => {
    const temp = await createTempWorkspace();
    cleanups.push(temp.cleanup);
    const first = await run(["init"], { cwd: temp.workspace });
    expect(first.code).toBe(0);
    const target = join(temp.workspace, "sidequest-mcp.json");
    const content = JSON.parse(await fs.readFile(target, "utf8")) as { mcpServers: unknown };
    expect(content.mcpServers).toBeTruthy();

    const second = await run(["init"], { cwd: temp.workspace });
    expect(second.code).toBe(1);
    expect(second.stderr).toContain("already exists");

    const forced = await run(["init", "--force"], { cwd: temp.workspace });
    expect(forced.code).toBe(0);
  });

  it("reports status as not running without side effects", async () => {
    const temp = await createTempWorkspace();
    cleanups.push(temp.cleanup);
    const result = await run(["status"], {
      cwd: temp.workspace,
      env: { SIDEQUEST_HOME: temp.home, SIDEQUEST_NO_SPAWN: "1" },
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("Daemon: not running");
    await expect(fs.access(join(temp.home, "runtime.json"))).rejects.toThrow();
  });

  it("rejects unknown commands", async () => {
    const result = await run(["frobnicate"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Unknown command");
  });

  it("fails soft on an unknown hook event unless --strict is set", async () => {
    const soft = await run(["hook", "frobnicate"], { env: { SIDEQUEST_NO_SPAWN: "1" } });
    expect(soft.code).toBe(0);
    expect(soft.stderr).toContain("unknown hook event");

    const strict = await run(["hook", "frobnicate", "--strict"], {
      env: { SIDEQUEST_NO_SPAWN: "1" },
    });
    expect(strict.code).toBe(1);
  });
});
