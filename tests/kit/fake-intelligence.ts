import { SidequestError } from "../../src/shared/errors.js";
import type { EvidenceAnchor, OpenVisioHealth } from "../../src/shared/schema.js";
import type {
  CallEdge,
  CodeMatch,
  CodebaseIntelligencePort,
  ContextInput,
  ContextResult,
  DependencyEdge,
  Hotspot,
  LanguageInfo,
  Neighborhood,
  NeighborhoodInput,
  RepoSkeleton,
  SearchMarkerInput,
  SymbolInfo,
  SymbolInput,
  SymbolOrPathInput,
  WorkspaceInput,
} from "../../src/intelligence/port.js";

export interface FakeIntelligenceOptions {
  context?: ContextResult;
  hotspots?: Hotspot[];
  markers?: CodeMatch[];
  dependents?: DependencyEdge[];
  callers?: CallEdge[];
  symbol?: SymbolInfo | null;
  neighborhood?: Neighborhood;
  skeleton?: RepoSkeleton;
  languages?: LanguageInfo[];
  /** Simulated latency for every intelligence call. */
  latencyMs?: number;
  /** When true every codebase call fails with a typed error. */
  fail?: boolean;
  /** Fail only these method names. */
  failTools?: string[];
  probeHealth?: OpenVisioHealth;
}

/**
 * Deterministic intelligence adapter for headless tests. It never touches the
 * network or filesystem.
 */
export class FakeIntelligence implements CodebaseIntelligencePort {
  calls: string[] = [];
  private readonly options: FakeIntelligenceOptions;
  private fail: boolean;
  private readonly probeHealth: OpenVisioHealth;

  constructor(options: FakeIntelligenceOptions = {}) {
    this.options = options;
    this.fail = options.fail ?? false;
    this.probeHealth = options.probeHealth ?? {
      status: "ok",
      checkedAt: new Date().toISOString(),
      toolCount: 9,
    };
  }

  setFail(fail: boolean): void {
    this.fail = fail;
  }

  async probe(): Promise<OpenVisioHealth> {
    return { ...this.probeHealth };
  }

  context(input: ContextInput): Promise<ContextResult> {
    return this.respond("context", this.options.context ?? contextFrom(input));
  }

  hotspots(_input: WorkspaceInput): Promise<Hotspot[]> {
    return this.respond("hotspots", this.options.hotspots ?? []);
  }

  searchMarkers(_input: SearchMarkerInput): Promise<CodeMatch[]> {
    return this.respond("searchMarkers", this.options.markers ?? []);
  }

  dependents(_input: SymbolOrPathInput): Promise<DependencyEdge[]> {
    return this.respond("dependents", this.options.dependents ?? []);
  }

  callers(_input: SymbolInput): Promise<CallEdge[]> {
    return this.respond("callers", this.options.callers ?? []);
  }

  symbol(_input: SymbolInput): Promise<SymbolInfo | null> {
    return this.respond("symbol", this.options.symbol ?? null);
  }

  neighborhood(_input: NeighborhoodInput): Promise<Neighborhood> {
    return this.respond(
      "neighborhood",
      this.options.neighborhood ?? { files: [], symbols: [], edges: [] },
    );
  }

  skeleton(_input: WorkspaceInput): Promise<RepoSkeleton> {
    return this.respond(
      "skeleton",
      this.options.skeleton ?? { files: [], modules: [], symbols: [] },
    );
  }

  languages(_input: WorkspaceInput): Promise<LanguageInfo[]> {
    return this.respond("languages", this.options.languages ?? []);
  }

  private async respond<T>(name: string, value: T): Promise<T> {
    this.calls.push(name);
    if (this.options.latencyMs && this.options.latencyMs > 0) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, this.options.latencyMs));
    }
    if (this.fail || this.options.failTools?.includes(name)) {
      throw new SidequestError(
        "INTELLIGENCE_UNAVAILABLE",
        "Fake intelligence is configured to fail.",
        { method: name },
      );
    }
    return structuredClone(value);
  }
}

function contextFrom(input: ContextInput): ContextResult {
  const evidence: EvidenceAnchor[] = (input.filesInFlight ?? []).map((path) => ({
    path,
    tool: "resolve_context",
    ...(input.taskSummary ? { query: input.taskSummary } : {}),
  }));
  return {
    task: input.taskSummary ?? "",
    files: [...(input.filesInFlight ?? [])],
    symbols: [],
    hotspots: [],
    evidence,
  };
}
