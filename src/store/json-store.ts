import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import type { ZodType, ZodTypeDef } from "zod";
import { atomicWriteFile } from "./atomic.js";

export interface LoadResult<T> {
  data: T;
  recovered: boolean;
  backupPath?: string;
}

/**
 * Versioned JSON store with atomic writes and corrupt-state recovery.
 * Only the daemon uses this class in production.
 */
export interface JsonFileStoreOptions {
  migrate?: (value: unknown) => unknown;
}

export class JsonFileStore<T> {
  private readonly migrate?: (value: unknown) => unknown;

  constructor(
    readonly path: string,
    private readonly schema: ZodType<T, ZodTypeDef, unknown>,
    private readonly createDefault: () => T,
    options: JsonFileStoreOptions = {},
  ) {
    this.migrate = options.migrate;
  }

  async load(): Promise<LoadResult<T>> {
    let raw: string;
    try {
      raw = await fs.readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { data: this.createDefault(), recovered: false };
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
      if (this.migrate) parsed = this.migrate(parsed);
    } catch {
      return this.recover(raw);
    }

    const result = this.schema.safeParse(parsed);
    if (!result.success) {
      return this.recover(raw, result.error.message);
    }
    return { data: result.data, recovered: false };
  }

  async save(data: T): Promise<void> {
    await atomicWriteFile(this.path, JSON.stringify(data, null, 2));
  }

  private async recover(raw: string, _reason = "invalid JSON"): Promise<LoadResult<T>> {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = `${this.path}.corrupt-${stamp}`;
    await fs.mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await fs.writeFile(backupPath, raw, { encoding: "utf8", mode: 0o600 });
    const data = this.createDefault();
    await this.save(data);
    return { data, recovered: true, backupPath };
  }
}
