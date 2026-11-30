import { spawn } from "node:child_process";

export interface PtyProcess {
  onData(callback: (data: string) => void): void;
  onExit(callback: (code: number) => void): void;
  kill(): void;
}

export interface PtyOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  cols?: number;
  rows?: number;
}

/**
 * Spawn a command on a real pseudo-terminal. If the native `node-pty` binding is
 * unavailable (for example on an unsupported platform), fall back to a piped
 * child so the suite still exercises process separation.
 */
export async function spawnInPty(
  file: string,
  args: string[],
  options: PtyOptions = {},
): Promise<PtyProcess> {
  try {
    const pty = await import("node-pty");
    const terminal = pty.spawn(file, args, {
      name: "xterm-color",
      cols: options.cols ?? 100,
      rows: options.rows ?? 40,
      cwd: options.cwd ?? process.cwd(),
      env: (options.env ?? process.env) as Record<string, string>,
    });
    return {
      onData: (callback) => terminal.onData(callback),
      onExit: (callback) =>
        terminal.onExit(({ exitCode }) => {
          callback(exitCode);
        }),
      kill: () => terminal.kill(),
    };
  } catch {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let dataHandler: ((data: string) => void) | undefined;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => dataHandler?.(chunk));
    child.stderr.on("data", (chunk: string) => dataHandler?.(chunk));
    return {
      onData: (callback) => {
        dataHandler = callback;
      },
      onExit: (callback) => child.once("exit", (code) => callback(code ?? 0)),
      kill: () => {
        child.kill("SIGTERM");
      },
    };
  }
}
