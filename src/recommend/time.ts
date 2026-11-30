import type { Quest, QuestType, Session } from "../shared/schema.js";
import { deriveWaitWindow } from "../domain/session.js";
import type { CandidateTemplate, QuestCandidate } from "./candidates.js";

export type EstimateConfidence = "high" | "medium" | "low";

export interface TimeEstimate {
  minutes: number;
  confidence: EstimateConfidence;
}

/**
 * Baseline effort per template. These are deliberately approximate; the UI
 * always labels them as estimates and local feedback can calibrate them.
 */
export const TEMPLATE_BASELINE_MINUTES: Readonly<Record<CandidateTemplate, number>> = {
  hotspot_review: 12,
  caller_impact: 8,
  marker_cleanup: 5,
  symbol_docs: 10,
  test_gap: 15,
  change_impact: 15,
  orientation: 5,
};

const READ_ONLY_TYPES: ReadonlySet<QuestType> = new Set(["review", "investigate", "orientation"]);

/**
 * Estimate quest minutes from the template baseline, evidence breadth, size
 * signal, and caller/dependent count. The result is clamped to the configured
 * maximum and always carries a coarse confidence.
 */
export function estimateCandidateTime(candidate: QuestCandidate): TimeEstimate {
  const baseline = candidate.estimatedMinutes ?? TEMPLATE_BASELINE_MINUTES[candidate.template];
  let minutes = baseline;

  const anchors = candidate.evidence.length;
  if (anchors > 3) minutes += 3;
  else if (anchors > 1) minutes += 1;

  if (candidate.sizeSignal === "medium") minutes += 5;

  // A caller/impact quest over many anchors is broader than a single-file read.
  if (candidate.template === "caller_impact" && anchors >= 3) minutes += 2;

  // Keep the raw estimate for hard filtering; the engine clamps the final
  // displayed value to the configured maximum.
  minutes = Math.max(1, Math.min(480, Math.round(minutes)));

  const confidence: EstimateConfidence =
    candidate.estimatedMinutes !== undefined && anchors <= 3
      ? "high"
      : anchors >= 1
        ? "medium"
        : "low";

  return { minutes, confidence };
}

/** Remaining wait minutes derived from the session; null when unknown. */
export function remainingWaitMinutes(session: Session, now: Date = new Date()): number | null {
  return deriveWaitWindow(session, now).remainingMinutes;
}

/**
 * A quest must not exceed the remaining wait window. With no estimate we do
 * not pretend to know; the ranker prefers short, read-only work instead.
 */
export function fitsWaitWindow(minutes: number, remainingMinutes: number | null): boolean {
  if (remainingMinutes === null) return true;
  return minutes <= Math.max(1, Math.ceil(remainingMinutes));
}

/** True when the estimate fits with the recommended two-minute buffer. */
export function fitsWithBuffer(minutes: number, remainingMinutes: number | null): boolean {
  if (remainingMinutes === null) return false;
  return minutes + 2 <= remainingMinutes;
}

export function isReadOnlyQuestType(type: QuestType): boolean {
  return READ_ONLY_TYPES.has(type);
}

/** Estimate actual minutes from feedback; used by calibration. */
export function clampedActualMinutes(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return null;
  return Math.min(1440, Math.max(1, Math.round(value)));
}

/** Find the most recent completed quest of a type for a rough local baseline. */
export function actualMinutesForType(quests: readonly Quest[], type: QuestType): number | null {
  const values = quests
    .filter(
      (quest) =>
        quest.type === type &&
        quest.status === "completed" &&
        clampedActualMinutes(quest.feedback?.actualMinutes) !== null,
    )
    .map((quest) => clampedActualMinutes(quest.feedback?.actualMinutes))
    .filter((value): value is number => value !== null);
  if (values.length === 0) return null;
  values.sort((left, right) => left - right);
  return values[Math.floor(values.length / 2)] ?? null;
}
