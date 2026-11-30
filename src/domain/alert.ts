import { SidequestError } from "../shared/errors.js";
import type { Alert, AlertType, Preferences } from "../shared/schema.js";

export type AlertStatus = Alert["status"];

const ALLOWED_ALERT_TRANSITIONS: Readonly<Record<AlertStatus, readonly AlertStatus[]>> = {
  pending: ["seen", "dismissed", "resolved"],
  seen: ["dismissed", "resolved"],
  dismissed: ["seen", "resolved"],
  resolved: [],
};

export function canTransitionAlertStatus(from: AlertStatus, to: AlertStatus): boolean {
  if (from === to) return true;
  return ALLOWED_ALERT_TRANSITIONS[from].includes(to);
}

export function assertAlertTransition(from: AlertStatus, to: AlertStatus): void {
  if (!canTransitionAlertStatus(from, to)) {
    throw new SidequestError("INVALID_STATE", `Alert cannot move from ${from} to ${to}.`, {
      from,
      to,
    });
  }
}

/**
 * Arcade pause policy. Progress never pauses. A critical alert bypasses the
 * global and category switches when the engineer enabled critical interrupts.
 * Everything else follows the global switch and then its category switch.
 */
export function shouldPauseForAlert(
  alert: Pick<Alert, "type" | "priority">,
  preferences: Preferences,
): boolean {
  // Progress is informational and never pauses, even when marked critical.
  if (alert.type === "progress") {
    return false;
  }
  if (alert.priority === "critical" && preferences.criticalAlwaysInterrupts) {
    return true;
  }
  if (!preferences.autoPauseEnabled) {
    return false;
  }
  return preferences.pauseCategories[alert.type];
}

export function pauseCategoriesFor(type: AlertType, preferences: Preferences): boolean {
  return preferences.pauseCategories[type];
}
