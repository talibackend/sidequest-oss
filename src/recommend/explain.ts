import type { QuestCandidate } from "./candidates.js";
import type { RankedCandidate } from "./rank.js";
import { isReadOnlyQuestType } from "./time.js";

export interface ExplainContext {
  remainingMinutes: number | null;
  taskSummary?: string;
}

/**
 * Build concise, structured rationale lines. Every line maps to a fact in the
 * candidate; explanations never use model prose or claim certainty.
 */
export function explainCandidate(ranked: RankedCandidate, context: ExplainContext): string[] {
  const candidate = ranked.candidate;
  const lines: string[] = [];

  if (ranked.factors.relevance >= 0.7) {
    lines.push(
      context.taskSummary
        ? `Related to the agent task: ${truncate(context.taskSummary, 120)}`
        : "Related to the files the agent is working on.",
    );
  }

  if (candidate.template === "hotspot_review") {
    lines.push("High-centrality or high-churn area; a careful review has outsized value.");
  } else if (candidate.template === "caller_impact" || candidate.template === "change_impact") {
    lines.push("Shows what depends on the code being changed, reducing surprise breakage.");
  } else if (candidate.template === "marker_cleanup") {
    lines.push(`Resolves a ${markerOf(candidate) ?? "code"} marker in this file.`);
  } else if (candidate.template === "symbol_docs") {
    lines.push("Documents a public symbol that other code depends on.");
  } else if (candidate.template === "test_gap") {
    lines.push("Heuristic test gap only; sideQuest does not measure coverage.");
  } else if (candidate.template === "orientation") {
    lines.push("Builds orientation in this repository while the agent works.");
  }

  if (isReadOnlyQuestType(candidate.questType)) {
    lines.push("Read-only and safe to inspect while the agent edits.");
  } else if (candidate.conflict === "read_only") {
    lines.push("Touches an agent-owned file: read-only overlap, keep edits out.");
  }

  if (context.remainingMinutes !== null) {
    lines.push(
      `Fits the remaining wait window (~${ranked.estimatedMinutes} min of ~${Math.floor(
        context.remainingMinutes,
      )} min).`,
    );
  } else {
    lines.push(`Small estimate (~${ranked.estimatedMinutes} min); wait window is unknown.`);
  }

  return unique(lines)
    .slice(0, 5)
    .map((line) => truncate(line, 300));
}

export function explanationText(rationale: readonly string[]): string {
  return rationale.join(" ");
}

function markerOf(candidate: QuestCandidate): string | undefined {
  const query = candidate.sourceQuery;
  if (!query) return undefined;
  const match = /TODO|FIXME|@ts-ignore|@ts-expect-error|eslint-disable/.exec(query);
  return match?.[0];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}
