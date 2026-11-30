import { z } from "zod";
import {
  ActionResultSchema,
  AlertSchema,
  QuestSchema,
  RecommendationStatusSchema,
  SCHEMA_VERSION,
  SessionSchema,
} from "../shared/schema.js";
import type { Alert, Preferences, Quest, Session } from "../shared/schema.js";
import { clonePreferences, sanitizePreferences } from "../domain/preferences.js";

const PreferencesStateSchema: z.ZodType<Preferences, z.ZodTypeDef, unknown> = z
  .unknown()
  .transform((value) => sanitizePreferences(value));

export const PersistedStateSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    seq: z.number().int().nonnegative(),
    session: SessionSchema.nullable(),
    recommendationStatus: RecommendationStatusSchema,
    quests: z.array(QuestSchema),
    alerts: z.array(AlertSchema),
    preferences: PreferencesStateSchema,
    requestResults: z.record(z.string(), ActionResultSchema),
    recoveredAt: z.string().optional(),
  })
  .strict();

export type PersistedState = z.infer<typeof PersistedStateSchema>;

export { clonePreferences };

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
