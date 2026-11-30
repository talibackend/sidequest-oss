import { describe, expect, it } from "vitest";
import { RecommendationService } from "../../src/recommend/service.js";
import { DEFAULT_PREFERENCES, type Session } from "../../src/shared/schema.js";
import { metricsContainContent } from "../../src/recommend/metrics.js";
import { FakeIntelligence } from "../kit/fake-intelligence.js";

const now = new Date("2026-11-30T10:00:00.000Z");

function session(): Session {
  return {
    id: "sess-perf",
    workspace: "/tmp/sidequest-perf",
    taskSummary: "Refactor the parser",
    status: "waiting_for_human",
    startedAt: now.toISOString(),
    expectedMinutes: 30,
    filesInFlight: [],
    engagement: "idle",
    lastActivityAt: now.toISOString(),
  };
}

function intelligence(): FakeIntelligence {
  return new FakeIntelligence({
    context: {
      task: "Refactor the parser",
      files: ["src/parser.ts"],
      symbols: ["parse"],
      hotspots: [{ path: "src/parser.ts", line: 42, symbol: "parse", score: 0.9 }],
      evidence: [{ path: "src/parser.ts", tool: "resolve_context" }],
    },
    hotspots: [{ path: "src/parser.ts", line: 42, symbol: "parse", score: 0.92 }],
    markers: [{ path: "src/types.ts", line: 12, marker: "FIXME" }],
    symbol: { name: "parse", kind: "function", path: "src/parser.ts", line: 42 },
    skeleton: { files: ["src/parser.ts"], modules: ["src"], symbols: [] },
    languages: [{ name: "TypeScript", files: 1, loc: 10 }],
  });
}

function p95(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
}

describe("recommendation performance smoke", () => {
  it("stays inside the local uncached latency budget and emits no content", async () => {
    const service = new RecommendationService(intelligence());
    const timings: number[] = [];
    for (let index = 0; index < 10; index += 1) {
      const started = performance.now();
      const outcome = await service.recommend({
        session: session(),
        preferences: DEFAULT_PREFERENCES,
        now,
      });
      timings.push(performance.now() - started);
      expect(metricsContainContent(outcome.metrics)).toBe(false);
      expect(outcome.quests.length).toBeGreaterThan(0);
    }
    expect(p95(timings)).toBeLessThan(8000);
    expect(Math.max(...timings)).toBeLessThan(8000);
  });

  it("degrades within one second when every tool fails after a warm cache", async () => {
    const intelligencePort = intelligence();
    const service = new RecommendationService(intelligencePort);
    await service.recommend({ session: session(), preferences: DEFAULT_PREFERENCES, now });
    intelligencePort.setFail(true);
    const started = performance.now();
    const outcome = await service.recommend({
      session: session(),
      preferences: DEFAULT_PREFERENCES,
      now,
    });
    expect(outcome.stale).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
