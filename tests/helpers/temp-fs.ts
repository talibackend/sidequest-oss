import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempWorkspace {
  root: string;
  home: string;
  workspace: string;
  cleanup(): Promise<void>;
}

/** Small wrapper used by store-focused tests that need paths and cleanup together. */
export class TempFsStore {
  private constructor(readonly temp: TempWorkspace) {}

  static async create(prefix = "sidequest-store-"): Promise<TempFsStore> {
    return new TempFsStore(await createTempWorkspace(prefix));
  }

  get home(): string {
    return this.temp.home;
  }

  get workspace(): string {
    return this.temp.workspace;
  }

  path(...parts: string[]): string {
    return join(this.temp.root, ...parts);
  }

  cleanup(): Promise<void> {
    return this.temp.cleanup();
  }
}

export async function createTempWorkspace(prefix = "sidequest-test-"): Promise<TempWorkspace> {
  const rawRoot = await fs.mkdtemp(join(tmpdir(), `${prefix}${randomBytes(4).toString("hex")}-`));
  const root = await fs.realpath(rawRoot);
  const home = join(root, "home");
  const workspace = join(root, "workspace");
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.mkdir(workspace, { recursive: true });
  return {
    root,
    home,
    workspace,
    async cleanup(): Promise<void> {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
