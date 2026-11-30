import { describe, expect, it } from "vitest";
import { applyAction } from "../../src/daemon/actions.js";
import { createEmptyState } from "../../src/daemon/state.js";
import { SidequestError } from "../../src/shared/errors.js";
import { ManualClock } from "../helpers/manual-clock.js";

const workspace = "/tmp/sidequest-workspace";

describe("domain transitions (Phase 0 subset)", () => {
  it("starts, updates, and ends a wait session", () => {
    const clock = new ManualClock();
    const started = applyAction(
      createEmptyState(),
      {
        type: "start_wait",
        input: {
          workspace,
          taskSummary: "Refactor the parser",
          expectedMinutes: 10,
          filesInFlight: ["src/parser.ts"],
        },
      },
      clock.now(),
    );
    expect(started.changed).toBe(true);
    expect(started.state.session?.workspace).toBe(workspace);
    expect(started.state.session?.filesInFlight).toEqual(["src/parser.ts"]);

    clock.advance(30_000);
    const updated = applyAction(
      started.state,
      { type: "update_wait", patch: { status: "waiting_for_human" } },
      clock.now(),
    );
    expect(updated.state.session?.status).toBe("waiting_for_human");
    expect(updated.state.session?.lastActivityAt).toBe("2026-11-30T10:00:30.000Z");

    const ended = applyAction(updated.state, { type: "end_wait" }, clock.now());
    expect(ended.state.session).toBeNull();
    expect(ended.state.quests).toEqual([]);
    expect(ended.summary).toContain("0 quest(s) completed");
  });

  it("ensures a session idempotently and restarts for a new agent task", () => {
    const clock = new ManualClock();
    const first = applyAction(
      createEmptyState(),
      {
        type: "ensure_wait",
        input: { workspace, agentTaskId: "task-1", source: "hook" },
      },
      clock.now(),
    );
    expect(first.sessionStarted).toBe(true);
    expect(first.state.session?.source).toBe("hook");
    const sessionId = first.state.session?.id;

    clock.advance(5_000);
    const waiting = applyAction(
      first.state,
      {
        type: "ensure_wait",
        input: { workspace, agentTaskId: "task-1", status: "waiting_for_human" },
      },
      clock.now(),
    );
    expect(waiting.sessionStarted).toBeUndefined();
    expect(waiting.state.session?.id).toBe(sessionId);
    expect(waiting.state.session?.status).toBe("waiting_for_human");
    expect(waiting.changed).toBe(true);

    const repeated = applyAction(
      waiting.state,
      {
        type: "ensure_wait",
        input: { workspace, agentTaskId: "task-1", status: "waiting_for_human" },
      },
      clock.now(),
    );
    expect(repeated.changed).toBe(false);

    const second = applyAction(
      repeated.state,
      { type: "ensure_wait", input: { workspace, agentTaskId: "task-2" } },
      clock.now(),
    );
    expect(second.sessionStarted).toBe(true);
    expect(second.state.session?.id).not.toBe(sessionId);
  });

  it("ignores an end signal for a stale agent task", () => {
    const clock = new ManualClock();
    const started = applyAction(
      createEmptyState(),
      { type: "ensure_wait", input: { workspace, agentTaskId: "task-1" } },
      clock.now(),
    );
    const stale = applyAction(
      started.state,
      { type: "end_wait", input: { agentTaskId: "task-0" } },
      clock.now(),
    );
    expect(stale.changed).toBe(false);
    expect(stale.state.session).not.toBeNull();

    const ended = applyAction(
      stale.state,
      { type: "end_wait", input: { agentTaskId: "task-1" } },
      clock.now(),
    );
    expect(ended.state.session).toBeNull();
  });

  it("rejects a second active session", () => {
    const clock = new ManualClock();
    const first = applyAction(
      createEmptyState(),
      { type: "start_wait", input: { workspace, filesInFlight: [] } },
      clock.now(),
    );
    expect(() =>
      applyAction(
        first.state,
        { type: "start_wait", input: { workspace, filesInFlight: [] } },
        clock.now(),
      ),
    ).toThrow(SidequestError);
  });

  it("rejects a relative workspace", () => {
    expect(() =>
      applyAction(createEmptyState(), {
        type: "start_wait",
        input: { workspace: "relative", filesInFlight: [] },
      }),
    ).toThrow(/absolute path/);
  });

  it("dismissal is not resolution and never changes game engagement", () => {
    const clock = new ManualClock();
    const started = applyAction(
      createEmptyState(),
      { type: "start_wait", input: { workspace, filesInFlight: [] } },
      clock.now(),
    );
    const gaming = applyAction(
      started.state,
      { type: "set_engagement", engagement: "game" },
      clock.now(),
    );
    const alerted = applyAction(
      gaming.state,
      {
        type: "report_alert",
        event: {
          eventId: "event-1",
          agentId: "agent-1",
          type: "approval_required",
          priority: "critical",
          title: "Approval needed",
          summary: "Approve the migration.",
        },
      },
      clock.now(),
    );
    const alertId = alerted.state.alerts[0]?.id;
    expect(alertId).toBeTruthy();

    const dismissed = applyAction(
      alerted.state,
      { type: "dismiss_alert", alertId: alertId ?? "" },
      clock.now(),
    );
    expect(dismissed.state.alerts[0]?.status).toBe("dismissed");
    expect(dismissed.state.session?.engagement).toBe("game");
    expect(dismissed.summary).toContain("remains unresolved");

    const resolved = applyAction(
      dismissed.state,
      { type: "resolve_alert", alertId: alertId ?? "" },
      clock.now(),
    );
    expect(resolved.state.alerts[0]?.status).toBe("resolved");
    expect(resolved.state.session?.engagement).toBe("game");
  });

  it("deduplicates alerts by producer event ID", () => {
    const clock = new ManualClock();
    const started = applyAction(
      createEmptyState(),
      { type: "start_wait", input: { workspace, filesInFlight: [] } },
      clock.now(),
    );
    const event = {
      eventId: "event-dup",
      agentId: "agent-1",
      type: "progress" as const,
      priority: "info" as const,
      title: "Progress",
      summary: "Still running.",
    };
    const first = applyAction(started.state, { type: "report_alert", event }, clock.now());
    const second = applyAction(first.state, { type: "report_alert", event }, clock.now());
    expect(second.changed).toBe(false);
    expect(second.state.alerts).toHaveLength(1);
  });

  it("merges preference patches without dropping pause categories", () => {
    const result = applyAction(createEmptyState(), {
      type: "update_preferences",
      patch: { quietMode: true, pauseCategories: { progress: true } },
    });
    expect(result.state.preferences.quietMode).toBe(true);
    expect(result.state.preferences.pauseCategories.progress).toBe(true);
    expect(result.state.preferences.pauseCategories.agent_failed).toBe(true);
    expect(result.state.preferences.autoRecommend).toBe(true);
  });

  it("resolves quest acceptance and completion", () => {
    const clock = new ManualClock();
    const started = applyAction(
      createEmptyState(),
      { type: "start_wait", input: { workspace, filesInFlight: [] } },
      clock.now(),
    );
    const state = {
      ...started.state,
      quests: [
        {
          id: "quest-1",
          sessionId: started.state.session?.id ?? "",
          title: "Review parser",
          summary: "Review the parser hot spot.",
          type: "review" as const,
          rationale: ["High churn"],
          evidence: [{ path: "src/parser.ts", line: 10, tool: "get_hotspots" }],
          files: ["src/parser.ts"],
          estimatedMinutes: 8,
          difficulty: "small" as const,
          conflict: "none" as const,
          status: "recommended" as const,
          source: { tool: "get_hotspots", generatedAt: clock.now().toISOString() },
          createdAt: clock.now().toISOString(),
          expiresAt: new Date(clock.now().getTime() + 30 * 60_000).toISOString(),
        },
      ],
    };
    const accepted = applyAction(state, { type: "accept_quest", questId: "quest-1" }, clock.now());
    expect(accepted.state.quests[0]?.status).toBe("accepted");
    expect(accepted.state.session?.engagement).toBe("quest");

    const completed = applyAction(
      accepted.state,
      { type: "complete_quest", questId: "quest-1", actualMinutes: 9 },
      clock.now(),
    );
    expect(completed.state.quests[0]?.status).toBe("completed");
    expect(completed.state.quests[0]?.feedback?.actualMinutes).toBe(9);
    expect(completed.state.session?.engagement).toBe("idle");
  });
});
