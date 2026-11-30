import { describe, expect, it } from "vitest";
import { actionForHook, parseHookPayload } from "../../src/hooks/ingest.js";

const workspace = "/tmp/sidequest-hooks";

describe("harness hook ingest", () => {
  it("maps a session start to an idempotent ensure_wait with recommendations", () => {
    const { action } = actionForHook(
      "session-start",
      { agentTaskId: "ses_1", taskSummary: "Fix the parser" },
      { workspace },
    );
    expect(action.type).toBe("ensure_wait");
    if (action.type !== "ensure_wait") return;
    expect(action.input.workspace).toBe(workspace);
    expect(action.input.agentTaskId).toBe("ses_1");
    expect(action.input.status).toBe("working");
    expect(action.input.recommend).toBe(true);
    expect(action.input.source).toBe("hook");
  });

  it("maps idle and permission events to the waiting state", () => {
    for (const event of ["session-idle", "waiting", "permission"] as const) {
      const { action } = actionForHook(event, { agentTaskId: "ses_1" }, { workspace });
      expect(action.type).toBe("ensure_wait");
      if (action.type !== "ensure_wait") continue;
      expect(action.input.status).toBe("waiting_for_human");
      expect(action.input.recommend).toBe(true);
    }
  });

  it("scopes end signals to the reporting agent task", () => {
    const { action } = actionForHook(
      "session-end",
      { agentTaskId: "ses_1", sessionId: "sess_1" },
      { workspace },
    );
    expect(action).toEqual({ type: "end_wait", input: { sessionId: "sess_1" } });
  });

  it("requires an alert payload for alert events", () => {
    expect(() => actionForHook("alert", {}, { workspace })).toThrow(/alert payload/);
  });

  it("strips unknown payload fields and rejects invalid values", () => {
    const payload = parseHookPayload({ agentTaskId: "ses_1", unexpected: true });
    expect(payload).toEqual({ agentTaskId: "ses_1" });
    expect(() => parseHookPayload({ expectedMinutes: -1 })).toThrow(/invalid hook payload/);
  });

  it("honors an explicit source and recommend override", () => {
    const { action } = actionForHook(
      "heartbeat",
      { agentTaskId: "ses_1", source: "opencode", recommend: false },
      { workspace, source: "hook" },
    );
    expect(action.type).toBe("ensure_wait");
    if (action.type !== "ensure_wait") return;
    expect(action.input.source).toBe("opencode");
    expect(action.input.recommend).toBe(false);
    expect(action.input.status).toBeUndefined();
  });
});
