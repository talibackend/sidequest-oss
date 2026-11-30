import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import { ensurePrivateDir } from "../store/atomic.js";

/**
 * Minimal operational log. Never logs task summaries, code, paths, or URLs.
 */
export class DaemonLogger {
  constructor(private readonly path: string) {}

  async info(event: string, fields: Record<string, string | number | boolean> = {}): Promise<void> {
    await this.write("info", event, fields);
  }

  async error(
    event: string,
    fields: Record<string, string | number | boolean> = {},
  ): Promise<void> {
    await this.write("error", event, fields);
  }

  private async write(
    level: "info" | "error",
    event: string,
    fields: Record<string, string | number | boolean>,
  ): Promise<void> {
    try {
      await ensurePrivateDir(dirname(this.path));
      const line = JSON.stringify({ at: new Date().toISOString(), level, event, ...fields });
      await fs.appendFile(this.path, `${line}\n`, { encoding: "utf8", mode: 0o600 });
    } catch {
      // Logging must never take the daemon down.
    }
  }
}
