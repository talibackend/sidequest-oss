import type { EvidenceAnchor, OpenVisioHealth, QuestType } from "../shared/schema.js";

/**
 * Intelligence boundary. sideQuest only ever receives normalized intelligence
 * through this port; it never walks the filesystem as a fallback.
 */
export interface IntelligencePort {
  probe(): Promise<OpenVisioHealth>;
}

export interface WorkspaceInput {
  workspace: string;
  limit?: number;
}

export interface ContextInput extends WorkspaceInput {
  taskSummary?: string;
  filesInFlight?: string[];
  expectedMinutes?: number;
  recentQuestTitles?: string[];
  preferredQuestTypes?: QuestType[];
}

export interface SearchMarkerInput extends WorkspaceInput {
  markers?: string[];
  paths?: string[];
}

export interface SymbolInput extends WorkspaceInput {
  symbol: string;
  limit?: number;
}

export interface SymbolOrPathInput extends WorkspaceInput {
  symbol?: string;
  path?: string;
  direction?: "callers" | "callees" | "dependents" | "dependencies";
  limit?: number;
}

export interface NeighborhoodInput extends WorkspaceInput {
  target: string;
  depth?: number;
}

/** All normalized results carry workspace-relative paths and no raw MCP payloads. */
export interface Hotspot {
  path: string;
  line?: number;
  symbol?: string;
  score?: number;
  churn?: number;
  centrality?: number;
  note?: string;
}

export interface CodeMatch {
  path: string;
  line?: number;
  marker: string;
  snippet?: string;
}

export interface DependencyEdge {
  from: string;
  to: string;
  kind: "import" | "call" | "reference" | "unknown";
  path?: string;
  line?: number;
}

export interface CallEdge {
  caller: string;
  callee: string;
  path?: string;
  line?: number;
}

export interface SymbolInfo {
  name: string;
  kind?: string;
  path: string;
  line?: number;
}

export interface Neighborhood {
  files: string[];
  symbols: string[];
  edges: DependencyEdge[];
}

export interface RepoSkeleton {
  files: string[];
  modules: string[];
  symbols: { name: string; path: string; line?: number }[];
}

export interface LanguageInfo {
  name: string;
  files: number;
  loc?: number;
}

export interface ContextResult {
  task: string;
  files: string[];
  symbols: string[];
  hotspots: Hotspot[];
  evidence: EvidenceAnchor[];
}

/**
 * Workspace-scoped, transport-independent intelligence. The real OpenVisio
 * adapter and the Phase 1 fake both implement this interface.
 */
export interface CodebaseIntelligencePort extends IntelligencePort {
  context(input: ContextInput): Promise<ContextResult>;
  hotspots(input: WorkspaceInput): Promise<Hotspot[]>;
  searchMarkers(input: SearchMarkerInput): Promise<CodeMatch[]>;
  dependents(input: SymbolOrPathInput): Promise<DependencyEdge[]>;
  callers(input: SymbolInput): Promise<CallEdge[]>;
  symbol(input: SymbolInput): Promise<SymbolInfo | null>;
  neighborhood(input: NeighborhoodInput): Promise<Neighborhood>;
  skeleton(input: WorkspaceInput): Promise<RepoSkeleton>;
  languages(input: WorkspaceInput): Promise<LanguageInfo[]>;
  /** Optional cache hook; adapters that cache should implement it. */
  invalidateWorkspace?(workspace: string): void;
}

export const REQUIRED_OPENVISIO_TOOLS = [
  "resolve_context",
  "get_hotspots",
  "search_code",
  "get_dependents",
  "trace_calls",
  "find_symbol",
  "get_neighborhood",
  "get_repo_skeleton",
  "get_languages",
] as const;

export const DISABLED_OPENVISIO: OpenVisioHealth = {
  status: "unavailable",
  error: {
    code: "INTELLIGENCE_UNAVAILABLE",
    message: "OpenVisio is not configured. Add an openvisio entry to ~/.sidequest/config.json.",
  },
};
