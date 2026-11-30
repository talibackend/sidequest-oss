import type {
  CallEdge,
  CodeMatch,
  ContextResult,
  DependencyEdge,
  Hotspot,
  LanguageInfo,
  Neighborhood,
  RepoSkeleton,
  SymbolInfo,
} from "../intelligence/port.js";
import type { ConflictRisk, EvidenceAnchor, QuestType } from "../shared/schema.js";

export type CandidateTemplate =
  | "hotspot_review"
  | "caller_impact"
  | "marker_cleanup"
  | "symbol_docs"
  | "test_gap"
  | "change_impact"
  | "orientation";

export interface QuestCandidate {
  template: CandidateTemplate;
  questType: QuestType;
  title: string;
  summary: string;
  files: string[];
  evidence: EvidenceAnchor[];
  sizeSignal: "small" | "medium";
  estimatedMinutes?: number;
  conflict: ConflictRisk;
  sourceTool: string;
  sourceQuery?: string;
  contextKey?: string;
}

export interface CandidateInput {
  workspace: string;
  context?: ContextResult;
  hotspots?: Hotspot[];
  markers?: CodeMatch[];
  dependents?: DependencyEdge[];
  callers?: CallEdge[];
  symbol?: SymbolInfo | null;
  neighborhood?: Neighborhood;
  skeleton?: RepoSkeleton;
  languages?: LanguageInfo[];
  now?: Date;
  contextKey?: string;
  maxPerTemplate?: number;
}

interface TemplateContext {
  at: string;
  contextKey?: string;
}

/**
 * Turn normalized intelligence into deduplicated quest candidates. This is
 * template generation only; ranking and final copy belong to Phase 3.
 */
export function generateCandidates(input: CandidateInput): QuestCandidate[] {
  const at = (input.now ?? new Date()).toISOString();
  const context: TemplateContext = {
    at,
    ...(input.contextKey ? { contextKey: input.contextKey } : {}),
  };
  const maxPerTemplate = input.maxPerTemplate ?? 3;
  const groups: QuestCandidate[][] = [
    hotspotCandidates(input.hotspots ?? [], context, maxPerTemplate),
    callerCandidates(input.dependents ?? [], input.callers ?? [], context, maxPerTemplate),
    markerCandidates(input.markers ?? [], context, maxPerTemplate),
    symbolCandidates(input.symbol ?? null, context, maxPerTemplate),
    testGapCandidate(input.symbol ?? null, context),
    changeImpactCandidates(input.context, input.dependents ?? [], context, maxPerTemplate),
    orientationCandidates(
      input.skeleton,
      input.languages ?? [],
      input.neighborhood,
      context,
      maxPerTemplate,
    ),
  ];
  return dedupeCandidates(groups.flat()).slice(0, 30);
}

function hotspotCandidates(
  hotspots: readonly Hotspot[],
  context: TemplateContext,
  max: number,
): QuestCandidate[] {
  return hotspots.slice(0, max).map((hotspot) => ({
    template: "hotspot_review",
    questType: "review",
    title: hotspot.symbol ? `Review hotspot: ${hotspot.symbol}` : `Review hotspot: ${hotspot.path}`,
    summary: hotspot.note ?? "Review a high-centrality or high-churn file.",
    files: [hotspot.path],
    evidence: [
      anchor({
        path: hotspot.path,
        line: hotspot.line,
        symbol: hotspot.symbol,
        tool: "get_hotspots",
        query: hotspot.path,
        fetchedAt: context.at,
      }),
    ],
    sizeSignal: (hotspot.score ?? 0) > 0.7 ? "medium" : "small",
    estimatedMinutes: (hotspot.score ?? 0) > 0.7 ? 15 : 8,
    conflict: "unknown",
    sourceTool: "get_hotspots",
    sourceQuery: hotspot.path,
    ...(context.contextKey ? { contextKey: context.contextKey } : {}),
  }));
}

function callerCandidates(
  dependents: readonly DependencyEdge[],
  callers: readonly CallEdge[],
  context: TemplateContext,
  max: number,
): QuestCandidate[] {
  const fromDependents = dependents.slice(0, max).map((edge) => ({
    template: "caller_impact" as const,
    questType: "investigate" as const,
    title: `Inspect impact before changing ${edge.to}`,
    summary: `Check the ${edge.kind} relationship from ${edge.from} to ${edge.to}.`,
    files: [edge.path ?? edge.from],
    evidence: [
      anchor({
        path: edge.path ?? edge.from,
        line: edge.line,
        tool: "get_dependents",
        query: `${edge.from}->${edge.to}`,
        fetchedAt: context.at,
      }),
    ],
    sizeSignal: "small" as const,
    estimatedMinutes: 8,
    conflict: "unknown" as const,
    sourceTool: "get_dependents",
    sourceQuery: edge.to,
    ...(context.contextKey ? { contextKey: context.contextKey } : {}),
  }));
  const fromCallers = callers.slice(0, max).map((edge) => ({
    template: "caller_impact" as const,
    questType: "investigate" as const,
    title: `Trace callers of ${edge.callee}`,
    summary: `Review ${edge.caller} before changing ${edge.callee}.`,
    files: edge.path ? [edge.path] : [],
    evidence: [
      anchor({
        path: edge.path ?? "",
        line: edge.line,
        tool: "trace_calls",
        query: edge.callee,
        fetchedAt: context.at,
      }),
    ].filter((item) => item.path !== ""),
    sizeSignal: "small" as const,
    estimatedMinutes: 8,
    conflict: "unknown" as const,
    sourceTool: "trace_calls",
    sourceQuery: edge.callee,
    ...(context.contextKey ? { contextKey: context.contextKey } : {}),
  }));
  return [...fromDependents, ...fromCallers].slice(0, max);
}

function markerCandidates(
  matches: readonly CodeMatch[],
  context: TemplateContext,
  max: number,
): QuestCandidate[] {
  return matches.slice(0, max).map((match) => ({
    template: "marker_cleanup",
    questType: "triage",
    title: `Resolve ${match.marker} in ${match.path}`,
    summary: match.snippet ?? `Clean up a ${match.marker} marker.`,
    files: [match.path],
    evidence: [
      anchor({
        path: match.path,
        line: match.line,
        tool: "search_code",
        query: match.marker,
        fetchedAt: context.at,
      }),
    ],
    sizeSignal: "small",
    estimatedMinutes: 5,
    conflict: "unknown",
    sourceTool: "search_code",
    sourceQuery: match.marker,
    ...(context.contextKey ? { contextKey: context.contextKey } : {}),
  }));
}

function symbolCandidates(
  symbol: SymbolInfo | null,
  context: TemplateContext,
  max: number,
): QuestCandidate[] {
  if (!symbol || max < 1) return [];
  return [
    {
      template: "symbol_docs",
      questType: "docs",
      title: `Document ${symbol.name}`,
      summary: `Review and document the exported ${symbol.kind ?? "symbol"} ${symbol.name}.`,
      files: [symbol.path],
      evidence: [
        anchor({
          path: symbol.path,
          line: symbol.line,
          symbol: symbol.name,
          tool: "find_symbol",
          query: symbol.name,
          fetchedAt: context.at,
        }),
      ],
      sizeSignal: "small",
      estimatedMinutes: 10,
      conflict: "unknown",
      sourceTool: "find_symbol",
      sourceQuery: symbol.name,
      ...(context.contextKey ? { contextKey: context.contextKey } : {}),
    },
  ];
}

function testGapCandidate(symbol: SymbolInfo | null, context: TemplateContext): QuestCandidate[] {
  if (!symbol) return [];
  return [
    {
      template: "test_gap",
      questType: "test",
      title: `Add a test around ${symbol.name} (heuristic)`,
      summary: "Heuristic gap only; sideQuest does not measure coverage.",
      files: [symbol.path],
      evidence: [
        anchor({
          path: symbol.path,
          line: symbol.line,
          symbol: symbol.name,
          tool: "find_symbol",
          query: symbol.name,
          fetchedAt: context.at,
          note: "heuristic, not measured coverage",
        }),
      ],
      sizeSignal: "medium",
      estimatedMinutes: 15,
      conflict: "unknown",
      sourceTool: "find_symbol",
      sourceQuery: symbol.name,
      ...(context.contextKey ? { contextKey: context.contextKey } : {}),
    },
  ];
}

function changeImpactCandidates(
  result: ContextResult | undefined,
  dependents: readonly DependencyEdge[],
  context: TemplateContext,
  max: number,
): QuestCandidate[] {
  if (!result || dependents.length === 0) return [];
  const candidate: QuestCandidate = {
    template: "change_impact",
    questType: "review",
    title: `Review change impact: ${result.task.slice(0, 80)}`,
    summary: `${dependents.length} dependent relationship(s) touch this change.`,
    files: result.files.slice(0, 10),
    evidence: dependents.slice(0, 5).map((edge) =>
      anchor({
        path: edge.path ?? edge.from,
        line: edge.line,
        tool: "get_dependents",
        query: edge.to,
        fetchedAt: context.at,
      }),
    ),
    sizeSignal: "medium",
    estimatedMinutes: 15,
    conflict: "unknown",
    sourceTool: "resolve_context",
    sourceQuery: result.task,
    ...(context.contextKey ? { contextKey: context.contextKey } : {}),
  };
  return max > 0 ? [candidate] : [];
}

function orientationCandidates(
  skeleton: RepoSkeleton | undefined,
  languages: readonly LanguageInfo[],
  neighborhood: Neighborhood | undefined,
  context: TemplateContext,
  max: number,
): QuestCandidate[] {
  if (max < 1) return [];
  const language = languages[0];
  const files = skeleton?.files.slice(0, 10) ?? neighborhood?.files.slice(0, 10) ?? [];
  const evidence: EvidenceAnchor[] = [];
  if (skeleton) {
    evidence.push(
      anchor({
        path: files[0] ?? "README.md",
        tool: "get_repo_skeleton",
        query: "orientation",
        fetchedAt: context.at,
      }),
    );
  }
  if (language) {
    evidence.push(
      anchor({
        path: files[0] ?? "README.md",
        tool: "get_languages",
        query: language.name,
        fetchedAt: context.at,
      }),
    );
  }
  if (evidence.length === 0) return [];
  return [
    {
      template: "orientation",
      questType: "orientation",
      title: language ? `Orient in ${language.name} codebase` : "Orient in the repository",
      summary: `${skeleton?.modules.length ?? 0} module(s), ${files.length} key file(s) to review.`,
      files,
      evidence: dedupeEvidence(evidence),
      sizeSignal: "small",
      estimatedMinutes: 5,
      conflict: "unknown",
      sourceTool: skeleton ? "get_repo_skeleton" : "get_languages",
      sourceQuery: "orientation",
      ...(context.contextKey ? { contextKey: context.contextKey } : {}),
    },
  ];
}

function anchor(input: EvidenceAnchor): EvidenceAnchor {
  return { ...input };
}

function dedupeEvidence(evidence: readonly EvidenceAnchor[]): EvidenceAnchor[] {
  const seen = new Set<string>();
  return evidence.filter((item) => {
    const key = `${item.path}\u0000${item.line ?? ""}\u0000${item.symbol ?? ""}\u0000${item.tool}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeCandidates(candidates: readonly QuestCandidate[]): QuestCandidate[] {
  const seen = new Set<string>();
  const result: QuestCandidate[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.questType}\u0000${candidate.title}\u0000${candidate.files.join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...candidate, evidence: dedupeEvidence(candidate.evidence) });
  }
  return result;
}
