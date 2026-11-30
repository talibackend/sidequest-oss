import { SidequestError } from "../../src/shared/errors.js";
import type { OpenVisioHealth } from "../../src/shared/schema.js";
import type {
  CodebaseIntelligencePort,
  IntelligenceCandidate,
  IntelligenceQuery,
  IntelligenceResult,
} from "../../src/intelligence/port.js";

export interface FakeIntelligenceOptions {
  candidates?: IntelligenceCandidate[];
  /** Simulated latency for every intelligence call. */
  latencyMs?: number;
  /** When true every codebase call fails with a typed error. */
  fail?: boolean;
  probeHealth?: OpenVisioHealth;
}

/**
 * Deterministic intelligence adapter for headless Phase 1 tests. It never
 * touches the network or filesystem.
 */
export class FakeIntelligence implements CodebaseIntelligencePort {
  calls: string[] = [];
  private candidates: IntelligenceCandidate[];
  private readonly latencyMs: number;
  private fail: boolean;
  private readonly probeHealth: OpenVisioHealth;

  constructor(options: FakeIntelligenceOptions = {}) {
    this.candidates = [...(options.candidates ?? [])];
    this.latencyMs = options.latencyMs ?? 0;
    this.fail = options.fail ?? false;
    this.probeHealth = options.probeHealth ?? {
      status: "ok",
      checkedAt: new Date().toISOString(),
      toolCount: 9,
    };
  }

  setCandidates(candidates: IntelligenceCandidate[]): void {
    this.candidates = [...candidates];
  }

  setFail(fail: boolean): void {
    this.fail = fail;
  }

  async probe(): Promise<OpenVisioHealth> {
    return { ...this.probeHealth };
  }

  context(query: IntelligenceQuery): Promise<IntelligenceResult> {
    return this.respond("context", query);
  }

  hotspots(query: IntelligenceQuery): Promise<IntelligenceResult> {
    return this.respond("hotspots", query);
  }

  searchMarkers(query: IntelligenceQuery): Promise<IntelligenceResult> {
    return this.respond("searchMarkers", query);
  }

  dependents(query: IntelligenceQuery): Promise<IntelligenceResult> {
    return this.respond("dependents", query);
  }

  neighborhood(query: IntelligenceQuery): Promise<IntelligenceResult> {
    return this.respond("neighborhood", query);
  }

  orientation(query: IntelligenceQuery): Promise<IntelligenceResult> {
    return this.respond("orientation", query);
  }

  private async respond(method: string, query: IntelligenceQuery): Promise<IntelligenceResult> {
    this.calls.push(method);
    if (this.latencyMs > 0) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, this.latencyMs));
    }
    if (this.fail) {
      throw new SidequestError(
        "INTELLIGENCE_UNAVAILABLE",
        "Fake intelligence is configured to fail.",
        { method, workspace: query.workspace },
      );
    }
    const limit = query.limit ?? this.candidates.length;
    return { candidates: this.candidates.slice(0, limit).map((candidate) => ({ ...candidate })) };
  }
}
