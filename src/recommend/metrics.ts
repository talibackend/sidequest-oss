import type { ErrorCode } from "../shared/errors.js";

/**
 * Local, content-free recommendation counters. Only enum values and numbers
 * are allowed; titles, summaries, paths, URLs, task names, and agent names are
 * never recorded.
 */
export interface RecommendationMetrics {
  generatedByType: Record<string, number>;
  filteredByReason: Record<string, number>;
  recommendationLatencyMs: number;
  cached: boolean;
  degraded: boolean;
  empty: boolean;
  errorCode: ErrorCode | null;
  accepted: number;
  skipped: number;
  completed: number;
  timestamp: string;
}

const FORBIDDEN_KEY = /title|summary|path|file|url|task|agent|code|content|query/i;

export function createMetrics(now: Date = new Date()): RecommendationMetrics {
  return {
    generatedByType: {},
    filteredByReason: {},
    recommendationLatencyMs: 0,
    cached: false,
    degraded: false,
    empty: false,
    errorCode: null,
    accepted: 0,
    skipped: 0,
    completed: 0,
    timestamp: now.toISOString(),
  };
}

export function countGenerated(metrics: RecommendationMetrics, type: string): void {
  metrics.generatedByType[type] = (metrics.generatedByType[type] ?? 0) + 1;
}

export function countFiltered(metrics: RecommendationMetrics, reason: string): void {
  metrics.filteredByReason[reason] = (metrics.filteredByReason[reason] ?? 0) + 1;
}

export function recordOutcome(
  metrics: RecommendationMetrics,
  outcome: { latencyMs: number; cached: boolean; degraded: boolean; empty: boolean },
): RecommendationMetrics {
  metrics.recommendationLatencyMs = Math.max(0, Math.round(outcome.latencyMs));
  metrics.cached = outcome.cached;
  metrics.degraded = outcome.degraded;
  metrics.empty = outcome.empty;
  return metrics;
}

export function recordFeedback(
  metrics: RecommendationMetrics,
  kind: "accepted" | "skipped" | "completed",
): void {
  metrics[kind] += 1;
}

/**
 * Project metrics into a safe serializable shape. Keys are validated against a
 * content deny-list; any accidental content field is dropped.
 */
export function toSafeMetrics(metrics: RecommendationMetrics): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metrics)) {
    if (FORBIDDEN_KEY.test(key)) continue;
    if (key === "generatedByType" || key === "filteredByReason") {
      const counts: Record<string, number> = {};
      for (const [innerKey, innerValue] of Object.entries(value as Record<string, number>)) {
        if (FORBIDDEN_KEY.test(innerKey) || !Number.isFinite(innerValue)) continue;
        counts[innerKey] = innerValue;
      }
      result[key] = counts;
      continue;
    }
    result[key] = value;
  }
  return result;
}

/** Test/debug helper: detects content-like values that are not enum/count data. */
export function metricsContainContent(metrics: RecommendationMetrics): boolean {
  const serialized = JSON.stringify(toSafeMetrics(metrics));
  return /\/Users\/|\/home\/|https?:\/\/|TODO|FIXME/i.test(serialized);
}
