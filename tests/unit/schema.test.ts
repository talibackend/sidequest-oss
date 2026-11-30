import { describe, expect, it } from "vitest";
import {
  ActionEnvelopeSchema,
  AgentAttentionEventSchema,
  DEFAULT_PREFERENCES,
  PreferencesSchema,
  StartWaitInputSchema,
  ViewSnapshotSchema,
} from "../../src/shared/schema.js";
import { emptySnapshot } from "../../src/shared/view-model.js";

describe("shared contract", () => {
  it("round-trips an empty snapshot", () => {
    const snapshot = emptySnapshot(3);
    expect(ViewSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("validates default preferences", () => {
    expect(PreferencesSchema.parse(DEFAULT_PREFERENCES)).toEqual(DEFAULT_PREFERENCES);
  });

  it("leaves absolute-path validation to the daemon", () => {
    const parsed = StartWaitInputSchema.safeParse({ workspace: "relative/path" });
    expect(parsed.success).toBe(true);
    // Absolute-path validation belongs to the daemon because it resolves the path.
    expect(parsed.success && parsed.data.workspace).toBe("relative/path");
  });

  it("rejects unknown action fields", () => {
    const parsed = ActionEnvelopeSchema.safeParse({
      requestId: "req-1",
      action: { type: "end_wait", unexpected: true },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects javascript: alert URLs", () => {
    const parsed = AgentAttentionEventSchema.safeParse({
      eventId: "event-1",
      agentId: "agent-1",
      type: "approval_required",
      priority: "critical",
      title: "Approval needed",
      summary: "Approve the change.",
      actionUrl: "javascript:alert(1)",
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts http(s) alert URLs", () => {
    const parsed = AgentAttentionEventSchema.safeParse({
      eventId: "event-2",
      agentId: "agent-1",
      type: "approval_required",
      priority: "critical",
      title: "Approval needed",
      summary: "Approve the change.",
      actionUrl: "https://example.test/approval/1",
    });
    expect(parsed.success).toBe(true);
  });
});
