import { describe, expect, it } from "vitest";
import { applyAction } from "../../src/daemon/actions.js";
import { createEmptyState } from "../../src/daemon/state.js";
import { startDaemon } from "../../src/daemon/server.js";
import { SidequestError } from "../../src/shared/errors.js";
import { DEFAULT_PREFERENCES } from "../../src/shared/schema.js";
import type { Quest, ViewSnapshot } from "../../src/shared/schema.js";
import { ManualClock } from "../helpers/manual-clock.js";
import { createTempWorkspace } from "../helpers/temp-fs.js";
import { FakeOpenVisio } from "../helpers/fake-openvisio.js";

const workspace = "/tmp/sidequest-phase1";

function quest(sessionId: string, overrides: Partial<Quest> = {}): Quest {
  const now = new Date("2026-11-30T10:00:00.000Z");
  return {
    id: "quest-1",
    sessionId,
    title: "Review parser",
    summary: "Review the parser hot spot.",
    type: "review",
    rationale: ["High churn"],
    evidence: [{ path: "src/parser.ts", line: 10, tool: "get_hotspots" }],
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

function startedState(clock: ManualClock, filesInFlight: string[] = []) {
  return applyAction(
    createEmptyState(),
    {
      type: "start_wait",
      input: { workspace, taskSummary: "Refactor parser", expectedMinutes: 10, filesInFlight },
    },
    clock.now(),
  ).state;
}

describe("Phase 1 domain loop", () => {
  it("P1-IT-01/02/03: starts one session, updates it, and rejects a second session", () => {
    const clock = new ManualClock();
    const started = applyAction(
      createEmptyState(),
      {
        type: "start_wait",
        input: { workspace, filesInFlight: ["src/./parser.ts"], expectedMinutes: 10 },
      },
      clock.now(),
    );
    expect(started.changed).toBe(true);
    expect(started.state.session?.filesInFlight).toEqual(["src/parser.ts"]);
    expect(started.state.recommendationStatus).toBe("pending");

    clock.advance(60_000);
    const updated = applyAction(
      started.state,
      {
        type: "update_wait",
        patch: { status: "waiting_for_human", filesInFlight: ["src/parser.ts", "src/lexer.ts"] },
      },
      clock.now(),
    );
    expect(updated.state.session?.status).toBe("waiting_for_human");
    expect(updated.state.session?.filesInFlight).toEqual(["src/parser.ts", "src/lexer.ts"]);

    expect(() =>
      applyAction(
        updated.state,
        { type: "start_wait", input: { workspace, filesInFlight: [] } },
        clock.now(),
      ),
    ).toThrow(SidequestError);
  });

  it("rejects impossible agent status transitions", () => {
    const clock = new ManualClock();
    const completed = applyAction(
      startedState(clock),
      { type: "update_wait", patch: { status: "completed" } },
      clock.now(),
    );
    expect(() =>
      applyAction(
        completed.state,
        { type: "update_wait", patch: { status: "working" } },
        clock.now(),
      ),
    ).toThrow(/cannot move from completed/);
  });

  it("P1-IT-04/05: accepts and completes a quest with feedback", () => {
    const clock = new ManualClock();
    const state = startedState(clock);
    const sessionId = state.session?.id ?? "";
    const seeded = { ...state, quests: [quest(sessionId)] };

    const accepted = applyAction(seeded, { type: "accept_quest", questId: "quest-1" }, clock.now());
    expect(accepted.state.session?.engagement).toBe("quest");
    expect(accepted.state.session?.activeQuestId).toBe("quest-1");
    expect(accepted.state.quests[0]?.acceptedAt).toBeTruthy();

    clock.advance(5 * 60_000);
    const completed = applyAction(
      accepted.state,
      { type: "complete_quest", questId: "quest-1", actualMinutes: 6 },
      clock.now(),
    );
    expect(completed.state.session?.engagement).toBe("idle");
    expect(completed.state.session?.activeQuestId).toBeUndefined();
    expect(completed.state.quests[0]?.status).toBe("completed");
    expect(completed.state.quests[0]?.feedback?.actualMinutes).toBe(6);
    expect(() =>
      applyAction(completed.state, { type: "accept_quest", questId: "quest-1" }, clock.now()),
    ).toThrow(SidequestError);
  });

  it("P1-IT-06/07: skipping leaves other quests alone and cross-session actions conflict", () => {
    const clock = new ManualClock();
    const state = startedState(clock);
    const sessionId = state.session?.id ?? "";
    const seeded = {
      ...state,
      quests: [quest(sessionId), quest(sessionId, { id: "quest-2", title: "Second" })],
    };
    const skipped = applyAction(
      seeded,
      { type: "skip_quest", questId: "quest-1", reason: "not_relevant" },
      clock.now(),
    );
    expect(skipped.state.quests[0]?.status).toBe("skipped");
    expect(skipped.state.quests[0]?.feedback?.reason).toBe("not_relevant");
    expect(skipped.state.quests[1]?.status).toBe("recommended");

    const foreign = { ...seeded, quests: [quest("other-session")] };
    expect(() =>
      applyAction(foreign, { type: "accept_quest", questId: "quest-1" }, clock.now()),
    ).toThrow(/different wait session/);
  });

  it("P1-IT-08/09/10: dedupes alerts, dismisses without resolving, resolves explicitly", () => {
    const clock = new ManualClock();
    const started = startedState(clock);
    const event = {
      eventId: "event-1",
      agentId: "agent-1",
      type: "approval_required" as const,
      priority: "critical" as const,
      title: "Approval needed",
      summary: "Approve the migration.",
    };
    const first = applyAction(started, { type: "report_alert", event }, clock.now());
    const duplicate = applyAction(first.state, { type: "report_alert", event }, clock.now());
    expect(duplicate.changed).toBe(false);
    expect(duplicate.state.alerts).toHaveLength(1);

    const alertId = first.state.alerts[0]?.id ?? "";
    const dismissed = applyAction(first.state, { type: "dismiss_alert", alertId }, clock.now());
    expect(dismissed.state.alerts[0]?.status).toBe("dismissed");
    expect(dismissed.state.alerts[0]?.status).not.toBe("resolved");

    const resolved = applyAction(dismissed.state, { type: "resolve_alert", alertId }, clock.now());
    expect(resolved.state.alerts[0]?.status).toBe("resolved");
    expect(resolved.state.session?.engagement).toBe("idle");
    expect(() =>
      applyAction(resolved.state, { type: "dismiss_alert", alertId }, clock.now()),
    ).toThrow(SidequestError);
  });

  it("P1-IT-12: preference changes never alter the active workflow", () => {
    const clock = new ManualClock();
    const state = startedState(clock);
    const updated = applyAction(
      state,
      { type: "update_preferences", patch: { quietMode: true, autoPauseEnabled: false } },
      clock.now(),
    );
    expect(updated.state.preferences.quietMode).toBe(true);
    expect(updated.state.session).toEqual(state.session);
    expect(updated.state.quests).toEqual(state.quests);

    const reset = applyAction(updated.state, { type: "reset_preferences" }, clock.now());
    expect(reset.state.preferences).toEqual(DEFAULT_PREFERENCES);
    expect(reset.state.session).toEqual(state.session);
  });

  it("P1-IT-16: ending a session expires open quests and clears engagement", () => {
    const clock = new ManualClock();
    const state = startedState(clock);
    const sessionId = state.session?.id ?? "";
    const seeded = {
      ...state,
      session: { ...state.session!, engagement: "quest" as const, activeQuestId: "quest-1" },
      quests: [
        quest(sessionId),
        quest(sessionId, { id: "quest-2", status: "accepted" }),
        quest(sessionId, { id: "quest-3", status: "completed" }),
      ],
    };
    const ended = applyAction(seeded, { type: "end_wait" }, clock.now());
    expect(ended.state.session).toBeNull();
    expect(ended.state.quests.map((item) => item.status)).toEqual([
      "expired",
      "expired",
      "completed",
    ]);
  });

  it("P1-IT-13: state and sequence survive a daemon restart", async () => {
    const temp = await createTempWorkspace();
    const first = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    try {
      const started = await first.apply({
        requestId: "restart-start",
        action: { type: "start_wait", input: { workspace: temp.workspace, filesInFlight: [] } },
      });
      expect(started.ok).toBe(true);
      expect(started.seq).toBe(1);
    } finally {
      await first.close();
    }

    const second = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    try {
      const snapshot = second.snapshot() as ViewSnapshot;
      expect(snapshot.seq).toBe(1);
      expect(snapshot.session?.workspace).toBe(temp.workspace);
      expect(snapshot.recommendationStatus).toBe("pending");
      const ended = await second.apply({ requestId: "restart-end", action: { type: "end_wait" } });
      expect(ended.ok).toBe(true);
      expect(ended.seq).toBe(2);
    } finally {
      await second.close();
      await temp.cleanup();
    }
  });
});
