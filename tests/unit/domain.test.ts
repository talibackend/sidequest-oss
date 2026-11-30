import { describe, expect, it } from "vitest";
import {
  assertAgentStatusTransition,
  assertAlertTransition,
  assertQuestOwnership,
  assertQuestTransition,
  canTransitionAgentStatus,
  canTransitionAlertStatus,
  canTransitionQuestStatus,
  deriveWaitWindow,
  expireSessionQuests,
  expireStaleQuests,
  isSessionStale,
  mergePreferences,
  normalizeFilesInFlight,
  sanitizePreferences,
  shouldPauseForAlert,
} from "../../src/domain/transitions.js";
import { DEFAULT_PREFERENCES } from "../../src/shared/schema.js";
import type { Quest, Session } from "../../src/shared/schema.js";
import { SidequestError } from "../../src/shared/errors.js";

const now = new Date("2026-11-30T10:00:00.000Z");

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess-1",
    workspace: "/tmp/workspace",
    status: "working",
    startedAt: now.toISOString(),
    filesInFlight: [],
    engagement: "idle",
    lastActivityAt: now.toISOString(),
    ...overrides,
  };
}

function quest(overrides: Partial<Quest> = {}): Quest {
  return {
    id: "quest-1",
    sessionId: "sess-1",
    title: "Review parser",
    summary: "Review the parser.",
    type: "review",
    rationale: ["Hotspot"],
    evidence: [{ path: "src/parser.ts", line: 1, tool: "get_hotspots" }],
    files: ["src/parser.ts"],
    estimatedMinutes: 8,
    difficulty: "small",
    conflict: "none",
    status: "recommended",
    source: { tool: "get_hotspots", generatedAt: now.toISOString() },
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
    ...overrides,
  };
}

describe("session transitions", () => {
  it("allows the documented agent status transitions and blocks terminal returns", () => {
    expect(canTransitionAgentStatus("working", "waiting_for_human")).toBe(true);
    expect(canTransitionAgentStatus("waiting_for_human", "working")).toBe(true);
    expect(canTransitionAgentStatus("working", "completed")).toBe(true);
    expect(canTransitionAgentStatus("completed", "working")).toBe(false);
    expect(canTransitionAgentStatus("failed", "waiting_for_human")).toBe(false);
    expect(() => assertAgentStatusTransition("failed", "working")).toThrow(SidequestError);
  });

  it("derives elapsed and remaining minutes without inventing an estimate", () => {
    const wait = deriveWaitWindow(
      session({ expectedMinutes: 10, startedAt: "2026-11-30T09:55:00.000Z" }),
      now,
    );
    expect(wait.elapsedMinutes).toBe(5);
    expect(wait.remainingMinutes).toBe(5);
    expect(wait.stale).toBe(false);

    const unknown = deriveWaitWindow(session({ startedAt: "2026-11-30T09:55:00.000Z" }), now);
    expect(unknown.remainingMinutes).toBeNull();
    expect(unknown.elapsedMinutes).toBe(5);
  });

  it("clamps overdue remaining time at zero and flags inactivity", () => {
    const wait = deriveWaitWindow(
      session({
        expectedMinutes: 2,
        startedAt: "2026-11-30T09:50:00.000Z",
        lastActivityAt: "2026-11-30T09:00:00.000Z",
      }),
      now,
    );
    expect(wait.remainingMinutes).toBe(0);
    expect(wait.stale).toBe(true);
    expect(isSessionStale(session({ lastActivityAt: "2026-11-30T09:59:00.000Z" }), now)).toBe(
      false,
    );
  });

  it("normalizes workspace-relative files and rejects escapes", () => {
    expect(
      normalizeFilesInFlight("/tmp/workspace", ["src/./parser.ts", "/tmp/workspace/src/a.ts"]),
    ).toEqual(["src/parser.ts", "src/a.ts"]);
    expect(() => normalizeFilesInFlight("/tmp/workspace", ["../secret.ts"])).toThrow(
      SidequestError,
    );
  });
});

describe("quest transitions", () => {
  it("never returns a terminal quest to recommended", () => {
    expect(canTransitionQuestStatus("recommended", "accepted")).toBe(true);
    expect(canTransitionQuestStatus("accepted", "completed")).toBe(true);
    expect(canTransitionQuestStatus("completed", "recommended")).toBe(false);
    expect(canTransitionQuestStatus("skipped", "recommended")).toBe(false);
    expect(() => assertQuestTransition("expired", "accepted")).toThrow(SidequestError);
  });

  it("enforces session ownership", () => {
    expect(() => assertQuestOwnership(quest({ sessionId: "other" }), "sess-1")).toThrow(
      SidequestError,
    );
  });

  it("expires TTL candidates but leaves accepted quests until session end", () => {
    const stale = quest({ expiresAt: "2026-11-30T09:00:00.000Z" });
    const accepted = quest({
      id: "quest-2",
      status: "accepted",
      expiresAt: "2026-11-30T09:00:00.000Z",
    });
    const ttl = expireStaleQuests([stale, accepted], now);
    expect(ttl.changed).toBe(true);
    expect(ttl.quests.map((item) => item.status)).toEqual(["expired", "accepted"]);

    const ended = expireSessionQuests(ttl.quests, "sess-1");
    expect(ended.quests.map((item) => item.status)).toEqual(["expired", "expired"]);
  });
});

describe("alert transitions and priority policy", () => {
  it("makes resolved terminal and never returns to pending", () => {
    expect(canTransitionAlertStatus("pending", "resolved")).toBe(true);
    expect(canTransitionAlertStatus("resolved", "pending")).toBe(false);
    expect(() => assertAlertTransition("resolved", "dismissed")).toThrow(SidequestError);
  });

  it("applies progress, completion, critical, and category rules", () => {
    const preferences = mergePreferences(DEFAULT_PREFERENCES, {
      pauseCategories: { agent_completed: false, progress: true },
    });
    expect(shouldPauseForAlert({ type: "progress", priority: "critical" }, preferences)).toBe(
      false,
    );
    expect(
      shouldPauseForAlert({ type: "agent_completed", priority: "attention" }, preferences),
    ).toBe(false);
    expect(
      shouldPauseForAlert(
        { type: "approval_required", priority: "critical" },
        { ...preferences, autoPauseEnabled: false },
      ),
    ).toBe(true);
    expect(
      shouldPauseForAlert(
        { type: "clarification_required", priority: "attention" },
        { ...preferences, autoPauseEnabled: false },
      ),
    ).toBe(false);
  });
});

describe("preferences", () => {
  it("merges partial updates without dropping nested fields", () => {
    const merged = mergePreferences(DEFAULT_PREFERENCES, {
      pauseCategories: { progress: true },
      quietMode: true,
    });
    expect(merged.quietMode).toBe(true);
    expect(merged.pauseCategories.progress).toBe(true);
    expect(merged.pauseCategories.agent_failed).toBe(true);
  });

  it("sanitizes corrupt persisted preferences back to safe defaults", () => {
    expect(sanitizePreferences({ autoRecommend: "yes", maxQuestMinutes: -1 })).toEqual(
      DEFAULT_PREFERENCES,
    );
    const partial = sanitizePreferences({ quietMode: true });
    expect(partial.quietMode).toBe(true);
    expect(partial.autoRecommend).toBe(DEFAULT_PREFERENCES.autoRecommend);
  });
});

describe("fake intelligence candidate filtering", () => {
  it("turns safe candidates into quests and drops conflicts", async () => {
    const { candidatesToQuests } = await import("../../src/intelligence/recommendation.js");
    const quests = candidatesToQuests(
      [
        {
          template: "hotspot_review",
          title: "Review hotspot",
          summary: "Hot file",
          questType: "review",
          files: ["src/hot.ts"],
          evidence: [{ path: "src/hot.ts", line: 3, tool: "get_hotspots" }],
          estimatedMinutes: 8,
          sizeSignal: "small",
          conflict: "read_only",
          sourceTool: "get_hotspots",
        },
        {
          template: "marker_cleanup",
          title: "Triage TODO",
          summary: "TODO",
          questType: "triage",
          files: ["src/agent.ts"],
          evidence: [{ path: "src/agent.ts", line: 9, tool: "search_code" }],
          sizeSignal: "small",
          conflict: "none",
          sourceTool: "search_code",
        },
        {
          template: "symbol_docs",
          title: "Long docs",
          summary: "Too long",
          questType: "docs",
          files: ["src/a.ts"],
          evidence: [{ path: "src/a.ts", tool: "find_symbol" }],
          estimatedMinutes: 60,
          sizeSignal: "medium",
          conflict: "none",
          sourceTool: "find_symbol",
        },
      ],
      session({ filesInFlight: ["src/agent.ts"] }),
      { ...DEFAULT_PREFERENCES, maxQuestMinutes: 15 },
      { now },
    );
    expect(quests.map((item) => item.title)).toEqual(["Review hotspot"]);
  });
});
