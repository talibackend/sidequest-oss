import { SidequestError } from "../shared/errors.js";
import type { Preferences, Quest, Session } from "../shared/schema.js";
import { deriveWaitWindow } from "../domain/session.js";
import { buildContext, toContextInput } from "../intelligence/context.js";
import type {
  CallEdge,
  CodeMatch,
  CodebaseIntelligencePort,
  ContextResult,
  DependencyEdge,
  Hotspot,
  LanguageInfo,
  Neighborhood,
  RepoSkeleton,
  SymbolInfo,
} from "../intelligence/port.js";
import { generateCandidates, type QuestCandidate } from "./candidates.js";
import { filterCandidates, type ConflictFilterOptions } from "./filters.js";
import { buildQuests } from "./engine.js";
import { recordOutcome, type RecommendationMetrics } from "./metrics.js";

export interface RecommendationInput {
  session: Session;
  preferences: Preferences;
  recentQuests?: readonly Quest[];
  now?: Date;
  limit?: number;
}

export interface RecommendationOutcome {
  workspace: string;
  quests: Quest[];
  candidates: QuestCandidate[];
  stale: boolean;
  partial: boolean;
  failures: string[];
  tools: string[];
  timings: Record<string, number>;
  contextKey: string;
  filteredCount: number;
  metrics: RecommendationMetrics;
}

export interface RecommendationServiceOptions {
  maxCandidates?: number;
  limit?: number;
  now?: () => Date;
  filterOptions?: Partial<Pick<ConflictFilterOptions, "extraSensitivePaths">>;
}

interface ToolOutcome {
  name: string;
  ok: boolean;
  value?: unknown;
}

/**
 * Orchestrates context building, parallel intelligence calls, candidate
 * generation, and conflict filtering. A failed tool never discards successful
 * evidence; a total failure returns a typed unavailable error.
 */
export class RecommendationService {
  private lastOutcome: RecommendationOutcome | null = null;

  constructor(
    private readonly port: CodebaseIntelligencePort,
    private readonly options: RecommendationServiceOptions = {},
  ) {}

  invalidate(workspace: string): void {
    this.port.invalidateWorkspace?.(workspace);
    this.lastOutcome = null;
  }

  async recommend(input: RecommendationInput): Promise<RecommendationOutcome> {
    const startedAt = Date.now();
    const now = input.now ?? this.options.now?.() ?? new Date();
    const context = buildContext(input.session, input.preferences, input.recentQuests ?? []);
    const results: ToolOutcome[] = [];
    const timings: Record<string, number> = {};

    let contextResult: ContextResult | undefined;
    const contextStarted = Date.now();
    try {
      contextResult = await this.port.context(toContextInput(context));
      results.push({ name: "resolve_context", ok: true, value: contextResult });
    } catch {
      results.push({ name: "resolve_context", ok: false });
    } finally {
      timings.resolve_context = Date.now() - contextStarted;
    }

    const symbolName = contextResult?.symbols[0] ?? contextResult?.hotspots[0]?.symbol;
    const primaryTarget = input.session.filesInFlight[0] ?? contextResult?.files[0];
    const tasks: { name: string; run: () => Promise<unknown> }[] = [
      {
        name: "get_hotspots",
        run: () =>
          this.port.hotspots({
            workspace: context.workspace,
            limit: this.options.limit ?? 5,
          }),
      },
      {
        name: "search_code",
        run: () =>
          this.port.searchMarkers({
            workspace: context.workspace,
            limit: this.options.limit ?? 5,
          }),
      },
      {
        name: "get_repo_skeleton",
        run: () => this.port.skeleton({ workspace: context.workspace, limit: 1 }),
      },
      {
        name: "get_languages",
        run: () => this.port.languages({ workspace: context.workspace }),
      },
    ];
    if (primaryTarget || symbolName) {
      tasks.push({
        name: "get_dependents",
        run: () =>
          this.port.dependents({
            workspace: context.workspace,
            ...(symbolName ? { symbol: symbolName } : { path: primaryTarget }),
            limit: this.options.limit ?? 5,
          }),
      });
    }
    if (symbolName) {
      tasks.push(
        {
          name: "trace_calls",
          run: () =>
            this.port.callers({
              workspace: context.workspace,
              symbol: symbolName,
              limit: this.options.limit ?? 5,
            }),
        },
        {
          name: "find_symbol",
          run: () => this.port.symbol({ workspace: context.workspace, symbol: symbolName }),
        },
        {
          name: "get_neighborhood",
          run: () =>
            this.port.neighborhood({
              workspace: context.workspace,
              target: symbolName,
              depth: 1,
            }),
        },
      );
    }

    const settled = await Promise.allSettled(
      tasks.map(async (task) => {
        const started = Date.now();
        try {
          return await task.run();
        } finally {
          timings[task.name] = Date.now() - started;
        }
      }),
    );
    settled.forEach((result, index) => {
      const task = tasks[index];
      if (!task) return;
      if (result.status === "fulfilled") {
        results.push({ name: task.name, ok: true, value: result.value });
      } else {
        results.push({ name: task.name, ok: false });
      }
    });

    const value = <T>(name: string): T | undefined => {
      const outcome = results.find((item) => item.name === name && item.ok);
      return outcome?.value as T | undefined;
    };

    const candidates = generateCandidates({
      workspace: context.workspace,
      ...(contextResult ? { context: contextResult } : {}),
      hotspots: value<Hotspot[]>("get_hotspots") ?? [],
      markers: value<CodeMatch[]>("search_code") ?? [],
      dependents: value<DependencyEdge[]>("get_dependents") ?? [],
      callers: value<CallEdge[]>("trace_calls") ?? [],
      symbol: value<SymbolInfo | null>("find_symbol") ?? null,
      neighborhood: value<Neighborhood>("get_neighborhood"),
      skeleton: value<RepoSkeleton>("get_repo_skeleton"),
      languages: value<LanguageInfo[]>("get_languages") ?? [],
      now,
      contextKey: context.contextKey,
    });

    const filtered = filterCandidates(candidates, {
      workspace: context.workspace,
      filesInFlight: input.session.filesInFlight,
      maxCandidates: this.options.maxCandidates ?? 20,
      ...(this.options.filterOptions?.extraSensitivePaths
        ? { extraSensitivePaths: this.options.filterOptions.extraSensitivePaths }
        : {}),
    });
    const successes = results.filter((item) => item.ok).map((item) => item.name);
    const failures = results.filter((item) => !item.ok).map((item) => item.name);
    const built = buildQuests(filtered.candidates, input.session, input.preferences, {
      now,
      limit: input.limit ?? this.options.limit ?? 3,
      remainingMinutes: deriveWaitWindow(input.session, now).remainingMinutes,
      recentQuests: input.recentQuests ?? [],
      ...(contextResult ? { contextFiles: contextResult.files } : {}),
      latencyMs: Date.now() - startedAt,
      cached: false,
      degraded: failures.length > 0,
    });
    const quests = built.quests;
    const outcome: RecommendationOutcome = {
      workspace: context.workspace,
      quests,
      candidates: filtered.candidates,
      stale: false,
      partial: failures.length > 0 && successes.length > 0,
      failures,
      tools: successes,
      timings,
      contextKey: context.contextKey,
      filteredCount: filtered.filtered.length + built.filtered.length,
      metrics: recordOutcome(built.metrics, {
        latencyMs: Date.now() - startedAt,
        cached: false,
        degraded: failures.length > 0,
        empty: quests.length === 0,
      }),
    };

    if (successes.length === 0) {
      if (this.lastOutcome && this.lastOutcome.workspace === context.workspace) {
        return { ...this.lastOutcome, stale: true, failures };
      }
      throw new SidequestError(
        "INTELLIGENCE_UNAVAILABLE",
        "OpenVisio returned no usable intelligence. Check the connection and run sidequest-mcp doctor.",
        { tools: results.map((item) => item.name).join(",") },
      );
    }

    if (quests.length > 0) this.lastOutcome = outcome;
    return outcome;
  }

  /** Used by tests and diagnostics without exposing candidate copy to views. */
  lastSuccessfulContextKey(): string | null {
    return this.lastOutcome?.contextKey ?? null;
  }
}
