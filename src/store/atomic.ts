import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname } from "node:path";

/**
 * Write a file atomically: write a 0600 temp file in the same directory,
 * fsync it, rename over the destination, then fsync the directory.
 */
export async function atomicWriteFile(path: string, data: string, mode = 0o600): Promise<void> {
  const dir = dirname(path);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await fs.open(temp, "w", mode);
  try {
    await handle.writeFile(data, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(temp, path);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  try {
    const dirHandle = await fs.open(dir, "r");
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } catch {
    // Directory fsync is not supported on every platform; the rename is still atomic.
  }
}

export async function readJsonFile(path: string): Promise<unknown> {
  const raw = await fs.readFile(path, "utf8");
  return JSON.parse(raw) as unknown;
}

export async function ensurePrivateDir(path: string): Promise<void> {
  await fs.mkdir(path, { recursive: true, mode: 0o700 });
  try {
    await fs.chmod(path, 0o700);
  } catch {
    // Best effort on platforms without POSIX modes.
  }
}
