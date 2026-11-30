import { spawn } from "node:child_process";
import { ensureDaemon } from "../daemon/client.js";

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin"
      ? { file: "open", args: [url] }
      : process.platform === "win32"
        ? { file: "cmd", args: ["/c", "start", "", url] }
        : { file: "xdg-open", args: [url] };
  const child = spawn(command.file, command.args, { detached: true, stdio: "ignore" });
  child.unref();
}

export interface WebCommandOptions {
  open?: boolean;
}

export async function runWebCommand(options: WebCommandOptions = {}): Promise<void> {
  const client = await ensureDaemon({ workspace: process.cwd() });
  const session = await client.createWebSession();
  process.stdout.write(
    [
      "sideQuest web view is ready.",
      "",
      `Open (one-time link, expires ${session.expiresAt}):`,
      session.url,
      "",
      "The link exchanges the token for an HttpOnly cookie and then disappears from the URL.",
    ].join("\n") + "\n",
  );
  if (options.open !== false) {
    try {
      openBrowser(session.url);
    } catch {
      // Printing the URL is enough when no browser launcher is available.
    }
  }
}
