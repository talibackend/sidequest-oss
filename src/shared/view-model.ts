import { DEFAULT_PREFERENCES } from "./schema.js";
import type {
  Alert,
  ArcadeViewState,
  Preferences,
  Quest,
  Session,
  ViewHealth,
  ViewSnapshot,
} from "./schema.js";

export type {
  Action,
  ActionResult,
  ActionFailure,
  ActionSuccess,
  AgentStatus,
  AgentAttentionEvent,
  Alert,
  AlertType,
  ArcadeViewState,
  ConflictRisk,
  Engagement,
  EvidenceAnchor,
  HealthResponse,
  OpenVisioHealth,
  Preferences,
  Quest,
  QuestStatus,
  QuestType,
  Session,
  SkipReason,
  StartWaitInput,
  UpdatePreferencesPatch,
  UpdateWaitPatch,
  ViewHealth,
  ViewLinks,
  ViewSnapshot,
} from "./schema.js";

export const UNRESOLVED_ALERT_STATUSES = new Set(["pending", "seen"]);

export function unresolvedAlerts(alerts: readonly Alert[]): Alert[] {
  return alerts.filter((alert) => UNRESOLVED_ALERT_STATUSES.has(alert.status));
}

export function buildArcadeViewState(
  session: Session | null,
  alerts: readonly Alert[],
): ArcadeViewState {
  return {
    supported: true,
    ...(session?.activeGameId ? { activeGameId: session.activeGameId } : {}),
    unresolvedCount: unresolvedAlerts(alerts).length,
  };
}

export function emptySnapshot(
  seq: number,
  preferences: Preferences = DEFAULT_PREFERENCES,
  health: ViewHealth = { daemon: "ok", openvisio: "unknown", state: "ok" },
  quests: Quest[] = [],
  alerts: Alert[] = [],
  session: Session | null = null,
): ViewSnapshot {
  return {
    seq,
    session,
    recommendationStatus: "idle",
    quests,
    alerts,
    preferences,
    arcade: buildArcadeViewState(session, alerts),
    health,
  };
}
