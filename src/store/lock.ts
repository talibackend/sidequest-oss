import { promises as fs } from "node:fs";
import { join } from "node:path";
import { SidequestError } from "../shared/errors.js";
import { atomicWriteFile, readJsonFile } from "./atomic.js";

interface LockFile {
  pid: number;
  startedAt: string;
  workspace: string;
}

export interface LockHandle {
  path: string;
  release(): Promise<void>;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

async function readLock(path: string): Promise<LockFile | null> {
  try {
    const value = await readJsonFile(path);
    if (
      typeof value === "object" &&
      value !== null &&
      typeof (value as LockFile).pid === "number"
    ) {
      return value as LockFile;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Acquire an exclusive per-workspace daemon lock. A stale lock (dead PID or
 * unreadable file) is removed once; a live owner produces a typed CONFLICT.
 */
export async function acquireWorkspaceLock(
  workspaceDir: string,
  workspace: string,
): Promise<LockHandle> {
  await fs.mkdir(workspaceDir, { recursive: true, mode: 0o700 });
  const path = join(workspaceDir, ".lock");
  const payload: LockFile = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    workspace,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(path, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(payload), "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      return {
        path,
        async release(): Promise<void> {
          const current = await readLock(path);
          if (current?.pid === process.pid) {
            await fs.rm(path, { force: true });
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const current = await readLock(path);
      if (current && isProcessAlive(current.pid)) {
        throw new SidequestError(
          "CONFLICT",
          `Another sideQuest daemon (pid ${current.pid}) owns this workspace.`,
          { pid: current.pid },
        );
      }
      await fs.rm(path, { force: true });
    }
  }

  throw new SidequestError("CONFLICT", "Could not acquire the workspace lock after stale cleanup.");
}

export async function writeRuntimeFile(path: string, payload: unknown): Promise<void> {
  await atomicWriteFile(path, JSON.stringify(payload, null, 2), 0o600);
}

export async function removeRuntimeFile(path: string, pid: number): Promise<void> {
  try {
    const current = (await readJsonFile(path)) as { pid?: number };
    if (current.pid === pid) {
      await fs.rm(path, { force: true });
    }
  } catch {
    // Already gone.
  }
}
