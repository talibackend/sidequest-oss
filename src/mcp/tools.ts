import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DaemonClient } from "../daemon/client.js";
import { toTypedError } from "../shared/errors.js";
import {
  AgentAttentionEventSchema,
  AgentStatusSchema,
  SkipReasonSchema,
  UpdatePreferencesPatchSchema,
  type ActionResult,
  type ViewSnapshot,
} from "../shared/schema.js";

const ReadOnly = { readOnlyHint: true, openWorldHint: false } as const;
const Mutating = { readOnlyHint: false, openWorldHint: false, destructiveHint: false } as const;

const RequestIdField = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe("Optional client request id; retries with the same id apply once.");

export interface ToolContext {
  client: DaemonClient;
  workspace: string;
}

type ToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
};

function failure(error: unknown): ToolResult {
  const typed = toTypedError(error);
  return {
    isError: true,
    content: [{ type: "text", text: `${typed.code}: ${typed.message}` }],
    structuredContent: { ok: false, error: typed },
  };
}

function success(summary: string, structured: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: summary }],
    structuredContent: { ok: true, summary, ...structured },
  };
}

function resultOf(result: ActionResult): ToolResult {
  if (!result.ok) {
    return {
      isError: true,
      content: [{ type: "text", text: `${result.error.code}: ${result.error.message}` }],
      structuredContent: { ok: false, error: result.error, seq: result.seq },
    };
  }
  return success(result.summary, {
    seq: result.seq,
    snapshot: result.snapshot,
  });
}

async function mutate(
  context: ToolContext,
  requestId: string | undefined,
  action: unknown,
): Promise<ToolResult> {
  try {
    const result = await context.client.act({
      requestId: requestId ?? randomUUID(),
      action,
    });
    return resultOf(result);
  } catch (error) {
    return failure(error);
  }
}

const questView = (snapshot: ViewSnapshot) =>
  snapshot.quests
    .filter((quest) => quest.status === "recommended" || quest.status === "accepted")
    .map((quest) => ({
      id: quest.id,
      title: quest.title,
      type: quest.type,
      status: quest.status,
      estimatedMinutes: quest.estimatedMinutes,
      estimateConfidence: quest.estimateConfidence ?? "low",
      conflict: quest.conflict,
      rationale: quest.rationale,
      evidence: quest.evidence.slice(0, 8),
      files: quest.files.slice(0, 8),
      stale: quest.stale ?? false,
    }));

const alertView = (snapshot: ViewSnapshot, limit: number) =>
  snapshot.alerts
    .filter((alert) => alert.status !== "resolved")
    .slice(0, limit)
    .map((alert) => ({
      id: alert.id,
      eventId: alert.eventId,
      type: alert.type,
      priority: alert.priority,
      title: alert.title,
      summary: alert.summary.slice(0, 500),
      status: alert.status,
      createdAt: alert.createdAt,
      actionUrl: alert.actionUrl,
    }));

export function registerTools(server: McpServer, context: ToolContext): void {
  server.registerTool(
    "sidequest_get_status",
    {
      title: "Get sideQuest status",
      description:
        "Return the current wait session, engagement, unread alert count, recommendation status, sequence, and daemon/OpenVisio health.",
      inputSchema: { includeAlerts: z.boolean().optional() },
      annotations: ReadOnly,
    },
    async ({ includeAlerts }) => {
      try {
        const snapshot = await context.client.snapshot();
        const lines = [
          `Session: ${
            snapshot.session
              ? `${snapshot.session.status} since ${snapshot.session.startedAt}`
              : "none"
          }`,
          `Engagement: ${snapshot.session?.engagement ?? "idle"}`,
          `Recommendations: ${snapshot.recommendationStatus}`,
          `Unread alerts: ${snapshot.alertCounts.unread} (${snapshot.alertCounts.unresolved} unresolved)`,
          `OpenVisio: ${snapshot.health.openvisio}`,
          `Sequence: ${snapshot.seq}`,
        ];
        return success(lines.join("\n"), {
          seq: snapshot.seq,
          session: snapshot.session,
          wait: snapshot.wait,
          engagement: snapshot.session?.engagement ?? "idle",
          unreadAlerts: snapshot.alertCounts.unread,
          unresolvedAlerts: snapshot.alertCounts.unresolved,
          recommendationStatus: snapshot.recommendationStatus,
          health: snapshot.health,
          preferences: snapshot.preferences,
          ...(includeAlerts ? { alerts: alertView(snapshot, 20) } : {}),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "sidequest_start_wait",
    {
      title: "Start a wait session",
      description:
        "Start a wait session for the current workspace. Records the agent task, in-flight files, and optional expected wait minutes. Recommendations are generated only when requested or when autoRecommend is enabled.",
      inputSchema: {
        workspace: z.string().min(1).max(4096).optional(),
        agentTaskId: z.string().max(200).optional(),
        taskSummary: z.string().max(2000).optional(),
        status: AgentStatusSchema.optional(),
        expectedMinutes: z.number().int().min(1).max(480).optional(),
        filesInFlight: z.array(z.string().min(1).max(4096)).max(200).optional(),
        branch: z.string().max(500).optional(),
        worktree: z.string().max(4096).optional(),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, ...input }) => {
      const result = await mutate(context, requestId, {
        type: "start_wait",
        input: {
          workspace: input.workspace ?? context.workspace,
          filesInFlight: input.filesInFlight ?? [],
          ...(input.agentTaskId ? { agentTaskId: input.agentTaskId } : {}),
          ...(input.taskSummary ? { taskSummary: input.taskSummary } : {}),
          ...(input.status ? { status: input.status } : {}),
          ...(input.expectedMinutes !== undefined
            ? { expectedMinutes: input.expectedMinutes }
            : {}),
          ...(input.branch ? { branch: input.branch } : {}),
          ...(input.worktree ? { worktree: input.worktree } : {}),
        },
      });
      if (result.isError) return result;
      const snapshot = (result.structuredContent as { snapshot?: ViewSnapshot } | undefined)
        ?.snapshot;
      if (snapshot?.session && snapshot.preferences.autoRecommend) {
        // Return "pending" immediately; the notification bridge announces the
        // summary when generation finishes. Failure is visible via status.
        void context.client
          .act({ requestId: randomUUID(), action: { type: "recommend", input: {} } })
          .catch(() => undefined);
      }
      return result;
    },
  );

  server.registerTool(
    "sidequest_ensure_wait",
    {
      title: "Ensure a wait session",
      description:
        "Idempotent start-or-update for hooks, watchers, and agents. Repeats and out-of-order signals are safe. Recommendations refresh automatically when the session starts or the agent waits for the human.",
      inputSchema: {
        workspace: z.string().min(1).max(4096).optional(),
        agentTaskId: z.string().max(200).optional(),
        taskSummary: z.string().max(2000).optional(),
        status: AgentStatusSchema.optional(),
        expectedMinutes: z.number().int().min(1).max(480).optional(),
        filesInFlight: z.array(z.string().min(1).max(4096)).max(200).optional(),
        branch: z.string().max(500).optional(),
        worktree: z.string().max(4096).optional(),
        source: z.enum(["tool", "hook", "opencode", "watcher"]).optional(),
        recommend: z.boolean().optional(),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, ...input }) =>
      mutate(context, requestId, {
        type: "ensure_wait",
        input: {
          workspace: input.workspace ?? context.workspace,
          ...(input.agentTaskId ? { agentTaskId: input.agentTaskId } : {}),
          ...(input.taskSummary ? { taskSummary: input.taskSummary } : {}),
          ...(input.status ? { status: input.status } : {}),
          ...(input.expectedMinutes !== undefined
            ? { expectedMinutes: input.expectedMinutes }
            : {}),
          ...(input.filesInFlight ? { filesInFlight: input.filesInFlight } : {}),
          ...(input.branch ? { branch: input.branch } : {}),
          ...(input.worktree ? { worktree: input.worktree } : {}),
          ...(input.source ? { source: input.source } : {}),
          ...(input.recommend !== undefined ? { recommend: input.recommend } : {}),
        },
      }),
  );

  server.registerTool(
    "sidequest_update_wait",
    {
      title: "Update the wait session",
      description:
        "Update agent status, expected wait minutes, task summary, or in-flight files. Changing status never ends the session.",
      inputSchema: {
        status: AgentStatusSchema.optional(),
        expectedMinutes: z.number().int().min(1).max(480).optional(),
        filesInFlight: z.array(z.string().min(1).max(4096)).max(200).optional(),
        taskSummary: z.string().max(2000).optional(),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, ...patch }) => {
      if (Object.keys(patch).length === 0) {
        return {
          isError: true,
          content: [
            { type: "text", text: "INVALID_INPUT: update_wait requires at least one field." },
          ],
        };
      }
      return mutate(context, requestId, { type: "update_wait", patch });
    },
  );

  server.registerTool(
    "sidequest_end_wait",
    {
      title: "End the wait session",
      description:
        "End the active wait session. Recommended and accepted quests from that session expire; history is preserved.",
      inputSchema: { requestId: RequestIdField },
      annotations: Mutating,
    },
    async ({ requestId }) => mutate(context, requestId, { type: "end_wait" }),
  );

  server.registerTool(
    "sidequest_recommend_quests",
    {
      title: "Recommend quests",
      description:
        "Return a small ranked list of evidence-backed quests that fit the remaining wait window. Each quest includes rationale, evidence anchors, estimate, and conflict status.",
      inputSchema: {
        refresh: z.boolean().optional(),
        limit: z.number().int().min(1).max(5).optional(),
        requestId: RequestIdField,
      },
      annotations: { readOnlyHint: false, openWorldHint: false },
    },
    async ({ requestId, refresh, limit }) => {
      const result = await mutate(context, requestId, {
        type: "recommend",
        input: {
          ...(refresh !== undefined ? { refresh } : {}),
          ...(limit !== undefined ? { limit } : {}),
        },
      });
      if (result.isError) return result;
      const structured = result.structuredContent as {
        snapshot?: ViewSnapshot;
        summary?: string;
      };
      if (!structured.snapshot) return result;
      return success(structured.summary ?? "Recommendations ready.", {
        seq: structured.snapshot.seq,
        recommendationStatus: structured.snapshot.recommendationStatus,
        quests: questView(structured.snapshot),
        health: structured.snapshot.health,
      });
    },
  );

  server.registerTool(
    "sidequest_accept_quest",
    {
      title: "Accept a quest",
      description:
        "Accept one recommended quest. Only one quest can be active at a time. sideQuest never executes the quest.",
      inputSchema: {
        questId: z.string().min(1).max(200),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, questId }) => mutate(context, requestId, { type: "accept_quest", questId }),
  );

  server.registerTool(
    "sidequest_skip_quest",
    {
      title: "Skip a quest",
      description:
        "Skip a quest with an optional reason. Skipping is session-scoped feedback and never rewrites history.",
      inputSchema: {
        questId: z.string().min(1).max(200),
        reason: SkipReasonSchema.optional(),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, questId, reason }) =>
      mutate(context, requestId, {
        type: "skip_quest",
        questId,
        ...(reason ? { reason } : {}),
      }),
  );

  server.registerTool(
    "sidequest_complete_quest",
    {
      title: "Complete a quest",
      description:
        "Mark an accepted or recommended quest complete, optionally recording actual minutes for local calibration.",
      inputSchema: {
        questId: z.string().min(1).max(200),
        actualMinutes: z.number().nonnegative().max(1440).optional(),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, questId, actualMinutes }) =>
      mutate(context, requestId, {
        type: "complete_quest",
        questId,
        ...(actualMinutes !== undefined ? { actualMinutes } : {}),
      }),
  );

  server.registerTool(
    "sidequest_list_alerts",
    {
      title: "List alerts",
      description:
        "List alerts from the durable inbox, newest first. Delivery never marks an alert seen or resolved.",
      inputSchema: {
        includeResolved: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: ReadOnly,
    },
    async ({ includeResolved, limit }) => {
      try {
        const snapshot = await context.client.snapshot();
        const alerts = (
          includeResolved
            ? snapshot.alerts
            : snapshot.alerts.filter((alert) => alert.status !== "resolved")
        )
          .slice(0, limit ?? 20)
          .map((alert) => ({
            id: alert.id,
            eventId: alert.eventId,
            type: alert.type,
            priority: alert.priority,
            title: alert.title,
            summary: alert.summary.slice(0, 500),
            status: alert.status,
            createdAt: alert.createdAt,
            actionUrl: alert.actionUrl,
          }));
        return success(
          alerts.length === 0
            ? "No alerts."
            : `${alerts.length} alert(s). ${snapshot.alertCounts.unread} unread, ${snapshot.alertCounts.unresolved} unresolved.`,
          {
            seq: snapshot.seq,
            alerts,
            alertCounts: snapshot.alertCounts,
          },
        );
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "sidequest_report_agent_event",
    {
      title: "Report an agent attention event",
      description:
        "Record an agent event in the durable inbox. Critical and attention events may pause an active web game; the event never approves or answers the agent.",
      inputSchema: {
        ...AgentAttentionEventSchema.shape,
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, ...event }) => {
      const parsed = AgentAttentionEventSchema.safeParse(event);
      if (!parsed.success) {
        return {
          isError: true,
          content: [{ type: "text", text: "INVALID_INPUT: agent event is invalid." }],
        };
      }
      return mutate(context, requestId, { type: "report_alert", event: parsed.data });
    },
  );

  server.registerTool(
    "sidequest_dismiss_alert",
    {
      title: "Dismiss an alert",
      description:
        "Dismiss an alert for presentation only. It remains unresolved and can still be resolved later.",
      inputSchema: {
        alertId: z.string().min(1).max(200),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, alertId }) =>
      mutate(context, requestId, { type: "dismiss_alert", alertId }),
  );

  server.registerTool(
    "sidequest_resolve_alert",
    {
      title: "Resolve an alert",
      description:
        "Resolve an alert once the underlying agent request is handled. Resolving never resumes a game or approves the request.",
      inputSchema: {
        alertId: z.string().min(1).max(200),
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, alertId }) =>
      mutate(context, requestId, { type: "resolve_alert", alertId }),
  );

  server.registerTool(
    "sidequest_open_view",
    {
      title: "Open a sideQuest view",
      description:
        "Return the command and local, non-credentialed link for the TUI, web, or arcade view. Authentication is handled by the view itself.",
      inputSchema: { view: z.enum(["tui", "web", "arcade"]) },
      annotations: ReadOnly,
    },
    async ({ view }) => {
      try {
        const links = await context.client.links();
        const selected = view === "tui" ? links.tui : view === "arcade" ? links.arcade : links.web;
        const text =
          view === "tui"
            ? `Run: ${links.tui.command}`
            : view === "arcade"
              ? `Run: ${links.arcade.command}, then open ${links.arcade.path}`
              : `Run: ${links.web.command}`;
        return success(text, { view, ...selected });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "sidequest_update_preferences",
    {
      title: "Update preferences",
      description:
        "Update quiet mode, auto-pause categories, max quest minutes, preferred quest types, or notification cadence. Changes apply immediately and never alter an active pause.",
      inputSchema: {
        ...UpdatePreferencesPatchSchema.shape,
        requestId: RequestIdField,
      },
      annotations: Mutating,
    },
    async ({ requestId, ...patch }) => {
      if (Object.keys(patch).length === 0) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "INVALID_INPUT: update_preferences requires at least one field.",
            },
          ],
        };
      }
      return mutate(context, requestId, { type: "update_preferences", patch });
    },
  );
}
