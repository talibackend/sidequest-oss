import { describe, expect, it } from "vitest";
import { collectQuestReport } from "../../src/cli/quests.js";
import type { DaemonClient } from "../../src/daemon/client.js";
import type { Quest, ViewSnapshot } from "../../src/shared/schema.js";

function quest(overrides: Partial<Quest>): Quest {
  return {
    id: "quest_1",
    sessionId: "sess_1",
    title: "Review a file",
    summary: "Review it.",
    type: "review",
    status: "recommended",
    estimatedMinutes: 10,
    difficulty: "small",
    source: { tool: "find_symbol", generatedAt: "2026-11-30T10:00:00.000Z" },
    estimateConfidence: "high",
    conflict: "none",
    rationale: ["related"],
    evidence: [],
    files: [],
    stale: false,
    createdAt: "2026-11-30T10:00:00.000Z",
    expiresAt: "2026-11-30T11:00:00.000Z",
    ...overrides,
  };
}

function snapshot(overrides: Partial<ViewSnapshot>): ViewSnapshot {
  return {
    seq: 1,
    session: null,
    wait: null,
    recommendationStatus: "ready",
    quests: [],
    alerts: [],
    alertCounts: { unread: 0, unresolved: 0 },
    preferences: {
      version: 1,
      autoRecommend: true,
      autoPauseEnabled: true,
      pauseCategories: {
        clarification_required: true,
        approval_required: true,
        recoverable_error: true,
        agent_failed: true,
        agent_completed: false,
        progress: false,
      },
      criticalAlwaysInterrupts: true,
      quietMode: false,
      notificationCadence: "summary",
      preferredQuestTypes: ["review", "test", "docs", "triage", "investigate", "orientation"],
      maxQuestMinutes: 15,
      webPort: 0,
      tuiTheme: "auto",
      alertSoundEnabled: false,
    },
    arcade: { supported: true, unresolvedCount: 0 },
    health: { daemon: "ok", openvisio: "ok", state: "ok" },
    ...overrides,
  };
}

describe("collectQuestReport", () => {
  it("waits for a pending pass, then returns ranked quests and a web link", async () => {
    const pending = snapshot({ recommendationStatus: "pending", seq: 1 });
    const ready = snapshot({
      recommendationStatus: "ready",
      seq: 2,
      quests: [
        quest({ id: "quest_slow", title: "Slow", estimatedMinutes: 15 }),
        quest({ id: "quest_fast", title: "Fast", estimatedMinutes: 5 }),
        quest({ id: "quest_done", title: "Done", status: "completed", estimatedMinutes: 1 }),
        quest({ id: "quest_skipped", title: "Skipped", status: "skipped", estimatedMinutes: 2 }),
      ],
    });
    const calls = [pending, ready];
    let index = 0;
    const client = {
      snapshot: async () => calls[Math.min(index++, calls.length - 1)]!,
      links: async () => ({
        tui: { command: "sidequest-mcp tui" },
        web: { command: "sidequest-mcp web" },
        arcade: { command: "sidequest-mcp web", path: "/arcade" },
      }),
      createWebSession: async () => ({
        url: "http://127.0.0.1:1234/auth?token=abc",
        expiresAt: "2026-11-30T13:40:00.000Z",
      }),
    } as unknown as DaemonClient;

    const report = await collectQuestReport(client, {
      limit: 2,
      waitMs: 1_000,
      sleep: async () => undefined,
    });

    expect(report.recommendationStatus).toBe("ready");
    expect(report.quests.map((item) => item.id)).toEqual(["quest_fast", "quest_slow"]);
    expect(report.web?.url).toBe("http://127.0.0.1:1234/auth?token=abc");
    expect(report.web?.command).toBe("sidequest-mcp web");
  });

  it("does not mint a web link when there is nothing to show", async () => {
    const client = {
      snapshot: async () => snapshot({ quests: [] }),
      links: async () => ({
        tui: { command: "sidequest-mcp tui" },
        web: { command: "sidequest-mcp web" },
        arcade: { command: "sidequest-mcp web", path: "/arcade" },
      }),
      createWebSession: async () => {
        throw new Error("should not be called");
      },
    } as unknown as DaemonClient;

    const report = await collectQuestReport(client, { waitMs: 0 });

    expect(report.quests).toEqual([]);
    expect(report.web).toBeUndefined();
  });
});
