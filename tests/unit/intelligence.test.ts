import { promises as fs } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TtlCache, cacheKey } from "../../src/intelligence/cache.js";
import { buildContext } from "../../src/intelligence/context.js";
import { assertNoSymlinkEscape, normalizeWorkspacePath } from "../../src/intelligence/paths.js";
import { filterCandidates } from "../../src/recommend/filters.js";
import type { QuestCandidate } from "../../src/recommend/candidates.js";
import { DEFAULT_PREFERENCES } from "../../src/shared/schema.js";
import type { Session } from "../../src/shared/schema.js";
import { createTempWorkspace } from "../helpers/temp-fs.js";

const now = new Date("2026-11-30T10:00:00.000Z");

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess-1",
    workspace: "/tmp/workspace",
    status: "working",
    startedAt: now.toISOString(),
    filesInFlight: ["src/a.ts"],
    engagement: "idle",
    lastActivityAt: now.toISOString(),
    ...overrides,
  };
}

function candidate(overrides: Partial<QuestCandidate> = {}): QuestCandidate {
  return {
    template: "hotspot_review",
    questType: "review",
    title: "Review hotspot",
    summary: "Hot file",
    files: ["src/b.ts"],
    evidence: [{ path: "src/b.ts", line: 1, tool: "get_hotspots" }],
    sizeSignal: "small",
    estimatedMinutes: 8,
    conflict: "unknown",
    sourceTool: "get_hotspots",
    ...overrides,
  };
}

describe("intelligence cache", () => {
  it("expires entries by TTL and invalidates by workspace", () => {
    let current = 0;
    const cache = new TtlCache<string>({ ttlMs: 100, now: () => current });
    cache.set(cacheKey("/ws", "get_hotspots", { limit: 1 }), "value");
    expect(cache.get(cacheKey("/ws", "get_hotspots", { limit: 1 }))).toBe("value");
    current = 101;
    expect(cache.get(cacheKey("/ws", "get_hotspots", { limit: 1 }))).toBeUndefined();

    cache.set(cacheKey("/ws", "a", {}), "a");
    cache.set(cacheKey("/other", "a", {}), "b");
    cache.invalidateWorkspace("/ws");
    expect(cache.get(cacheKey("/ws", "a", {}))).toBeUndefined();
    expect(cache.get(cacheKey("/other", "a", {}))).toBe("b");
  });
});

describe("context builder", () => {
  it("caps task, files, and recent quest titles from structured metadata", () => {
    const context = buildContext(
      session({
        taskSummary: "x".repeat(2_000),
        filesInFlight: Array.from({ length: 80 }, (_, index) => `src/f${index}.ts`),
      }),
      DEFAULT_PREFERENCES,
      [
        {
          id: "q1",
          sessionId: "sess-1",
          title: "Completed quest",
          summary: "",
          type: "review",
          rationale: [],
          evidence: [],
          files: [],
          estimatedMinutes: 5,
          difficulty: "small",
          conflict: "none",
          status: "completed",
          source: { tool: "get_hotspots", generatedAt: now.toISOString() },
          createdAt: now.toISOString(),
          expiresAt: now.toISOString(),
        },
      ],
      { maxTaskChars: 100, maxFiles: 10, maxRecentQuests: 1 },
    );
    expect(context.taskSummary).toHaveLength(100);
    expect(context.filesInFlight).toHaveLength(10);
    expect(context.recentQuestTitles).toEqual(["Completed quest"]);
    expect(context.contextKey).toMatch(/^ctx-/);
  });

  it("falls back to workspace orientation without inventing a task", () => {
    const context = buildContext(session({ taskSummary: undefined }), DEFAULT_PREFERENCES);
    expect(context.taskSummary).toBe("Orient in workspace");
  });
});

describe("path safety", () => {
  it("normalizes relative paths and rejects escapes, sensitive paths, and absolute outsiders", () => {
    expect(normalizeWorkspacePath("/tmp/workspace", "./src/a.ts")).toBe("src/a.ts");
    expect(normalizeWorkspacePath("/tmp/workspace", "/tmp/workspace/src/a.ts")).toBe("src/a.ts");
    expect(normalizeWorkspacePath("/tmp/workspace", "../secret.ts")).toBeNull();
    expect(normalizeWorkspacePath("/tmp/workspace", "/etc/passwd")).toBeNull();
    expect(normalizeWorkspacePath("/tmp/workspace", ".env.local")).toBeNull();
    expect(normalizeWorkspacePath("/tmp/workspace", "node_modules/pkg/index.js")).toBeNull();
  });

  it("keeps the adapter free of filesystem reads or repository indexing", async () => {
    const source = await fs.readFile(
      new URL("../../src/intelligence/openvisio-adapter.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/node:fs|readFile|readdir|glob|walk/i);
  });

  it("detects symlink escapes without reading file contents", async () => {
    const temp = await createTempWorkspace();
    try {
      await fs.mkdir(join(temp.workspace, "src"), { recursive: true });
      await fs.writeFile(join(temp.workspace, "src", "a.ts"), "export {};");
      await fs.writeFile(join(temp.home, "outside.ts"), "export {};");
      await fs.symlink(join(temp.home, "outside.ts"), join(temp.workspace, "src", "link.ts"));
      expect(await assertNoSymlinkEscape(temp.workspace, "src/a.ts")).toBe(true);
      expect(await assertNoSymlinkEscape(temp.workspace, "src/link.ts")).toBe(false);
    } finally {
      await temp.cleanup();
    }
  });
});

describe("conflict filters", () => {
  it("marks read-only overlap but drops edit-oriented overlap", () => {
    const readOnly = filterCandidates([candidate({ files: ["src/a.ts"] })], {
      workspace: "/tmp/workspace",
      filesInFlight: ["src/a.ts"],
    });
    expect(readOnly.candidates[0]?.conflict).toBe("read_only");

    const edit = filterCandidates([candidate({ questType: "triage", files: ["src/a.ts"] })], {
      workspace: "/tmp/workspace",
      filesInFlight: ["src/a.ts"],
    });
    expect(edit.candidates).toHaveLength(0);
    expect(edit.filtered[0]?.reason).toBe("overlap");
  });

  it("handles directory prefixes and case normalization", () => {
    const result = filterCandidates(
      [candidate({ files: ["src/a.ts/more.ts"] }), candidate({ files: ["SRC/A.TS"] })],
      { workspace: "/tmp/workspace", filesInFlight: ["src/a.ts"] },
    );
    expect(result.candidates.every((item) => item.conflict === "read_only")).toBe(true);
  });

  it("rejects outside paths, sensitive paths, and missing metadata", () => {
    const outside = filterCandidates([candidate({ files: ["../x.ts"] })], {
      workspace: "/tmp/workspace",
      filesInFlight: [],
    });
    expect(outside.filtered[0]?.reason).toBe("outside_workspace");

    const sensitive = filterCandidates([candidate({ files: [".env"] })], {
      workspace: "/tmp/workspace",
      filesInFlight: [],
    });
    expect(sensitive.filtered[0]?.reason).toBe("outside_workspace");

    const unknown = filterCandidates([candidate({ files: [] })], {
      workspace: "/tmp/workspace",
      filesInFlight: [],
    });
    expect(unknown.candidates[0]?.conflict).toBe("unknown");
  });
});
