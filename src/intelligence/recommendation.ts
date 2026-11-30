import { newId } from "../shared/ids.js";
import type { Preferences, Quest, Session } from "../shared/schema.js";
import type { IntelligenceCandidate } from "./port.js";

export interface QuestBuildOptions {
  now?: Date;
  limit?: number;
  /** Default quest TTL. The session end always wins when earlier. */
  ttlMs?: number;
}

const DEFAULT_TTL_MS = 30 * 60_000;

/**
 * Phase 1 stub recommendation service. It deterministically turns normalized
 * intelligence candidates into quests, applying preference and conflict hard
 * filters. Ranking and generation templates land in Phases 2 and 3.
 */
export function candidatesToQuests(
  candidates: readonly IntelligenceCandidate[],
  session: Session,
  preferences: Preferences,
  options: QuestBuildOptions = {},
): Quest[] {
  const now = options.now ?? new Date();
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const limit = options.limit ?? 5;
  const sessionEnd =
    session.expectedMinutes === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(session.startedAt) + session.expectedMinutes * 60_000;
  const expiresAtMs = Math.min(now.getTime() + ttlMs, sessionEnd);
  const expiresAt = new Date(
    Number.isFinite(expiresAtMs) ? expiresAtMs : now.getTime() + ttlMs,
  ).toISOString();
  const inFlight = new Set(session.filesInFlight);
  const seen = new Set<string>();
  const quests: Quest[] = [];

  for (const candidate of candidates) {
    if (quests.length >= limit) break;
    if (!preferences.preferredQuestTypes.includes(candidate.questType)) continue;
    const estimatedMinutes = candidate.estimatedMinutes ?? 10;
    if (estimatedMinutes > preferences.maxQuestMinutes) continue;
    if (candidate.conflict === "overlap") continue;
    if (candidate.files.some((file) => inFlight.has(file))) continue;

    const dedupeKey = `${candidate.questType}:${candidate.title}:${candidate.files.join(",")}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    quests.push({
      id: newId("quest"),
      sessionId: session.id,
      title: candidate.title,
      summary: candidate.summary,
      type: candidate.questType,
      rationale: [candidate.summary],
      evidence: candidate.evidence,
      files: [...candidate.files],
      estimatedMinutes,
      difficulty: estimatedMinutes <= 10 ? "small" : "medium",
      conflict: candidate.conflict ?? "unknown",
      status: "recommended",
      source: {
        tool: candidate.tool,
        generatedAt: now.toISOString(),
        cacheKey: candidate.id,
      },
      ...(candidate.action ? { action: candidate.action } : {}),
      createdAt: now.toISOString(),
      expiresAt,
    });
  }

  return quests;
}
