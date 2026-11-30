import { describe, expect, it } from "vitest";
import { RecommendationService } from "../../src/recommend/service.js";
import { DEFAULT_PREFERENCES } from "../../src/shared/schema.js";
import type { Session } from "../../src/shared/schema.js";
import { FakeIntelligence, type FakeIntelligenceOptions } from "../kit/fake-intelligence.js";

const now = new Date("2026-11-30T10:00:00.000Z");
const workspace = "/tmp/sidequest-recommend";

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: "sess-1",
    workspace,
    taskSummary: "Refactor the parser",
    status: "waiting_for_human",
    startedAt: now.toISOString(),
    expectedMinutes: 10,
    filesInFlight: ["src/agent-owned.ts"],
    engagement: "idle",
    lastActivityAt: now.toISOString(),
    ...overrides,
  };
}

function baseOptions(): FakeIntelligenceOptions {
  return {
    context: {
      task: "Refactor the parser",
      files: ["src/parser.ts"],
      symbols: ["parse"],
      hotspots: [{ path: "src/parser.ts", line: 42, symbol: "parse", score: 0.9 }],
      evidence: [{ path: "src/parser.ts", tool: "resolve_context" }],
    },
    hotspots: [
      { path: "src/parser.ts", line: 42, symbol: "parse", score: 0.92, note: "High churn." },
      { path: "src/agent-owned.ts", line: 7, symbol: "agentOwned", score: 0.4 },
    ],
    markers: [
      { path: "src/parser.ts", line: 88, marker: "TODO", snippet: "// TODO: cleanup" },
      { path: "src/types.ts", line: 12, marker: "FIXME" },
      { path: "src/agent-owned.ts", line: 3, marker: "TODO" },
    ],
    dependents: [
      {
        from: "src/consumer.ts",
        to: "src/parser.ts",
        kind: "import",
        path: "src/consumer.ts",
        line: 3,
      },
      {
        from: "src/agent-owned.ts",
        to: "src/parser.ts",
        kind: "call",
        path: "src/agent-owned.ts",
        line: 19,
      },
    ],
    callers: [{ caller: "parseFile", callee: "parse", path: "src/cli.ts", line: 10 }],
    symbol: { name: "parse", kind: "function", path: "src/parser.ts", line: 42 },
    neighborhood: { files: ["src/parser.ts", "src/lexer.ts"], symbols: ["parse"], edges: [] },
    skeleton: { files: ["src/parser.ts", "src/cli.ts"], modules: ["src"], symbols: [] },
    languages: [{ name: "TypeScript", files: 2, loc: 100 }],
  };
}

describe("recommendation service", () => {
  it("produces evidence-backed candidates and filters in-flight edit targets", async () => {
    const service = new RecommendationService(new FakeIntelligence(baseOptions()));
    const outcome = await service.recommend({
      session: session(),
      preferences: DEFAULT_PREFERENCES,
      now,
    });

    expect(outcome.quests.length).toBeGreaterThanOrEqual(3);
    expect(outcome.candidates.every((candidate) => candidate.evidence.length > 0)).toBe(true);
    expect(outcome.tools).toContain("get_hotspots");
    expect(outcome.tools).toContain("search_code");
    expect(outcome.partial).toBe(false);
    expect(outcome.contextKey).toMatch(/^ctx-/);

    const editOnInFlight = outcome.quests.find(
      (quest) => quest.type === "triage" && quest.files.includes("src/agent-owned.ts"),
    );
    expect(editOnInFlight).toBeUndefined();

    const readOnlyOverlap = outcome.quests.find((quest) =>
      quest.files.includes("src/agent-owned.ts"),
    );
    if (readOnlyOverlap) expect(readOnlyOverlap.conflict).toBe("read_only");
  });

  it("keeps partial evidence when one tool fails", async () => {
    const service = new RecommendationService(
      new FakeIntelligence({ ...baseOptions(), failTools: ["languages"] }),
    );
    const outcome = await service.recommend({
      session: session(),
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(outcome.partial).toBe(true);
    expect(outcome.failures).toContain("get_languages");
    expect(outcome.quests.length).toBeGreaterThan(0);
  });

  it("returns the previous outcome with a stale marker when all tools fail", async () => {
    const intelligence = new FakeIntelligence(baseOptions());
    const service = new RecommendationService(intelligence);
    const first = await service.recommend({
      session: session(),
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(first.stale).toBe(false);

    intelligence.setFail(true);
    const stale = await service.recommend({
      session: session(),
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(stale.stale).toBe(true);
    expect(stale.quests.length).toBe(first.quests.length);
  });

  it("throws a typed unavailable error with no cache", async () => {
    const service = new RecommendationService(new FakeIntelligence({ fail: true }));
    await expect(
      service.recommend({ session: session(), preferences: DEFAULT_PREFERENCES, now }),
    ).rejects.toMatchObject({ code: "INTELLIGENCE_UNAVAILABLE" });
  });
});
