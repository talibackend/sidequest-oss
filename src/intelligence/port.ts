import type { ConflictRisk, EvidenceAnchor, OpenVisioHealth, QuestType } from "../shared/schema.js";

/**
 * Intelligence boundary. sideQuest only ever receives normalized intelligence
 * through this port; it never walks the filesystem as a fallback.
 */
export interface IntelligencePort {
  probe(): Promise<OpenVisioHealth>;
}

export interface IntelligenceQuery {
  workspace: string;
  taskSummary?: string;
  filesInFlight?: string[];
  limit?: number;
}

export type IntelligenceCandidateKind =
  "hotspot" | "marker" | "dependent" | "symbol" | "orientation";

/** A normalized candidate; the recommendation service decides the final quests. */
export interface IntelligenceCandidate {
  id: string;
  kind: IntelligenceCandidateKind;
  title: string;
  summary: string;
  questType: QuestType;
  files: string[];
  evidence: EvidenceAnchor[];
  estimatedMinutes?: number;
  conflict?: ConflictRisk;
  tool: string;
  action?: {
    kind: "open_file" | "open_url" | "copy_instruction";
    target: string;
  };
}

export interface IntelligenceResult {
  candidates: IntelligenceCandidate[];
  /** True when the result came from a cache older than its freshness window. */
  stale?: boolean;
}

/**
 * Normalized codebase-intelligence methods used by Phase 1+. The real OpenVisio
 * adapter implements this in Phase 2; Phase 1 ships a fake for headless tests.
 */
export interface CodebaseIntelligencePort extends IntelligencePort {
  context(query: IntelligenceQuery): Promise<IntelligenceResult>;
  hotspots(query: IntelligenceQuery): Promise<IntelligenceResult>;
  searchMarkers(query: IntelligenceQuery): Promise<IntelligenceResult>;
  dependents(query: IntelligenceQuery): Promise<IntelligenceResult>;
  neighborhood(query: IntelligenceQuery): Promise<IntelligenceResult>;
  orientation(query: IntelligenceQuery): Promise<IntelligenceResult>;
}

export const DISABLED_OPENVISIO: OpenVisioHealth = {
  status: "unavailable",
  error: {
    code: "INTELLIGENCE_UNAVAILABLE",
    message: "OpenVisio is not configured. Add an openvisio entry to ~/.sidequest/config.json.",
  },
};
