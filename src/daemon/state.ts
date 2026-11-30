import { z } from "zod";
import {
  ActionResultSchema,
  AlertSchema,
  PreferencesSchema,
  QuestSchema,
  RecommendationStatusSchema,
  SCHEMA_VERSION,
  SessionSchema,
  DEFAULT_PREFERENCES,
} from "../shared/schema.js";
import type { Alert, Preferences, Quest, Session } from "../shared/schema.js";

export const PersistedStateSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    seq: z.number().int().nonnegative(),
    session: SessionSchema.nullable(),
    recommendationStatus: RecommendationStatusSchema,
    quests: z.array(QuestSchema),
    alerts: z.array(AlertSchema),
    preferences: PreferencesSchema,
    requestResults: z.record(z.string(), ActionResultSchema),
    recoveredAt: z.string().optional(),
  })
  .strict();

export type PersistedState = z.infer<typeof PersistedStateSchema>;

export function clonePreferences(preferences: Preferences = DEFAULT_PREFERENCES): Preferences {
  return {
    ...preferences,
    pauseCategories: { ...preferences.pauseCategories },
    preferredQuestTypes: [...preferences.preferredQuestTypes],
  };
}

export function createEmptyState(): PersistedState {
  return {
    schemaVersion: SCHEMA_VERSION,
    seq: 0,
    session: null,
    recommendationStatus: "idle",
    quests: [] as Quest[],
    alerts: [] as Alert[],
    preferences: clonePreferences(),
    requestResults: {},
  };
}

export type { Alert, Preferences, Quest, Session };
