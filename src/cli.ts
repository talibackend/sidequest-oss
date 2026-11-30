#!/usr/bin/env node
import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import { buildInitConfig, supportedClients, type ClientName } from "./cli/init.js";
import { ensureDaemon, fetchHealth, DaemonClient } from "./daemon/client.js";
import { readRuntimeFile } from "./daemon/discovery.js";
import { startDaemon } from "./daemon/server.js";
import { SidequestError, toTypedError } from "./shared/errors.js";
import { canonicalWorkspace, sidequestPaths } from "./store/paths.js";
import { VERSION } from "./version.js";

const HELP = `sideQuest — turn agent wait time into useful engineering work

Usage: sidequest-mcp [command] [options]

Commands:
  (default)        Start the MCP stdio bridge (auto-starts the daemon)
  daemon           Start the local daemon in the foreground
  tui              Attach the interactive terminal view
  web              Print a one-time link to the local web view
  status           Show daemon, session, and OpenVisio health
  doctor           Diagnose the daemon and OpenVisio connection
  init             Write an example MCP client configuration

Options:
  -h, --help       Show help
  -v, --version    Show version

daemon options:
  --workspace <path>   Workspace to own (default: current directory)
  --port <port>        Port to bind on 127.0.0.1 (default: random)

web options:
  --no-open            Print the URL without opening a browser

init options:
  --client <name>      generic | claude-desktop | cursor | vscode (default: generic)
  --print              Print the example configuration instead of writing it
  --force              Overwrite an existing sidequest-mcp.json
`;

interface ParsedArgs {
  command: string;
  flags: Map<string, string | boolean>;
  positionals: string[];
}

function parseArgs(argv: string[]): ParsedArgs {
  const first = argv[0] ?? "";
  const command = first.startsWith("-") ? "" : first;
  const rest = command ? argv.slice(1) : argv;
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? "";
    if (token.startsWith("--")) {
      const [name, inline] = token.slice(2).split("=");
      if (!name) continue;
      if (inline !== undefined) {
        flags.set(name, inline);
      } else if (
        name === "print" ||
        name === "force" ||
        name === "no-open" ||
        name === "help" ||
        name === "version"
      ) {
        flags.set(name, true);
      } else {
        const value = rest[index + 1];
        if (value === undefined || value.startsWith("--")) {
          throw new SidequestError("INVALID_INPUT", `Option --${name} requires a value.`);
        }
        flags.set(name, value);
        index += 1;
      }
    } else if (token === "-h") {
      flags.set("help", true);
    } else if (token === "-v") {
      flags.set("version", true);
    } else {
      positionals.push(token);
    }
  }
  return { command, flags, positionals };
}

function stringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const value = flags.get(name);
  return typeof value === "string" ? value : undefined;
}

async function runDaemon(flags: Map<string, string | boolean>): Promise<void> {
  const workspace = resolve(stringFlag(flags, "workspace") ?? process.cwd());
  const port = Number(stringFlag(flags, "port") ?? "0");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new SidequestError("INVALID_INPUT", "--port must be an integer between 0 and 65535.");
  }
  const daemon = await startDaemon({ workspace, port });
  process.stdout.write(
    `sideQuest daemon listening on ${daemon.url} for ${daemon.workspace} (pid ${process.pid}).\n`,
  );
  await new Promise<void>((resolvePromise) => {
    const shutdown = (): void => {
      void daemon.close().finally(() => resolvePromise());
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function runStatus(): Promise<number> {
  const paths = sidequestPaths();
  const workspace = await canonicalWorkspace(process.cwd());
  const runtimeFile = paths.runtimeFile(workspace);
  const runtime = await readRuntimeFile(runtimeFile);
  if (!runtime) {
    process.stdout.write(`Daemon: not running for ${workspace}\n`);
    return 1;
  }
  const health = await fetchHealth(runtime);
  if (!health) {
    process.stdout.write(
      `Daemon: stale runtime file at ${runtimeFile} (pid ${runtime.pid}, port ${runtime.port})\n`,
    );
    return 1;
  }
  const client = new DaemonClient(runtime);
  const snapshot = await client.snapshot();
  const unread = snapshot.alerts.filter(
    (alert) => alert.status === "pending" || alert.status === "seen",
  ).length;
  process.stdout.write(
    [
      `Daemon: ${health.status} (pid ${health.pid}, port ${runtime.port})`,
      `Workspace: ${health.workspace}`,
      `State: ${health.state}`,
      `OpenVisio: ${health.openvisio.status}`,
      `Session: ${snapshot.session ? snapshot.session.status : "none"}`,
      `Engagement: ${snapshot.session?.engagement ?? "idle"}`,
      `Unread alerts: ${unread}`,
      `Sequence: ${snapshot.seq}`,
    ].join("\n") + "\n",
  );
  return 0;
}

async function runDoctor(): Promise<number> {
  const client = await ensureDaemon({ workspace: process.cwd() });
  const health = await client.health();
  const openvisio = await client.probeIntelligence();
  const lines = [
    "sideQuest doctor",
    "────────────────",
    `Daemon: ${health.status} (pid ${health.pid}, ${client.url})`,
    `Workspace: ${health.workspace}`,
    `State: ${health.state}`,
    `OpenVisio: ${openvisio.status}`,
  ];
  if (openvisio.status === "ok") {
    lines.push(
      `OpenVisio tools: ${openvisio.toolCount ?? 0}${
        openvisio.verifiedTool ? ` (verified ${openvisio.verifiedTool})` : ""
      }`,
    );
  } else if (openvisio.error) {
    lines.push(`  ${openvisio.error.code}: ${openvisio.error.message}`);
    lines.push(`  Configure OpenVisio in ${sidequestPaths().configFile} (see docs/openvisio.md).`);
    lines.push("  sideQuest will not index the repository as a fallback.");
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function runInit(flags: Map<string, string | boolean>): Promise<void> {
  const requested = (stringFlag(flags, "client") ?? "generic") as ClientName;
  if (!supportedClients().includes(requested)) {
    throw new SidequestError(
      "INVALID_INPUT",
      `Unknown client ${requested}. Use one of: ${supportedClients().join(", ")}.`,
    );
  }
  const config = buildInitConfig(requested);

  if (flags.get("print") && requested === "generic") {
    process.stdout.write(config.content);
    return;
  }

  if (requested !== "generic") {
    process.stdout.write(
      [
        `Example configuration for ${config.client}:`,
        `Target: ${config.path}`,
        "",
        config.content,
        "Merge this entry into the client configuration yourself; sideQuest does not overwrite it.",
      ].join("\n"),
    );
    return;
  }

  const target = resolve(process.cwd(), config.path);
  if (!flags.get("force")) {
    try {
      await fs.access(target);
      throw new SidequestError(
        "CONFLICT",
        `${target} already exists. Pass --force to overwrite it.`,
      );
    } catch (error) {
      if (error instanceof SidequestError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  await fs.writeFile(target, config.content, { encoding: "utf8", mode: 0o644 });
  process.stdout.write(
    `Wrote ${target}.\nMerge the mcpServers entry into your MCP client configuration.\n`,
  );
}

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.flags.get("version") || parsed.command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (parsed.flags.get("help") || parsed.command === "help") {
    process.stdout.write(HELP);
    return 0;
  }

  switch (parsed.command) {
    case "":
      await import("./mcp/main.js").then((module) => module.runStdioBridge());
      return 0;
    case "daemon":
      await runDaemon(parsed.flags);
      return 0;
    case "tui": {
      const module = await import("./tui/main.js");
      await module.runTui();
      return 0;
    }
    case "web": {
      const module = await import("./web/main.js");
      await module.runWebCommand({ open: !parsed.flags.get("no-open") });
      return 0;
    }
    case "status":
      return runStatus();
    case "doctor":
      return runDoctor();
    case "init":
      await runInit(parsed.flags);
      return 0;
    default:
      process.stderr.write(`Unknown command: ${parsed.command}\n\n${HELP}`);
      return 1;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const typed = toTypedError(error);
    process.stderr.write(`${typed.code}: ${typed.message}\n`);
    process.exitCode = 1;
  });
