import { DEFAULT_PREFERENCES } from "./schema.js";
import type {
  Alert,
  AlertCounts,
  ArcadeViewState,
  Preferences,
  Quest,
  Session,
  ViewHealth,
  ViewSnapshot,
  WaitWindow,
} from "./schema.js";
import { deriveWaitWindow } from "../domain/session.js";

export type {
  Action,
  ActionResult,
  ActionFailure,
  ActionSuccess,
  AgentStatus,
  AgentAttentionEvent,
  Alert,
  AlertCounts,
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
  WaitWindow,
} from "./schema.js";

// Dismissal is presentation only: a dismissed alert is still unresolved until
// someone explicitly resolves it.
export const UNRESOLVED_ALERT_STATUSES = new Set(["pending", "seen", "dismissed"]);

export function unresolvedAlerts(alerts: readonly Alert[]): Alert[] {
  return alerts.filter((alert) => UNRESOLVED_ALERT_STATUSES.has(alert.status));
}

export function buildAlertCounts(alerts: readonly Alert[]): AlertCounts {
  return {
    unread: alerts.filter((alert) => alert.status === "pending").length,
    unresolved: unresolvedAlerts(alerts).length,
  };
}

export function buildWaitWindow(
  session: Session | null,
  now: Date = new Date(),
): WaitWindow | null {
  return session ? deriveWaitWindow(session, now) : null;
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
  now: Date = new Date(),
): ViewSnapshot {
  return {
    seq,
    session,
    wait: buildWaitWindow(session, now),
    recommendationStatus: "idle",
    quests,
    alerts,
    alertCounts: buildAlertCounts(alerts),
    preferences,
    arcade: buildArcadeViewState(session, alerts),
    health,
  };
}
