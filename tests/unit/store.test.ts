import { promises as fs } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SidequestError } from "../../src/shared/errors.js";
import { atomicWriteFile } from "../../src/store/atomic.js";
import { JsonFileStore } from "../../src/store/json-store.js";
import { acquireWorkspaceLock } from "../../src/store/lock.js";
import { migratePersistedState } from "../../src/store/migrations.js";
import { createEmptyState, PersistedStateSchema } from "../../src/daemon/state.js";
import { createTempWorkspace } from "../helpers/temp-fs.js";

function stateStore(path: string): JsonFileStore<ReturnType<typeof createEmptyState>> {
  return new JsonFileStore<ReturnType<typeof createEmptyState>>(
    path,
    PersistedStateSchema,
    createEmptyState,
    {
      migrate: migratePersistedState,
    },
  );
}

describe("state store", () => {
  it("writes atomically with private permissions", async () => {
    const temp = await createTempWorkspace();
    try {
      const path = join(temp.home, "nested", "file.json");
      await atomicWriteFile(path, JSON.stringify({ ok: true }));
      expect(JSON.parse(await fs.readFile(path, "utf8"))).toEqual({ ok: true });
      const stats = await fs.stat(path);
      expect(stats.mode & 0o777).toBe(0o600);
      const entries = await fs.readdir(join(temp.home, "nested"));
      expect(entries).toEqual(["file.json"]);
    } finally {
      await temp.cleanup();
    }
  });

  it("creates a default state when no file exists", async () => {
    const temp = await createTempWorkspace();
    try {
      const store = stateStore(join(temp.home, "state.json"));
      const loaded = await store.load();
      expect(loaded.recovered).toBe(false);
      expect(loaded.data).toEqual(createEmptyState());
    } finally {
      await temp.cleanup();
    }
  });

  it("backs up corrupt JSON and resets to empty state", async () => {
    const temp = await createTempWorkspace();
    try {
      const path = join(temp.home, "state.json");
      await fs.writeFile(path, "{not json", "utf8");
      const store = stateStore(path);
      const loaded = await store.load();
      expect(loaded.recovered).toBe(true);
      expect(loaded.backupPath).toBeTruthy();
      expect(loaded.data).toEqual(createEmptyState());
      const backup = await fs.readFile(loaded.backupPath ?? "", "utf8");
      expect(backup).toBe("{not json");
      const saved = JSON.parse(await fs.readFile(path, "utf8")) as { schemaVersion: number };
      expect(saved.schemaVersion).toBe(1);
    } finally {
      await temp.cleanup();
    }
  });

  it("backs up an unsupported future schema version", async () => {
    const temp = await createTempWorkspace();
    try {
      const path = join(temp.home, "state.json");
      await fs.writeFile(path, JSON.stringify({ schemaVersion: 99, seq: 5 }), "utf8");
      const loaded = await stateStore(path).load();
      expect(loaded.recovered).toBe(true);
      expect(loaded.data.seq).toBe(0);
    } finally {
      await temp.cleanup();
    }
  });

  it("rejects locks held by a live process", async () => {
    const temp = await createTempWorkspace();
    try {
      const dir = join(temp.home, "workspaces", "abc");
      const lock = await acquireWorkspaceLock(dir, temp.workspace);
      await expect(acquireWorkspaceLock(dir, temp.workspace)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await lock.release();
      const second = await acquireWorkspaceLock(dir, temp.workspace);
      await second.release();
    } finally {
      await temp.cleanup();
    }
  });

  it("recovers a stale lock whose owner is gone", async () => {
    const temp = await createTempWorkspace();
    try {
      const dir = join(temp.home, "workspaces", "stale");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        join(dir, ".lock"),
        JSON.stringify({
          pid: 2_147_483_647,
          startedAt: new Date().toISOString(),
          workspace: temp.workspace,
        }),
        "utf8",
      );
      const lock = await acquireWorkspaceLock(dir, temp.workspace);
      await lock.release();
      await expect(fs.access(join(dir, ".lock"))).rejects.toThrow();
    } finally {
      await temp.cleanup();
    }
  });

  it("allows exactly one winner when two locks race", async () => {
    const temp = await createTempWorkspace();
    try {
      const dir = join(temp.home, "workspaces", "race");
      await fs.mkdir(dir, { recursive: true });
      const results = await Promise.allSettled([
        acquireWorkspaceLock(dir, temp.workspace),
        acquireWorkspaceLock(dir, temp.workspace),
      ]);
      const fulfilled = results.filter((result) => result.status === "fulfilled");
      const rejected = results.filter((result) => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const winner = fulfilled[0];
      if (winner?.status === "fulfilled") await winner.value.release();
    } finally {
      await temp.cleanup();
    }
  });

  it("rejects state that is not an object", () => {
    expect(() => migratePersistedState([])).toThrow(SidequestError);
    expect(() => migratePersistedState({ schemaVersion: 1, seq: 0 })).not.toThrow();
  });
});
