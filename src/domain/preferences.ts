import {
  DEFAULT_PREFERENCES,
  PreferencesSchema,
  type Preferences,
  type UpdatePreferencesPatch,
} from "../shared/schema.js";

export function clonePreferences(preferences: Preferences = DEFAULT_PREFERENCES): Preferences {
  return {
    ...preferences,
    pauseCategories: { ...preferences.pauseCategories },
    preferredQuestTypes: [...preferences.preferredQuestTypes],
  };
}

/** Apply a validated partial patch without dropping unrelated fields. */
export function mergePreferences(current: Preferences, patch: UpdatePreferencesPatch): Preferences {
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
 * Persisted preferences are untrusted input. Invalid payloads fall back to
 * defaults field-by-field so a corrupt preference cannot break daemon startup.
 */
export function sanitizePreferences(value: unknown): Preferences {
  const parsed = PreferencesSchema.safeParse(value);
  if (parsed.success) return clonePreferences(parsed.data);
  const fallback = clonePreferences();
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback;
  const record = value as Record<string, unknown>;
  const partial = PreferencesSchema.partial().safeParse(record);
  if (!partial.success) return fallback;
  return clonePreferences({ ...fallback, ...partial.data });
}

export function resetPreferences(): Preferences {
  return clonePreferences();
}
