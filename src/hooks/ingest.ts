import { z } from "zod";
import {
  AgentAttentionEventSchema,
  AgentStatusSchema,
  SessionSourceSchema,
  type Action,
  type AgentStatus,
  type SessionSource,
} from "../shared/schema.js";

/**
 * Harness events are intentionally small and lossy: a hook reports what just
 * happened and the daemon reconciles it. Nothing here can approve a request,
 * edit code, or end a session it did not start.
 */
export const HOOK_EVENTS = [
  "session-start",
  "working",
  "heartbeat",
  "tool",
  "waiting",
  "permission",
  "session-idle",
  "session-end",
  "alert",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

const HookPayloadSchema = z
  .object({
    workspace: z.string().min(1).max(4096).optional(),
    agentTaskId: z.string().max(200).optional(),
    sessionId: z.string().max(200).optional(),
    taskSummary: z.string().max(2000).optional(),
    status: AgentStatusSchema.optional(),
    expectedMinutes: z.number().int().min(1).max(480).optional(),
    filesInFlight: z.array(z.string().min(1).max(4096)).max(200).optional(),
    branch: z.string().max(500).optional(),
    worktree: z.string().max(4096).optional(),
    source: SessionSourceSchema.optional(),
    recommend: z.boolean().optional(),
    alert: AgentAttentionEventSchema.optional(),
  })
  .strip();
export type HookPayload = z.infer<typeof HookPayloadSchema>;

export interface HookIngestOptions {
  workspace: string;
  source?: SessionSource;
}

export interface HookIngestResult {
  action: Action;
}

function statusFor(event: HookEvent, payload: HookPayload): AgentStatus | undefined {
  switch (event) {
    case "session-start":
    case "working":
    case "tool":
      return payload.status ?? "working";
    case "waiting":
    case "permission":
    case "session-idle":
      return payload.status ?? "waiting_for_human";
    default:
      return payload.status;
  }
}

/**
 * Map a harness event to exactly one daemon action. Keep this table boring:
 * it is the portable contract every integration targets.
 */
export function actionForHook(
  event: HookEvent,
  payload: HookPayload,
  options: HookIngestOptions,
): HookIngestResult {
  if (event === "session-end") {
    return {
      action: {
        type: "end_wait",
        ...(payload.sessionId ? { input: { sessionId: payload.sessionId } } : {}),
        ...(payload.agentTaskId && !payload.sessionId
          ? { input: { agentTaskId: payload.agentTaskId } }
          : {}),
      },
    };
  }

  if (event === "alert") {
    if (!payload.alert) {
      throw new Error("alert events require an alert payload.");
    }
    return { action: { type: "report_alert", event: payload.alert } };
  }

  const status = statusFor(event, payload);
  return {
    action: {
      type: "ensure_wait",
      input: {
        workspace: options.workspace,
        ...(payload.agentTaskId ? { agentTaskId: payload.agentTaskId } : {}),
        ...(payload.taskSummary ? { taskSummary: payload.taskSummary } : {}),
        ...(status ? { status } : {}),
        ...(payload.expectedMinutes !== undefined
          ? { expectedMinutes: payload.expectedMinutes }
          : {}),
        ...(payload.filesInFlight ? { filesInFlight: payload.filesInFlight } : {}),
        ...(payload.branch ? { branch: payload.branch } : {}),
        ...(payload.worktree ? { worktree: payload.worktree } : {}),
        source: payload.source ?? options.source ?? "hook",
        // Recommendations are cheap to request and deduplicated by the daemon.
        recommend:
          payload.recommend ??
          (event === "session-start" ||
            event === "waiting" ||
            event === "permission" ||
            event === "session-idle"),
      },
    },
  };
}

export function parseHookPayload(value: unknown): HookPayload {
  const parsed = HookPayloadSchema.safeParse(value ?? {});
  if (!parsed.success) {
    throw new Error(`invalid hook payload: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  }
  return parsed.data;
}

export function isHookEvent(value: string): value is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(value);
}
