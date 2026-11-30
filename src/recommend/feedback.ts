import type { Quest, QuestType } from "../shared/schema.js";
import type { QuestCandidate } from "./candidates.js";
import { actualMinutesForType } from "./time.js";

export interface FeedbackModel {
  /** Quests already accepted, completed, or skipped in this session. */
  excludedKeys: Set<string>;
  /** Skip counts by quest type within the session. */
  skippedTypes: Record<string, number>;
  /** Skip counts by primary file within the session. */
  skippedFiles: Record<string, number>;
  /** Median actual minutes by quest type, when at least one completion exists. */
  actualMinutesByType: Record<string, number>;
  /** Skip counts by candidate dedupe key. */
  skippedKeys: Record<string, number>;
}

const SESSION_SKIP_TTL_MS = 45 * 60_000;

/**
 * Build a session-scoped feedback model from quest history. It never rewrites
 * history and never globally suppresses a type from a single skip.
 */
export function buildFeedbackModel(
  quests: readonly Quest[],
  sessionId: string,
  now: Date = new Date(),
): FeedbackModel {
  const model: FeedbackModel = {
    excludedKeys: new Set(),
    skippedTypes: {},
    skippedFiles: {},
    actualMinutesByType: {},
    skippedKeys: {},
  };
  const nowMs = now.getTime();

  for (const quest of quests) {
    if (quest.sessionId !== sessionId) continue;
    const key = feedbackKey({
      questType: quest.type,
      template: quest.template,
      files: quest.files,
      evidence: quest.evidence,
    });
    if (quest.status === "accepted" || quest.status === "completed" || quest.status === "skipped") {
      model.excludedKeys.add(key);
    }
    if (quest.status === "skipped") {
      const createdAt = Date.parse(quest.completedAt ?? quest.createdAt);
      if (Number.isFinite(createdAt) && nowMs - createdAt > SESSION_SKIP_TTL_MS) continue;
      model.skippedTypes[quest.type] = (model.skippedTypes[quest.type] ?? 0) + 1;
      model.skippedKeys[key] = (model.skippedKeys[key] ?? 0) + 1;
      const primary = quest.files[0];
      if (primary) model.skippedFiles[primary] = (model.skippedFiles[primary] ?? 0) + 1;
    }
  }

  const types = new Set(quests.map((quest) => quest.type));
  for (const type of types) {
    const actual = actualMinutesForType(quests, type);
    if (actual !== null) model.actualMinutesByType[type] = actual;
  }

  return model;
}

/**
 * Penalty for a recently skipped type/file. A single skip is a mild signal;
 * repeated skips of the same type or evidence increase the penalty.
 */
export function recentSkipPenalty(
  candidate: Pick<QuestCandidate, "questType" | "files">,
  model: FeedbackModel,
): number {
  const typeSkips = model.skippedTypes[candidate.questType] ?? 0;
  const fileSkips = candidate.files.reduce(
    (total, file) => total + (model.skippedFiles[file] ?? 0),
    0,
  );
  const repeated = Math.max(typeSkips, fileSkips);
  if (repeated <= 1) return repeated * 0.05;
  return Math.min(0.3, 0.1 + (repeated - 1) * 0.05);
}

/**
 * Calibrate the template estimate using local completions. Calibration is
 * bounded and blended so one very fast or slow quest cannot dominate.
 */
export function calibrateEstimate(
  type: QuestType,
  estimateMinutes: number,
  model: FeedbackModel,
): number {
  const actual = model.actualMinutesByType[type];
  if (actual === undefined) return estimateMinutes;
  return Math.max(1, Math.round(estimateMinutes * 0.6 + actual * 0.4));
}

/** Stable dedupe key for a quest or candidate. */
export function feedbackKey(input: {
  questType: QuestType;
  template?: string;
  files: readonly string[];
  evidence?: readonly { path: string; symbol?: string; line?: number }[];
}): string {
  const template = input.template ?? "";
  const primary = input.files[0] ?? input.evidence?.[0]?.path ?? "";
  const symbol = input.evidence?.find((item) => item.symbol)?.symbol ?? "";
  return `${input.questType}\u0000${template}\u0000${primary}\u0000${symbol}`;
}

export function candidateKey(candidate: QuestCandidate): string {
  return feedbackKey({
    questType: candidate.questType,
    template: candidate.template,
    files: candidate.files,
    evidence: candidate.evidence,
  });
}

/** Feedback summary for status/debug views; contains no code or task content. */
export function feedbackSummary(model: FeedbackModel): Record<string, number> {
  return {
    skippedTypes: Object.keys(model.skippedTypes).length,
    skippedQuests: Object.values(model.skippedTypes).reduce((total, value) => total + value, 0),
    calibratedTypes: Object.keys(model.actualMinutesByType).length,
    excludedQuests: model.excludedKeys.size,
  };
}
