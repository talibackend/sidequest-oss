import { afterEach, describe, expect, it } from "vitest";
import { startDaemon, type DaemonHandle } from "../../src/daemon/server.js";
import { createTempWorkspace } from "../helpers/temp-fs.js";
import { FakeIntelligence } from "../kit/fake-intelligence.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function intelligence(): FakeIntelligence {
  return new FakeIntelligence({
    context: {
      task: "Refactor the parser",
      files: ["src/parser.ts"],
      symbols: ["parse"],
      hotspots: [{ path: "src/parser.ts", line: 42, symbol: "parse", score: 0.9 }],
      evidence: [{ path: "src/parser.ts", tool: "resolve_context" }],
    },
    hotspots: [
      { path: "src/parser.ts", line: 42, symbol: "parse", score: 0.92 },
      { path: "src/agent-owned.ts", line: 7, symbol: "agentOwned", score: 0.4 },
    ],
    markers: [{ path: "src/types.ts", line: 12, marker: "FIXME" }],
    dependents: [
      {
        from: "src/consumer.ts",
        to: "src/parser.ts",
        kind: "import",
        path: "src/consumer.ts",
        line: 3,
      },
    ],
    symbol: { name: "parse", kind: "function", path: "src/parser.ts", line: 42 },
    neighborhood: { files: ["src/parser.ts"], symbols: ["parse"], edges: [] },
    skeleton: { files: ["src/parser.ts"], modules: ["src"], symbols: [] },
    languages: [{ name: "TypeScript", files: 1, loc: 10 }],
  });
}

async function fixture(): Promise<DaemonHandle> {
  const temp = await createTempWorkspace();
  const daemon = await startDaemon({
    home: temp.home,
    workspace: temp.workspace,
    intelligence: intelligence(),
    probeOnStart: false,
  });
  cleanups.push(async () => {
    await daemon.close();
    await temp.cleanup();
  });
  return daemon;
}

describe("recommend action", () => {
  it("returns evidence-backed quests and expires superseded recommendations on refresh", async () => {
    const daemon = await fixture();
    const started = await daemon.apply({
      requestId: "start",
      action: {
        type: "start_wait",
        input: {
          workspace: daemon.workspace,
          taskSummary: "Refactor the parser",
          expectedMinutes: 10,
          filesInFlight: ["src/agent-owned.ts"],
        },
      },
    });
    expect(started.ok).toBe(true);

    const first = await daemon.apply({
      requestId: "recommend-1",
      action: { type: "recommend", input: {} },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.seq).toBe(2);
    expect(first.snapshot.recommendationStatus).toBe("ready");
    expect(first.snapshot.quests.length).toBeGreaterThanOrEqual(3);
    expect(first.snapshot.quests.every((quest) => quest.evidence.length > 0)).toBe(true);
    expect(
      first.snapshot.quests.some(
        (quest) => quest.type === "triage" && quest.files.includes("src/agent-owned.ts"),
      ),
    ).toBe(false);

    const replay = await daemon.apply({
      requestId: "recommend-1",
      action: { type: "recommend", input: {} },
    });
    expect(replay.ok).toBe(true);
    expect(replay.seq).toBe(first.seq);

    const second = await daemon.apply({
      requestId: "recommend-2",
      action: { type: "recommend", input: { refresh: true } },
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.seq).toBe(3);
    const statuses = new Set(second.snapshot.quests.map((quest) => quest.status));
    expect(statuses.has("expired")).toBe(true);
    expect(statuses.has("recommended")).toBe(true);
  });

  it("preserves an accepted quest across a refresh and does not duplicate it", async () => {
    const daemon = await fixture();
    await daemon.apply({
      requestId: "start-preserve",
      action: {
        type: "start_wait",
        input: { workspace: daemon.workspace, expectedMinutes: 60, filesInFlight: [] },
      },
    });
    const first = await daemon.apply({
      requestId: "recommend-preserve-1",
      action: { type: "recommend", input: {} },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const quest = first.snapshot.quests.find((item) => item.status === "recommended");
    expect(quest).toBeDefined();
    if (!quest) return;
    const accepted = await daemon.apply({
      requestId: "accept-preserve",
      action: { type: "accept_quest", questId: quest.id },
    });
    expect(accepted.ok).toBe(true);

    const refreshed = await daemon.apply({
      requestId: "recommend-preserve-2",
      action: { type: "recommend", input: { refresh: true } },
    });
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    const kept = refreshed.snapshot.quests.find((item) => item.id === quest.id);
    expect(kept?.status).toBe("accepted");
    const activeKeys = refreshed.snapshot.quests
      .filter((item) => item.status === "recommended" || item.status === "accepted")
      .map((item) => item.dedupeKey ?? item.id);
    expect(new Set(activeKeys).size).toBe(activeKeys.length);
  });

  it("returns a typed failure when no recommendation service exists", async () => {
    const temp = await createTempWorkspace();
    const daemon = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      probeOnStart: false,
    });
    cleanups.push(async () => {
      await daemon.close();
      await temp.cleanup();
    });
    await daemon.apply({
      requestId: "start-no-service",
      action: { type: "start_wait", input: { workspace: daemon.workspace, filesInFlight: [] } },
    });
    const result = await daemon.apply({
      requestId: "recommend-no-service",
      action: { type: "recommend", input: {} },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INTELLIGENCE_UNAVAILABLE");
    expect(daemon.snapshot().seq).toBe(1);
  });

  it("auto-recommends after an idempotent hook signal", async () => {
    const daemon = await fixture();
    const started = await daemon.apply({
      requestId: "hook-start",
      action: {
        type: "ensure_wait",
        input: { workspace: daemon.workspace, agentTaskId: "ses-1", source: "hook" },
      },
    });
    expect(started.ok).toBe(true);
    expect(started.ok && started.snapshot.session?.source).toBe("hook");

    const deadline = Date.now() + 2_000;
    while (daemon.snapshot().recommendationStatus === "pending" && Date.now() < deadline) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
    }
    const snapshot = daemon.snapshot();
    expect(snapshot.recommendationStatus).toBe("ready");
    expect(snapshot.quests.some((quest) => quest.status === "recommended")).toBe(true);

    const repeated = await daemon.apply({
      requestId: "hook-repeat",
      action: {
        type: "ensure_wait",
        input: {
          workspace: daemon.workspace,
          agentTaskId: "ses-1",
          status: "waiting_for_human",
          recommend: true,
        },
      },
    });
    expect(repeated.ok).toBe(true);
    expect(repeated.ok && repeated.snapshot.session?.id).toBe(
      started.ok ? started.snapshot.session?.id : undefined,
    );
  });
});
