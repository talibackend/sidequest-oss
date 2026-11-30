import type { Preferences, Quest, Session } from "../shared/schema.js";
import type { QuestCandidate } from "../recommend/candidates.js";
import { buildQuests } from "../recommend/engine.js";
import { remainingWaitMinutes } from "../recommend/time.js";

export interface QuestBuildOptions {
  now?: Date;
  limit?: number;
  /** Default quest TTL. The session end always wins when earlier. */
  ttlMs?: number;
  /** Explicitly include quests that exceed the remaining wait window. */
  allowOverWindow?: boolean;
  recentQuests?: readonly Quest[];
  contextFiles?: readonly string[];
  latencyMs?: number;
  cached?: boolean;
  degraded?: boolean;
}

/**
 * Turns filtered candidates into ranked, explained quests. Phase 3 owns the
 * scoring and copy; this module remains the stable import used by the service.
 */
export function candidatesToQuests(
  candidates: readonly QuestCandidate[],
  session: Session,
  preferences: Preferences,
  options: QuestBuildOptions = {},
): Quest[] {
  const now = options.now ?? new Date();
  return buildQuests(candidates, session, preferences, {
    now,
    limit: options.limit ?? 5,
    remainingMinutes: remainingWaitMinutes(session, now),
    allowOverWindow: options.allowOverWindow ?? false,
    recentQuests: options.recentQuests ?? [],
    contextFiles: options.contextFiles ?? [],
    ttlMs: options.ttlMs,
    latencyMs: options.latencyMs ?? 0,
    cached: options.cached ?? false,
    degraded: options.degraded ?? false,
  }).quests;
}
