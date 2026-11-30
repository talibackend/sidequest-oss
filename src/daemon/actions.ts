import { SidequestError } from "../shared/errors.js";
import { newId } from "../shared/ids.js";
import type { Action, Alert, Quest, Session } from "../shared/schema.js";
import { validateWorkspace } from "../shared/validation.js";
import {
  assertAgentStatusTransition,
  assertAlertTransition,
  assertQuestOwnership,
  assertQuestTransition,
  expireSessionQuests,
  expireStaleQuests,
  mergePreferences,
  normalizeFilesInFlight,
  resetPreferences,
} from "../domain/transitions.js";
import type { PersistedState } from "./state.js";

export interface ApplyResult {
  state: PersistedState;
  summary: string;
  changed: boolean;
  /** True when the action created a new session, not just updated one. */
  sessionStarted?: boolean;
}

function requireSession(state: PersistedState): Session {
  if (!state.session) {
    throw new SidequestError("SESSION_NOT_FOUND", "No active wait session.");
  }
  return state.session;
}

function requireQuest(state: PersistedState, questId: string): Quest {
  const quest = state.quests.find((candidate) => candidate.id === questId);
  if (!quest) {
    throw new SidequestError("INVALID_INPUT", `Quest ${questId} does not exist.`, { questId });
  }
  return quest;
}

function withQuest(state: PersistedState, quest: Quest): Quest[] {
  return state.quests.map((candidate) => (candidate.id === quest.id ? quest : candidate));
}

function sameSession(a: Session, b: Session): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Expire recommended quests whose TTL has passed. The daemon calls this before
 * actions and snapshots; it never silently changes a different session.
 */
export function sweepExpiredQuests(
  state: PersistedState,
  now: Date = new Date(),
): { state: PersistedState; changed: boolean } {
  const result = expireStaleQuests(state.quests, now);
  if (!result.changed) return { state, changed: false };
  return { state: { ...state, quests: result.quests }, changed: true };
}

/**
 * Pure domain transition. It never touches the filesystem or network; the
 * daemon persists the returned state and owns sequence increments.
 */
export function applyAction(
  state: PersistedState,
  action: Action,
  now: Date = new Date(),
): ApplyResult {
  const at = now.toISOString();

  switch (action.type) {
    case "start_wait": {
      if (state.session) {
        throw new SidequestError(
          "INVALID_STATE",
          "A wait session is already active. Update or end it first.",
        );
      }
      let workspace: string;
      try {
        workspace = validateWorkspace(action.input.workspace);
      } catch {
        throw new SidequestError("INVALID_INPUT", "workspace must be an absolute path.");
      }
      const filesInFlight = normalizeFilesInFlight(workspace, action.input.filesInFlight);
      const status = action.input.status ?? "working";
      const session: Session = {
        id: newId("sess"),
        workspace,
        status,
        startedAt: at,
        filesInFlight,
        engagement: "idle",
        lastActivityAt: at,
        ...(action.input.agentTaskId ? { agentTaskId: action.input.agentTaskId } : {}),
        ...(action.input.taskSummary ? { taskSummary: action.input.taskSummary } : {}),
        ...(action.input.expectedMinutes !== undefined
          ? { expectedMinutes: action.input.expectedMinutes }
          : {}),
        ...(action.input.branch ? { branch: action.input.branch } : {}),
        ...(action.input.worktree ? { worktree: action.input.worktree } : {}),
        source: "tool",
      };
      return {
        state: {
          ...state,
          session,
          recommendationStatus: state.preferences.autoRecommend ? "pending" : "idle",
          quests: [],
        },
        summary: `Wait session started for ${workspace}.`,
        changed: true,
        sessionStarted: true,
      };
    }

    case "ensure_wait": {
      let workspace: string;
      try {
        workspace = validateWorkspace(action.input.workspace);
      } catch {
        throw new SidequestError("INVALID_INPUT", "workspace must be an absolute path.");
      }

      const existing = state.session;
      const requestedTaskId = action.input.agentTaskId;
      const differentTask =
        existing !== null &&
        requestedTaskId !== undefined &&
        existing.agentTaskId !== undefined &&
        existing.agentTaskId !== requestedTaskId;
      const terminal =
        existing !== null && (existing.status === "completed" || existing.status === "failed");

      if (existing && !differentTask && !terminal) {
        if (existing.workspace !== workspace) {
          throw new SidequestError(
            "INVALID_STATE",
            "A wait session is active for a different workspace.",
          );
        }
        const status = action.input.status;
        if (status !== undefined) assertAgentStatusTransition(existing.status, status);
        const filesInFlight =
          action.input.filesInFlight === undefined
            ? existing.filesInFlight
            : normalizeFilesInFlight(workspace, action.input.filesInFlight);
        const updated: Session = {
          ...existing,
          ...(status !== undefined ? { status } : {}),
          ...(action.input.expectedMinutes !== undefined
            ? { expectedMinutes: action.input.expectedMinutes }
            : {}),
          ...(action.input.taskSummary !== undefined
            ? { taskSummary: action.input.taskSummary }
            : {}),
          ...(requestedTaskId !== undefined ? { agentTaskId: requestedTaskId } : {}),
          ...(action.input.branch !== undefined ? { branch: action.input.branch } : {}),
          ...(action.input.worktree !== undefined ? { worktree: action.input.worktree } : {}),
          filesInFlight,
          lastActivityAt: at,
          ...(action.input.source !== undefined ? { source: action.input.source } : {}),
        };
        const changed = !sameSession(existing, updated);
        return {
          state: { ...state, session: updated },
          summary: changed ? "Agent work updated." : "Agent work already current.",
          changed,
        };
      }

      const previous = existing ? expireSessionQuests(state.quests, existing.id) : null;
      const session: Session = {
        id: newId("sess"),
        workspace,
        status: action.input.status ?? "working",
        startedAt: at,
        filesInFlight: normalizeFilesInFlight(workspace, action.input.filesInFlight ?? []),
        engagement: "idle",
        lastActivityAt: at,
        ...(requestedTaskId ? { agentTaskId: requestedTaskId } : {}),
        ...(action.input.taskSummary ? { taskSummary: action.input.taskSummary } : {}),
        ...(action.input.expectedMinutes !== undefined
          ? { expectedMinutes: action.input.expectedMinutes }
          : {}),
        ...(action.input.branch ? { branch: action.input.branch } : {}),
        ...(action.input.worktree ? { worktree: action.input.worktree } : {}),
        source: action.input.source ?? "hook",
      };
      return {
        state: {
          ...state,
          session,
          recommendationStatus: state.preferences.autoRecommend ? "pending" : "idle",
          quests: previous ? previous.quests : [],
        },
        summary: `Agent work session started for ${workspace}.`,
        changed: true,
        sessionStarted: true,
      };
    }

    case "update_wait": {
      const session = requireSession(state);
      if (Object.keys(action.patch).length === 0) {
        throw new SidequestError("INVALID_INPUT", "update_wait requires at least one field.");
      }
      if (action.patch.status !== undefined) {
        assertAgentStatusTransition(session.status, action.patch.status);
      }
      const filesInFlight =
        action.patch.filesInFlight === undefined
          ? session.filesInFlight
          : normalizeFilesInFlight(session.workspace, action.patch.filesInFlight);
      const nextSession: Session = {
        ...session,
        ...(action.patch.status !== undefined ? { status: action.patch.status } : {}),
        ...(action.patch.expectedMinutes !== undefined
          ? { expectedMinutes: action.patch.expectedMinutes }
          : {}),
        ...(action.patch.taskSummary !== undefined
          ? { taskSummary: action.patch.taskSummary }
          : {}),
        filesInFlight,
        lastActivityAt: at,
      };
      return {
        state: { ...state, session: nextSession },
        summary: "Wait session updated.",
        changed: true,
      };
    }

    case "end_wait": {
      const session = requireSession(state);
      if (action.input?.sessionId !== undefined && action.input.sessionId !== session.id) {
        return {
          state,
          summary: "End signal ignored for a stale session.",
          changed: false,
        };
      }
      if (
        action.input?.agentTaskId !== undefined &&
        session.agentTaskId !== undefined &&
        action.input.agentTaskId !== session.agentTaskId
      ) {
        return {
          state,
          summary: "End signal ignored for a stale agent task.",
          changed: false,
        };
      }
      const expired = expireSessionQuests(state.quests, session.id);
      const completed = expired.quests.filter((quest) => quest.status === "completed").length;
      const skipped = expired.quests.filter((quest) => quest.status === "skipped").length;
      const expiredCount = expired.quests.filter(
        (quest) => quest.sessionId === session.id && quest.status === "expired",
      ).length;
      return {
        state: {
          ...state,
          session: null,
          recommendationStatus: "idle",
          quests: expired.quests,
        },
        summary:
          `Wait session ended. ${completed} quest(s) completed, ${skipped} skipped, ` +
          `${expiredCount} expired.`,
        changed: true,
      };
    }

    case "recommend": {
      requireSession(state);
      throw new SidequestError(
        "INTELLIGENCE_UNAVAILABLE",
        "Recommendation generation is delivered in Phase 2 behind the intelligence port.",
      );
    }

    case "accept_quest": {
      const session = requireSession(state);
      const quest = requireQuest(state, action.questId);
      assertQuestOwnership(quest, session.id);
      assertQuestTransition(quest.status, "accepted");
      if (session.activeQuestId !== undefined && session.activeQuestId !== quest.id) {
        throw new SidequestError(
          "CONFLICT",
          "Another quest is already active. Complete or skip it first.",
          { activeQuestId: session.activeQuestId },
        );
      }
      return {
        state: {
          ...state,
          quests: withQuest(state, { ...quest, status: "accepted", acceptedAt: at }),
          session: { ...session, engagement: "quest", activeQuestId: quest.id, lastActivityAt: at },
        },
        summary: `Accepted quest: ${quest.title}`,
        changed: true,
      };
    }

    case "skip_quest": {
      const session = requireSession(state);
      const quest = requireQuest(state, action.questId);
      assertQuestOwnership(quest, session.id);
      assertQuestTransition(quest.status, "skipped");
      const active = session.activeQuestId === quest.id;
      return {
        state: {
          ...state,
          quests: withQuest(state, {
            ...quest,
            status: "skipped",
            ...(action.reason
              ? { feedback: { ...(quest.feedback ?? {}), reason: action.reason } }
              : {}),
          }),
          session: active
            ? { ...session, engagement: "idle", activeQuestId: undefined, lastActivityAt: at }
            : { ...session, lastActivityAt: at },
        },
        summary: `Skipped quest: ${quest.title}`,
        changed: true,
      };
    }

    case "complete_quest": {
      const session = requireSession(state);
      const quest = requireQuest(state, action.questId);
      assertQuestOwnership(quest, session.id);
      assertQuestTransition(quest.status, "completed");
      const active = session.activeQuestId === quest.id;
      return {
        state: {
          ...state,
          quests: withQuest(state, {
            ...quest,
            status: "completed",
            completedAt: at,
            feedback: {
              ...(quest.feedback ?? {}),
              ...(action.actualMinutes !== undefined
                ? { actualMinutes: action.actualMinutes }
                : {}),
            },
          }),
          session: active
            ? { ...session, engagement: "idle", activeQuestId: undefined, lastActivityAt: at }
            : { ...session, lastActivityAt: at },
        },
        summary: `Completed quest: ${quest.title}`,
        changed: true,
      };
    }

    case "report_alert": {
      const existing = state.alerts.find((alert) => alert.eventId === action.event.eventId);
      if (existing) {
        return {
          state,
          summary: `Alert for event ${action.event.eventId} already exists.`,
          changed: false,
        };
      }
      const sessionId = action.event.sessionId ?? state.session?.id;
      const alert: Alert = {
        id: newId("alert"),
        eventId: action.event.eventId,
        agentId: action.event.agentId,
        type: action.event.type,
        priority: action.event.priority,
        title: action.event.title,
        summary: action.event.summary,
        createdAt: at,
        status: "pending",
        ...(sessionId ? { sessionId } : {}),
        ...(action.event.agentTaskId ? { agentTaskId: action.event.agentTaskId } : {}),
        ...(action.event.actionUrl ? { actionUrl: action.event.actionUrl } : {}),
      };
      return {
        state: { ...state, alerts: [alert, ...state.alerts].slice(0, 200) },
        summary: `Recorded ${action.event.priority} alert: ${action.event.title}`,
        changed: true,
      };
    }

    case "dismiss_alert": {
      const alert = state.alerts.find((candidate) => candidate.id === action.alertId);
      if (!alert) {
        throw new SidequestError("INVALID_INPUT", `Alert ${action.alertId} does not exist.`);
      }
      if (alert.status === "dismissed") {
        return { state, summary: "Alert already dismissed.", changed: false };
      }
      assertAlertTransition(alert.status, "dismissed");
      return {
        state: {
          ...state,
          alerts: state.alerts.map((candidate) =>
            candidate.id === alert.id ? { ...candidate, status: "dismissed" } : candidate,
          ),
        },
        summary: "Alert dismissed. It remains unresolved.",
        changed: true,
      };
    }

    case "resolve_alert": {
      const alert = state.alerts.find((candidate) => candidate.id === action.alertId);
      if (!alert) {
        throw new SidequestError("INVALID_INPUT", `Alert ${action.alertId} does not exist.`);
      }
      if (alert.status === "resolved") {
        return { state, summary: "Alert already resolved.", changed: false };
      }
      assertAlertTransition(alert.status, "resolved");
      return {
        state: {
          ...state,
          alerts: state.alerts.map((candidate) =>
            candidate.id === alert.id ? { ...candidate, status: "resolved" } : candidate,
          ),
        },
        summary: "Alert resolved. Game engagement is unchanged.",
        changed: true,
      };
    }

    case "set_engagement": {
      const session = requireSession(state);
      if (action.engagement === "quest") {
        const active = session.activeQuestId
          ? state.quests.find((quest) => quest.id === session.activeQuestId)
          : undefined;
        if (!active || active.status !== "accepted" || active.sessionId !== session.id) {
          throw new SidequestError(
            "INVALID_STATE",
            "Quest engagement requires an accepted active quest.",
          );
        }
      }
      return {
        state: {
          ...state,
          session: {
            ...session,
            engagement: action.engagement,
            ...(action.engagement === "quest" ? { activeGameId: undefined } : {}),
            ...(action.engagement === "game" && action.gameId
              ? { activeGameId: action.gameId }
              : {}),
            ...(action.engagement === "idle"
              ? { activeQuestId: undefined, activeGameId: undefined }
              : {}),
            lastActivityAt: at,
          },
        },
        summary: `Engagement set to ${action.engagement}${action.gameId ? ` (${action.gameId})` : ""}.`,
        changed: true,
      };
    }

    case "update_preferences": {
      if (Object.keys(action.patch).length === 0) {
        throw new SidequestError(
          "INVALID_INPUT",
          "update_preferences requires at least one field.",
        );
      }
      return {
        state: {
          ...state,
          preferences: mergePreferences(state.preferences, action.patch),
        },
        summary: "Preferences updated.",
        changed: true,
      };
    }

    case "reset_preferences": {
      return {
        state: { ...state, preferences: resetPreferences() },
        summary: "Preferences reset to defaults.",
        changed: true,
      };
    }

    default: {
      const exhaustive: never = action;
      throw new SidequestError("INVALID_INPUT", `Unsupported action: ${String(exhaustive)}`);
    }
  }
}
