/**
 * Single entry point for domain transition rules. View code must never mutate
 * session, quest, alert, or preference state directly.
 */
export {
  assertAgentStatusTransition,
  canTransitionAgentStatus,
  DEFAULT_STALE_AFTER_MS,
  deriveWaitWindow,
  isSessionStale,
  isTerminalAgentStatus,
  normalizeFilesInFlight,
} from "./session.js";
export {
  assertQuestOwnership,
  assertQuestTransition,
  canTransitionQuestStatus,
  expireSessionQuests,
  expireStaleQuests,
  expireSupersededQuests,
  isQuestExpired,
  isTerminalQuestStatus,
} from "./quest.js";
export {
  assertAlertTransition,
  canTransitionAlertStatus,
  pauseCategoriesFor,
  shouldPauseForAlert,
} from "./alert.js";
export {
  clonePreferences,
  mergePreferences,
  resetPreferences,
  sanitizePreferences,
} from "./preferences.js";
