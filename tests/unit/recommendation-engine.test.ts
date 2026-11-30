import { describe, expect, it } from "vitest";
import type { Quest, Session } from "../../src/shared/schema.js";
import { DEFAULT_PREFERENCES } from "../../src/shared/schema.js";
import type { QuestCandidate } from "../../src/recommend/candidates.js";
import { buildQuests } from "../../src/recommend/engine.js";
import { rankCandidates } from "../../src/recommend/rank.js";
import { buildFeedbackModel } from "../../src/recommend/feedback.js";
import { estimateCandidateTime, fitsWaitWindow } from "../../src/recommend/time.js";
import { metricsContainContent, toSafeMetrics } from "../../src/recommend/metrics.js";

const now = new Date("2026-11-30T10:00:00.000Z");
const workspace = "/tmp/sidequest-engine";

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess-1",
    workspace,
    taskSummary: "Refactor the parser",
    status: "waiting_for_human",
    startedAt: now.toISOString(),
    expectedMinutes: 10,
    filesInFlight: ["src/agent.ts"],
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
    summary: "Review a hot file.",
    files: ["src/hot.ts"],
    evidence: [{ path: "src/hot.ts", line: 1, tool: "get_hotspots", fetchedAt: now.toISOString() }],
    sizeSignal: "small",
    estimatedMinutes: 8,
    conflict: "none",
    sourceTool: "get_hotspots",
    ...overrides,
  };
}

function quest(overrides: Partial<Quest> = {}): Quest {
  return {
    id: "quest-1",
    sessionId: "sess-1",
    title: "Reviewed hotspot",
    summary: "Done",
    type: "review",
    rationale: ["reason"],
    evidence: [{ path: "src/hot.ts", tool: "get_hotspots" }],
    files: ["src/hot.ts"],
    estimatedMinutes: 10,
    difficulty: "small",
    conflict: "none",
    status: "completed",
    template: "hotspot_review",
    source: { tool: "get_hotspots", generatedAt: now.toISOString() },
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    ...overrides,
  };
}

describe("time fit", () => {
  it("estimates from template, evidence, and size and clamps to a sane range", () => {
    const estimate = estimateCandidateTime(candidate());
    expect(estimate.minutes).toBeGreaterThanOrEqual(5);
    expect(estimate.confidence).toBe("high");
    const broad = estimateCandidateTime(
      candidate({
        sizeSignal: "medium",
        evidence: Array.from({ length: 5 }, (_, index) => ({
          path: `src/file${index}.ts`,
          tool: "get_dependents",
        })),
      }),
    );
    expect(broad.minutes).toBeGreaterThan(estimate.minutes);
    expect(broad.confidence).toBe("medium");
  });

  it("allows an exact fit and rejects an over-window quest", () => {
    expect(fitsWaitWindow(10, 10)).toBe(true);
    expect(fitsWaitWindow(11, 10)).toBe(false);
    expect(fitsWaitWindow(30, null)).toBe(true);
  });
});

describe("recommendation engine", () => {
  it("excludes over-window and max-minute work", () => {
    const built = buildQuests(
      [
        candidate({ title: "Short", estimatedMinutes: 5 }),
        candidate({ title: "Long", estimatedMinutes: 30, template: "test_gap", questType: "test" }),
      ],
      session(),
      { ...DEFAULT_PREFERENCES, maxQuestMinutes: 30 },
      { now, remainingMinutes: 10 },
    );
    expect(built.quests.map((item) => item.title)).toEqual(["Short"]);
    expect(built.filtered.some((item) => item.reason === "wait_window")).toBe(true);
  });

  it("drops edit-oriented in-flight targets and keeps read-only overlap", () => {
    const built = buildQuests(
      [
        candidate({
          title: "Edit agent file",
          questType: "triage",
          template: "marker_cleanup",
          files: ["src/agent.ts"],
          evidence: [{ path: "src/agent.ts", tool: "search_code" }],
        }),
        candidate({
          title: "Read agent file",
          questType: "review",
          files: ["src/agent.ts"],
          evidence: [{ path: "src/agent.ts", tool: "get_hotspots" }],
          conflict: "read_only",
        }),
      ],
      session(),
      DEFAULT_PREFERENCES,
      { now, remainingMinutes: 10 },
    );
    expect(built.quests.map((item) => item.title)).toEqual(["Read agent file"]);
    expect(built.quests[0]?.conflict).toBe("read_only");
  });

  it("deduplicates identical evidence and excludes skipped quests", () => {
    const built = buildQuests(
      [
        candidate({ title: "One" }),
        candidate({ title: "Two" }),
        candidate({
          title: "Different file",
          files: ["src/other.ts"],
          evidence: [{ path: "src/other.ts", tool: "get_hotspots" }],
        }),
      ],
      session(),
      DEFAULT_PREFERENCES,
      { now, remainingMinutes: 10 },
    );
    expect(built.quests.map((item) => item.title)).toEqual(["One", "Different file"]);
    expect(built.filtered.filter((item) => item.reason === "duplicate")).toHaveLength(1);

    const skipped = quest({
      status: "skipped",
      files: ["src/hot.ts"],
      template: "hotspot_review",
      type: "review",
    });
    const excluded = buildQuests([candidate()], session(), DEFAULT_PREFERENCES, {
      now,
      remainingMinutes: 10,
      recentQuests: [skipped],
    });
    expect(excluded.quests).toEqual([]);
    expect(excluded.filtered.some((item) => item.reason === "already_seen")).toBe(true);
  });

  it("produces deterministic ordering and rationale for every quest", () => {
    const candidates = [
      candidate({
        title: "A",
        files: ["src/a.ts"],
        evidence: [{ path: "src/a.ts", tool: "get_hotspots" }],
      }),
      candidate({
        title: "B",
        files: ["src/b.ts"],
        evidence: [{ path: "src/b.ts", tool: "get_hotspots" }],
      }),
    ];
    const first = buildQuests(candidates, session(), DEFAULT_PREFERENCES, {
      now,
      remainingMinutes: 10,
      limit: 5,
    });
    const second = buildQuests([...candidates].reverse(), session(), DEFAULT_PREFERENCES, {
      now,
      remainingMinutes: 10,
      limit: 5,
    });
    expect(first.quests.map((item) => item.title)).toEqual(second.quests.map((item) => item.title));
    expect(first.quests.every((item) => item.rationale.length > 0)).toBe(true);
    expect(first.quests.every((item) => item.evidence.length > 0)).toBe(true);
  });

  it("applies skip penalties without suppressing a type after one skip", () => {
    const model = buildFeedbackModel(
      [quest({ status: "skipped", type: "review", template: "hotspot_review" })],
      "sess-1",
      now,
    );
    const ranked = rankCandidates([candidate()], {
      session: session(),
      preferences: DEFAULT_PREFERENCES,
      feedback: model,
      remainingMinutes: 10,
    });
    expect(ranked[0]?.factors.skipPenalty).toBeGreaterThan(0);
    expect(ranked[0]?.factors.skipPenalty).toBeLessThan(0.3);
  });

  it("calibrates estimates from completed actual minutes", () => {
    const completed = quest({
      status: "completed",
      files: ["src/done.ts"],
      evidence: [{ path: "src/done.ts", tool: "get_hotspots" }],
      feedback: { actualMinutes: 20 },
      type: "review",
      template: "hotspot_review",
    });
    const built = buildQuests(
      [candidate({ estimatedMinutes: 10 })],
      session(),
      DEFAULT_PREFERENCES,
      {
        now,
        remainingMinutes: 60,
        recentQuests: [completed],
      },
    );
    expect(built.quests[0]?.estimatedMinutes).toBeGreaterThan(10);
  });

  it("emits content-free metrics", () => {
    const built = buildQuests(
      [candidate({ title: "Secret title /Users/x" })],
      session(),
      DEFAULT_PREFERENCES,
      {
        now,
        remainingMinutes: 10,
      },
    );
    const safe = toSafeMetrics(built.metrics);
    expect(JSON.stringify(safe)).not.toContain("Secret title");
    expect(JSON.stringify(safe)).not.toContain("/Users/");
    expect(metricsContainContent(built.metrics)).toBe(false);
    expect(built.metrics.generatedByType.review).toBe(1);
  });

  it("returns an explicit empty result when nothing passes", () => {
    const built = buildQuests([], session(), DEFAULT_PREFERENCES, { now, remainingMinutes: 10 });
    expect(built.quests).toEqual([]);
    expect(built.metrics.empty).toBe(true);
  });
});
