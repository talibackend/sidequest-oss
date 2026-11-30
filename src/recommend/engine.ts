import { newId } from "../shared/ids.js";
import type { Preferences, Quest, Session } from "../shared/schema.js";
import type { QuestCandidate } from "./candidates.js";
import { explainCandidate } from "./explain.js";
import {
  buildFeedbackModel,
  calibrateEstimate,
  candidateKey,
  type FeedbackModel,
} from "./feedback.js";
import {
  countFiltered,
  countGenerated,
  createMetrics,
  recordOutcome,
  type RecommendationMetrics,
} from "./metrics.js";
import { rankCandidates, type RankedCandidate } from "./rank.js";
import { estimateCandidateTime, fitsWaitWindow, isReadOnlyQuestType } from "./time.js";

const DEFAULT_TTL_MS = 30 * 60_000;

export interface BuildQuestsOptions {
  now?: Date;
  limit?: number;
  remainingMinutes?: number | null;
  /** Explicitly ask for a longer list; lets over-window work through. */
  allowOverWindow?: boolean;
  recentQuests?: readonly Quest[];
  contextFiles?: readonly string[];
  ttlMs?: number;
  latencyMs?: number;
  cached?: boolean;
  degraded?: boolean;
}

export interface FilteredCandidate {
  candidate: QuestCandidate;
  reason:
    "max_minutes" | "wait_window" | "already_seen" | "duplicate" | "type_preference" | "conflict";
}

export interface BuiltQuests {
  quests: Quest[];
  ranked: RankedCandidate[];
  filtered: FilteredCandidate[];
  feedback: FeedbackModel;
  metrics: RecommendationMetrics;
}

/**
 * Apply time fit, dedupe, exclusions, ranking, and explanations. Conflict
 * safety is enforced earlier by `filterCandidates`; this stage never widens it.
 */
export function buildQuests(
  candidates: readonly QuestCandidate[],
  session: Session,
  preferences: Preferences,
  options: BuildQuestsOptions = {},
): BuiltQuests {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 3;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const remainingMinutes = options.remainingMinutes ?? null;
  const allowOverWindow = options.allowOverWindow ?? false;
  const feedback = buildFeedbackModel(options.recentQuests ?? [], session.id, now);
  const metrics = createMetrics(now);
  const filtered: FilteredCandidate[] = [];
  const seen = new Set<string>();
  const eligible: QuestCandidate[] = [];

  for (const candidate of candidates) {
    const estimate = estimateCandidateTime(candidate);
    const calibrated = calibrateEstimate(candidate.questType, estimate.minutes, feedback);
    const key = candidateKey(candidate);

    if (
      candidate.conflict === "overlap" ||
      (!isReadOnlyQuestType(candidate.questType) &&
        overlapsInFlight(candidate.files, session.filesInFlight))
    ) {
      filtered.push({ candidate, reason: "conflict" });
      countFiltered(metrics, "conflict");
      continue;
    }
    if (feedback.excludedKeys.has(key)) {
      filtered.push({ candidate, reason: "already_seen" });
      countFiltered(metrics, "already_seen");
      continue;
    }
    if (!preferences.preferredQuestTypes.includes(candidate.questType)) {
      filtered.push({ candidate, reason: "type_preference" });
      countFiltered(metrics, "type_preference");
      continue;
    }
    if (calibrated > preferences.maxQuestMinutes) {
      filtered.push({ candidate, reason: "max_minutes" });
      countFiltered(metrics, "max_minutes");
      continue;
    }
    if (!allowOverWindow && !fitsWaitWindow(calibrated, remainingMinutes)) {
      filtered.push({ candidate, reason: "wait_window" });
      countFiltered(metrics, "wait_window");
      continue;
    }
    if (seen.has(key)) {
      filtered.push({ candidate, reason: "duplicate" });
      countFiltered(metrics, "duplicate");
      continue;
    }
    seen.add(key);
    eligible.push(candidate);
  }

  const ranked = rankCandidates(eligible, {
    session,
    preferences,
    feedback,
    remainingMinutes,
    ...(options.contextFiles ? { contextFiles: options.contextFiles } : {}),
  });

  const expiresAt = computeExpiry(session, now, ttlMs);
  const quests: Quest[] = [];
  for (const item of ranked) {
    if (quests.length >= limit) break;
    const candidate = item.candidate;
    const rationale = explainCandidate(item, {
      remainingMinutes,
      ...(session.taskSummary ? { taskSummary: session.taskSummary } : {}),
    });
    const calibrated = calibrateEstimate(candidate.questType, item.estimatedMinutes, feedback);
    const key = candidateKey(candidate);
    countGenerated(metrics, candidate.questType);
    quests.push({
      id: newId("quest"),
      sessionId: session.id,
      title: candidate.title,
      summary: candidate.summary,
      type: candidate.questType,
      rationale,
      evidence: candidate.evidence,
      files: [...candidate.files],
      estimatedMinutes: Math.max(1, Math.min(preferences.maxQuestMinutes, calibrated)),
      estimateConfidence: item.estimateConfidence,
      difficulty: candidate.sizeSignal,
      conflict: candidate.conflict,
      status: "recommended",
      template: candidate.template,
      dedupeKey: key,
      source: {
        tool: candidate.sourceTool,
        generatedAt: now.toISOString(),
        ...(candidate.contextKey ? { cacheKey: candidate.contextKey } : {}),
      },
      createdAt: now.toISOString(),
      expiresAt,
    });
  }

  recordOutcome(metrics, {
    latencyMs: options.latencyMs ?? 0,
    cached: options.cached ?? false,
    degraded: options.degraded ?? false,
    empty: quests.length === 0,
  });

  return { quests, ranked, filtered, feedback, metrics };
}

export function computeExpiry(session: Session, now: Date, ttlMs: number): string {
  const sessionEnd =
    session.expectedMinutes === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(session.startedAt) + session.expectedMinutes * 60_000;
  const expiresAtMs = Math.min(now.getTime() + ttlMs, sessionEnd);
  return new Date(Number.isFinite(expiresAtMs) ? expiresAtMs : now.getTime() + ttlMs).toISOString();
}

/** Reuse existing quest IDs on refresh when the dedupe key still matches. */
export function reconcileRefreshedQuests(
  existing: readonly Quest[],
  fresh: readonly Quest[],
  sessionId: string,
): { additions: Quest[]; reused: Set<string> } {
  const byKey = new Map<string, Quest>();
  for (const quest of existing) {
    if (quest.sessionId !== sessionId || quest.status !== "recommended") continue;
    const key = quest.dedupeKey ?? legacyKey(quest);
    if (key && !byKey.has(key)) byKey.set(key, quest);
  }
  const additions: Quest[] = [];
  const reused = new Set<string>();
  for (const quest of fresh) {
    const key = quest.dedupeKey ?? legacyKey(quest);
    const prior = key ? byKey.get(key) : undefined;
    if (prior && !reused.has(prior.id)) {
      reused.add(prior.id);
      continue;
    }
    additions.push(quest);
  }
  return { additions, reused };
}

function overlapsInFlight(files: readonly string[], inFlight: readonly string[]): boolean {
  return files.some((file) =>
    inFlight.some((owned) => {
      const left = file.toLowerCase();
      const right = owned.toLowerCase();
      return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
    }),
  );
}

function legacyKey(quest: Quest): string {
  return `${quest.type}\u0000${quest.template ?? ""}\u0000${quest.files[0] ?? ""}\u0000${
    quest.evidence.find((item) => item.symbol)?.symbol ?? ""
  }`;
}
