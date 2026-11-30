import { SidequestError } from "../shared/errors.js";
import { newId } from "../shared/ids.js";
import type {
  Action,
  Alert,
  Preferences,
  Quest,
  Session,
  UpdatePreferencesPatch,
} from "../shared/schema.js";
import { validateWorkspace } from "../shared/validation.js";
import { clonePreferences, type PersistedState } from "./state.js";

export interface ApplyResult {
  state: PersistedState;
  summary: string;
  changed: boolean;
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

function mergePreferences(current: Preferences, patch: UpdatePreferencesPatch): Preferences {
  const next = clonePreferences(current);
  if (patch.autoRecommend !== undefined) next.autoRecommend = patch.autoRecommend;
  if (patch.autoPauseEnabled !== undefined) next.autoPauseEnabled = patch.autoPauseEnabled;
  if (patch.pauseCategories !== undefined) {
    next.pauseCategories = { ...next.pauseCategories, ...patch.pauseCategories };
  }
  if (patch.criticalAlwaysInterrupts !== undefined) {
    next.criticalAlwaysInterrupts = patch.criticalAlwaysInterrupts;
  }
  if (patch.quietMode !== undefined) next.quietMode = patch.quietMode;
  if (patch.notificationCadence !== undefined) {
    next.notificationCadence = patch.notificationCadence;
  }
  if (patch.preferredQuestTypes !== undefined) {
    next.preferredQuestTypes = [...patch.preferredQuestTypes];
  }
  if (patch.maxQuestMinutes !== undefined) next.maxQuestMinutes = patch.maxQuestMinutes;
  if (patch.webPort !== undefined) next.webPort = patch.webPort;
  if (patch.tuiTheme !== undefined) next.tuiTheme = patch.tuiTheme;
  if (patch.alertSoundEnabled !== undefined) next.alertSoundEnabled = patch.alertSoundEnabled;
  return next;
}

/**
 * Pure-ish domain transition for Phase 0. It never touches the filesystem or
 * network; the daemon persists the returned state and increments the sequence.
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
      const session: Session = {
        id: newId("sess"),
        workspace,
        status: action.input.status ?? "working",
        startedAt: at,
        filesInFlight: [...action.input.filesInFlight],
        engagement: "idle",
        lastActivityAt: at,
        ...(action.input.agentTaskId ? { agentTaskId: action.input.agentTaskId } : {}),
        ...(action.input.taskSummary ? { taskSummary: action.input.taskSummary } : {}),
        ...(action.input.expectedMinutes !== undefined
          ? { expectedMinutes: action.input.expectedMinutes }
          : {}),
        ...(action.input.branch ? { branch: action.input.branch } : {}),
        ...(action.input.worktree ? { worktree: action.input.worktree } : {}),
      };
      return {
        state: {
          ...state,
          session,
          recommendationStatus: "idle",
          quests: [],
        },
        summary: `Wait session started for ${workspace}.`,
        changed: true,
      };
    }

    case "update_wait": {
      const session = requireSession(state);
      const hasPatch = Object.keys(action.patch).length > 0;
      if (!hasPatch) {
        throw new SidequestError("INVALID_INPUT", "update_wait requires at least one field.");
      }
      const nextSession: Session = {
        ...session,
        ...(action.patch.status !== undefined ? { status: action.patch.status } : {}),
        ...(action.patch.expectedMinutes !== undefined
          ? { expectedMinutes: action.patch.expectedMinutes }
          : {}),
        ...(action.patch.taskSummary !== undefined
          ? { taskSummary: action.patch.taskSummary }
          : {}),
        ...(action.patch.filesInFlight !== undefined
          ? { filesInFlight: [...action.patch.filesInFlight] }
          : {}),
        lastActivityAt: at,
      };
      return {
        state: { ...state, session: nextSession },
        summary: "Wait session updated.",
        changed: true,
      };
    }

    case "end_wait": {
      requireSession(state);
      const completed = state.quests.filter((quest) => quest.status === "completed").length;
      const skipped = state.quests.filter((quest) => quest.status === "skipped").length;
      return {
        state: { ...state, session: null, recommendationStatus: "idle", quests: [] },
        summary: `Wait session ended. ${completed} quest(s) completed, ${skipped} skipped.`,
        changed: true,
      };
    }

    case "recommend": {
      requireSession(state);
      throw new SidequestError(
        "INTELLIGENCE_UNAVAILABLE",
        "The recommendation engine is not part of the Phase 0 foundation.",
      );
    }

    case "accept_quest": {
      const session = requireSession(state);
      const quest = requireQuest(state, action.questId);
      if (quest.status !== "recommended") {
        throw new SidequestError("INVALID_STATE", `Quest ${quest.id} cannot be accepted.`);
      }
      return {
        state: {
          ...state,
          quests: state.quests.map((candidate) =>
            candidate.id === quest.id ? { ...candidate, status: "accepted" } : candidate,
          ),
          session: { ...session, engagement: "quest", activeQuestId: quest.id, lastActivityAt: at },
        },
        summary: `Accepted quest: ${quest.title}`,
        changed: true,
      };
    }

    case "skip_quest": {
      const session = requireSession(state);
      const quest = requireQuest(state, action.questId);
      if (quest.status !== "recommended" && quest.status !== "accepted") {
        throw new SidequestError("INVALID_STATE", `Quest ${quest.id} cannot be skipped.`);
      }
      const active = session.activeQuestId === quest.id;
      return {
        state: {
          ...state,
          quests: state.quests.map((candidate) =>
            candidate.id === quest.id
              ? {
                  ...candidate,
                  status: "skipped",
                  ...(action.reason ? { feedback: { reason: action.reason } } : {}),
                }
              : candidate,
          ),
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
      if (quest.status !== "accepted") {
        throw new SidequestError("INVALID_STATE", `Quest ${quest.id} cannot be completed.`);
      }
      const active = session.activeQuestId === quest.id;
      return {
        state: {
          ...state,
          quests: state.quests.map((candidate) =>
            candidate.id === quest.id
              ? {
                  ...candidate,
                  status: "completed",
                  feedback: {
                    ...(candidate.feedback ?? {}),
                    ...(action.actualMinutes !== undefined
                      ? { actualMinutes: action.actualMinutes }
                      : {}),
                  },
                }
              : candidate,
          ),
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
      if (alert.status === "resolved") {
        throw new SidequestError("INVALID_STATE", "A resolved alert cannot be dismissed.");
      }
      if (alert.status === "dismissed") {
        return { state, summary: "Alert already dismissed.", changed: false };
      }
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
      return {
        state: {
          ...state,
          session: { ...session, engagement: action.engagement, lastActivityAt: at },
        },
        summary: `Engagement set to ${action.engagement}.`,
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
        state: { ...state, preferences: mergePreferences(state.preferences, action.patch) },
        summary: "Preferences updated.",
        changed: true,
      };
    }

    default: {
      const exhaustive: never = action;
      throw new SidequestError("INVALID_INPUT", `Unsupported action: ${String(exhaustive)}`);
    }
  }
}
