import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const temp = await fs.mkdtemp(join(tmpdir(), "sidequest-consumer-"));

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd ?? temp,
    encoding: "utf8",
    env: { ...process.env, SIDEQUEST_NO_SPAWN: "1" },
    stdio: options.capture === false ? "inherit" : "pipe",
  });
}

try {
  const packed = JSON.parse(
    run("npm", ["pack", "--json", "--pack-destination", temp], { cwd: root }),
  );
  const filename = packed[0]?.filename;
  if (!filename) throw new Error("npm pack returned no filename");
  const tarball = join(temp, filename);

  await fs.writeFile(
    join(temp, "package.json"),
    JSON.stringify({ name: "sidequest-consumer", private: true, type: "module" }, null, 2),
  );
  run("npm", ["install", tarball, "--no-audit", "--no-fund", "--ignore-scripts"]);

  const bin = join(
    temp,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "sidequest-mcp.cmd" : "sidequest-mcp",
  );

  const version = run(bin, ["--version"]).trim();
  if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error(`Unexpected version output: ${version}`);

  for (const command of ["daemon", "tui", "web", "status", "doctor", "init"]) {
    const output = run(bin, [command, "--help"]);
    if (!output.includes("Usage: sidequest-mcp")) {
      throw new Error(`${command} --help did not print usage`);
    }
  }

  const init = run(bin, ["init", "--print"]);
  const parsed = JSON.parse(init);
  if (parsed.mcpServers?.sidequest?.args?.includes("sidequest-mcp") !== true) {
    throw new Error("init --print did not emit the expected MCP config");
  }

  process.stdout.write(`Packed consumer fixture passed for sidequest-mcp@${version}.\n`);
} finally {
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
