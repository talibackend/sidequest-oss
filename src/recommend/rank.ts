import type { Preferences, Session } from "../shared/schema.js";
import type { QuestCandidate } from "./candidates.js";
import { recentSkipPenalty, type FeedbackModel } from "./feedback.js";
import { estimateCandidateTime, fitsWithBuffer, isReadOnlyQuestType } from "./time.js";

/** Weights from architecture §6.2. Each factor is normalized to 0..1. */
export const RANKING_WEIGHTS = {
  relevance: 0.3,
  waitFit: 0.2,
  impactRisk: 0.2,
  evidenceConfidence: 0.15,
  preferenceNovelty: 0.15,
} as const;

export const CONFLICT_PENALTY = {
  none: 0,
  read_only: 0.12,
  unknown: 0.08,
  overlap: 0.5,
} as const;

export interface RankContext {
  session: Session;
  preferences: Preferences;
  feedback: FeedbackModel;
  remainingMinutes: number | null;
  /** Files surfaced by resolve_context for task relevance. */
  contextFiles?: readonly string[];
}

export interface RankedCandidate {
  candidate: QuestCandidate;
  estimatedMinutes: number;
  estimateConfidence: "high" | "medium" | "low";
  score: number;
  factors: {
    relevance: number;
    waitFit: number;
    impactRisk: number;
    evidenceConfidence: number;
    preferenceNovelty: number;
    conflictPenalty: number;
    skipPenalty: number;
  };
}

/**
 * Rank candidates deterministically. The same session, evidence, and feedback
 * always produce the same order; ties break on shorter estimate, newer
 * evidence, then the stable candidate key.
 */
export function rankCandidates(
  candidates: readonly QuestCandidate[],
  context: RankContext,
): RankedCandidate[] {
  const ranked = candidates.map((candidate) => {
    const estimate = estimateCandidateTime(candidate);
    const relevance = relevanceScore(candidate, context);
    const waitFit = waitFitScore(estimate.minutes, context.remainingMinutes);
    const impactRisk = impactScore(candidate);
    const evidenceConfidence = evidenceScore(candidate);
    const preferenceNovelty = preferenceScore(candidate, context);
    const conflictPenalty = CONFLICT_PENALTY[candidate.conflict];
    const skipPenalty = recentSkipPenalty(candidate, context.feedback);
    const score =
      RANKING_WEIGHTS.relevance * relevance +
      RANKING_WEIGHTS.waitFit * waitFit +
      RANKING_WEIGHTS.impactRisk * impactRisk +
      RANKING_WEIGHTS.evidenceConfidence * evidenceConfidence +
      RANKING_WEIGHTS.preferenceNovelty * preferenceNovelty -
      conflictPenalty -
      skipPenalty;
    return {
      candidate,
      estimatedMinutes: estimate.minutes,
      estimateConfidence: estimate.confidence,
      score: round(score),
      factors: {
        relevance,
        waitFit,
        impactRisk,
        evidenceConfidence,
        preferenceNovelty,
        conflictPenalty,
        skipPenalty,
      },
    };
  });

  return ranked.sort(compareRanked);
}

export function compareRanked(left: RankedCandidate, right: RankedCandidate): number {
  if (left.score !== right.score) return right.score - left.score;
  if (left.estimatedMinutes !== right.estimatedMinutes) {
    return left.estimatedMinutes - right.estimatedMinutes;
  }
  const leftFetched = newestEvidenceTime(left.candidate);
  const rightFetched = newestEvidenceTime(right.candidate);
  if (leftFetched !== rightFetched) return rightFetched - leftFetched;
  return stableKey(left.candidate).localeCompare(stableKey(right.candidate));
}

/** Relevance: task-linked files first, then same directory, then generic work. */
function relevanceScore(candidate: QuestCandidate, context: RankContext): number {
  const taskFiles = new Set([...context.session.filesInFlight, ...(context.contextFiles ?? [])]);
  if (taskFiles.size > 0) {
    for (const file of candidate.files) {
      if (taskFiles.has(file)) return 1;
      for (const taskFile of taskFiles) {
        if (sameDirectory(file, taskFile)) return 0.7;
      }
    }
  }
  if (candidate.template === "change_impact" || candidate.template === "hotspot_review") {
    return 0.75;
  }
  if (isReadOnlyQuestType(candidate.questType)) return 0.55;
  return 0.4;
}

/** Wait fit: full when the estimate fits with a buffer, partial near the end. */
function waitFitScore(minutes: number, remainingMinutes: number | null): number {
  if (remainingMinutes === null) {
    // Unknown window: prefer short work, never claim certainty.
    return minutes <= 5 ? 0.8 : minutes <= 10 ? 0.6 : 0.35;
  }
  if (fitsWithBuffer(minutes, remainingMinutes)) return 1;
  if (minutes <= remainingMinutes) return 0.75;
  return 0;
}

/** Impact signal: broad, read-only reviews and high-score hotspots score higher. */
function impactScore(candidate: QuestCandidate): number {
  if (candidate.template === "change_impact") return 1;
  if (candidate.template === "hotspot_review") {
    return candidate.sizeSignal === "medium" ? 0.9 : 0.7;
  }
  if (candidate.template === "test_gap") return 0.8;
  if (candidate.sizeSignal === "medium") return 0.7;
  return isReadOnlyQuestType(candidate.questType) ? 0.6 : 0.5;
}

function evidenceScore(candidate: QuestCandidate): number {
  if (candidate.template === "orientation") return 0.5;
  if (candidate.evidence.length >= 2) return 1;
  return candidate.evidence.length === 1 ? 0.75 : 0.2;
}

function preferenceScore(candidate: QuestCandidate, context: RankContext): number {
  const preferred = context.preferences.preferredQuestTypes.includes(candidate.questType);
  const key = `${candidate.questType}\u0000${candidate.files[0] ?? ""}`;
  const novelty = context.feedback.excludedKeys.has(key) ? 0.2 : 1;
  return (preferred ? 1 : 0.35) * novelty;
}

function newestEvidenceTime(candidate: QuestCandidate): number {
  let newest = 0;
  for (const item of candidate.evidence) {
    if (!item.fetchedAt) continue;
    const parsed = Date.parse(item.fetchedAt);
    if (Number.isFinite(parsed)) newest = Math.max(newest, parsed);
  }
  return newest;
}

function stableKey(candidate: QuestCandidate): string {
  return `${candidate.template}\u0000${candidate.questType}\u0000${candidate.title}\u0000${candidate.files.join(",")}`;
}

function sameDirectory(left: string, right: string): boolean {
  const leftDir = left.includes("/") ? left.slice(0, left.lastIndexOf("/")) : "";
  const rightDir = right.includes("/") ? right.slice(0, right.lastIndexOf("/")) : "";
  return leftDir !== "" && leftDir === rightDir;
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
