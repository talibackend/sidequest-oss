import { SidequestError } from "../shared/errors.js";
import { TtlCache, cacheKey } from "./cache.js";
import { normalizeWorkspacePath } from "./paths.js";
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
} from "./port.js";
import type { EvidenceAnchor, OpenVisioHealth } from "../shared/schema.js";

/** Transport-independent slice of the MCP client used by the adapter. */
export interface IntelligenceToolClient {
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  probe(): Promise<OpenVisioHealth>;
}

export interface OpenVisioAdapterOptions {
  cache?: TtlCache<unknown>;
  ttlMs?: number;
  now?: () => Date;
}

type Rec = Record<string, unknown>;

const DEFAULT_MARKERS = ["TODO", "FIXME", "@ts-ignore", "@ts-expect-error", "eslint-disable"];

/**
 * Normalizes OpenVisio tool results into sideQuest-owned types. It never reads
 * repository files and never exposes raw MCP payloads to domain code.
 */
export class OpenVisioAdapter implements CodebaseIntelligencePort {
  private readonly cache: TtlCache<unknown>;
  private readonly now: () => Date;

  constructor(
    private readonly client: IntelligenceToolClient,
    options: OpenVisioAdapterOptions = {},
  ) {
    this.cache = options.cache ?? new TtlCache<unknown>({ ttlMs: options.ttlMs });
    this.now = options.now ?? (() => new Date());
  }

  probe(): Promise<OpenVisioHealth> {
    return this.client.probe();
  }

  async context(input: ContextInput): Promise<ContextResult> {
    const payload = await this.call(
      "resolve_context",
      input.workspace,
      {
        workspace: input.workspace,
        task: input.taskSummary ?? "",
        files: input.filesInFlight ?? [],
        expected_minutes: input.expectedMinutes,
        recent_quests: input.recentQuestTitles ?? [],
        preferred_quest_types: input.preferredQuestTypes ?? [],
        limit: input.limit,
      },
      input,
    );
    const record = asRec(payload) ?? {};
    const nested = asRec(record.context) ?? record;
    const fetchedAt = this.now().toISOString();
    const hotspots = (firstArray(nested, ["hotspots"]) ?? []).flatMap((item) =>
      this.toHotspot(item, input.workspace),
    );
    const files = pathList(nested, input.workspace, ["files", "relevant_files", "paths"]);
    const symbols = stringList(nested, ["symbols", "relevant_symbols"]);
    const evidence = files.map((path) =>
      evidenceAnchor(path, "resolve_context", input.taskSummary, fetchedAt),
    );
    return {
      task: stringField(nested, ["task", "taskSummary", "summary"]) ?? input.taskSummary ?? "",
      files,
      symbols,
      hotspots,
      evidence,
    };
  }

  async hotspots(input: WorkspaceInput): Promise<Hotspot[]> {
    const payload = await this.call(
      "get_hotspots",
      input.workspace,
      { workspace: input.workspace, limit: input.limit },
      input,
    );
    return (records(payload, ["hotspots", "results", "items"]) ?? []).flatMap((item) =>
      this.toHotspot(item, input.workspace),
    );
  }

  async searchMarkers(input: SearchMarkerInput): Promise<CodeMatch[]> {
    const markers = input.markers && input.markers.length > 0 ? input.markers : DEFAULT_MARKERS;
    const payload = await this.call(
      "search_code",
      input.workspace,
      {
        workspace: input.workspace,
        query: markers.join("|"),
        pattern: markers.join("|"),
        paths: input.paths,
        limit: input.limit,
      },
      input,
    );
    return (records(payload, ["matches", "results", "items", "code"]) ?? []).flatMap((item) => {
      const path = this.path(item, input.workspace);
      if (!path) return [];
      const marker = stringField(item, ["marker", "match", "kind"]) ?? "TODO";
      return [
        {
          path,
          line: numberField(item, ["line", "line_number", "startLine"]),
          marker,
          snippet: stringField(item, ["snippet", "text", "preview"]),
        },
      ];
    });
  }

  async dependents(input: SymbolOrPathInput): Promise<DependencyEdge[]> {
    const payload = await this.call(
      "get_dependents",
      input.workspace,
      {
        workspace: input.workspace,
        symbol: input.symbol,
        path: input.path,
        direction: input.direction ?? "dependents",
        limit: input.limit,
      },
      input,
    );
    return (records(payload, ["dependents", "edges", "results", "items"]) ?? []).flatMap((item) =>
      this.toDependencyEdge(item, input.workspace),
    );
  }

  async callers(input: SymbolInput): Promise<CallEdge[]> {
    const payload = await this.call(
      "trace_calls",
      input.workspace,
      {
        workspace: input.workspace,
        symbol_name: input.symbol,
        direction: "callers",
        depth: 2,
        limit: input.limit,
      },
      input,
    );
    return (records(payload, ["callers", "edges", "calls", "results"]) ?? []).flatMap((item) => {
      const caller = stringField(item, ["caller", "from", "source"]);
      const callee = stringField(item, ["callee", "to", "target"]) ?? input.symbol;
      if (!caller) return [];
      return [
        {
          caller,
          callee,
          path: this.path(item, input.workspace) ?? undefined,
          line: numberField(item, ["line", "line_number"]),
        },
      ];
    });
  }

  async symbol(input: SymbolInput): Promise<SymbolInfo | null> {
    const payload = await this.call(
      "find_symbol",
      input.workspace,
      { workspace: input.workspace, name: input.symbol, symbol: input.symbol, limit: 1 },
      input,
    );
    const items = records(payload, ["symbols", "results", "items", "matches"]) ?? [];
    const record = asRec(payload);
    const first = items[0] ?? asRec(record?.symbol) ?? record;
    if (!first) return null;
    return this.toSymbol(first, input.workspace);
  }

  async neighborhood(input: NeighborhoodInput): Promise<Neighborhood> {
    const payload = await this.call(
      "get_neighborhood",
      input.workspace,
      { workspace: input.workspace, target: input.target, depth: input.depth ?? 1 },
      input,
    );
    const record = asRec(payload) ?? {};
    const nested = asRec(record.neighborhood) ?? record;
    return {
      files: pathList(nested, input.workspace, ["files", "paths"]),
      symbols: stringList(nested, ["symbols", "nodes"]),
      edges: (records(nested, ["edges", "dependencies"]) ?? []).flatMap((item) =>
        this.toDependencyEdge(item, input.workspace),
      ),
    };
  }

  async skeleton(input: WorkspaceInput): Promise<RepoSkeleton> {
    const payload = await this.call(
      "get_repo_skeleton",
      input.workspace,
      { workspace: input.workspace, limit: input.limit },
      input,
    );
    const record = asRec(payload) ?? {};
    const nested = asRec(record.skeleton) ?? record;
    const symbols = (records(nested, ["symbols", "items"]) ?? []).flatMap((item) => {
      const symbol = this.toSymbol(item, input.workspace);
      return symbol ? [{ name: symbol.name, path: symbol.path, line: symbol.line }] : [];
    });
    return {
      files: pathList(nested, input.workspace, ["files", "paths"]),
      modules: stringList(nested, ["modules", "directories"]),
      symbols,
    };
  }

  async languages(input: WorkspaceInput): Promise<LanguageInfo[]> {
    const payload = await this.call(
      "get_languages",
      input.workspace,
      { workspace: input.workspace },
      input,
    );
    return (records(payload, ["languages", "results", "items"]) ?? []).flatMap((item) => {
      const name = stringField(item, ["name", "language"]);
      if (!name) return [];
      return [
        {
          name,
          files: numberField(item, ["files", "fileCount", "count"]) ?? 0,
          loc: numberField(item, ["loc", "lines", "linesOfCode"]),
        },
      ];
    });
  }

  invalidateWorkspace(workspace: string): void {
    this.cache.invalidateWorkspace(workspace);
  }

  clearCache(): void {
    this.cache.clear();
  }

  private async call(
    tool: string,
    workspace: string,
    args: Record<string, unknown>,
    cacheParams: unknown,
  ): Promise<unknown> {
    const compact = stripUndefined(args);
    const key = cacheKey(workspace, tool, { ...compact, cacheParams });
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const result = await this.client.callTool(tool, compact);
    const payload = parseToolResult(result);
    this.cache.set(key, payload);
    return payload;
  }

  private path(record: Rec, workspace: string): string | null {
    const raw = stringField(record, ["path", "file", "filepath"]);
    return normalizeWorkspacePath(workspace, raw);
  }

  private toHotspot(value: unknown, workspace: string): Hotspot[] {
    const item = asRec(value);
    if (!item) return [];
    const path = this.path(item, workspace);
    if (!path) return [];
    return [
      {
        path,
        line: numberField(item, ["line", "line_number"]),
        symbol: stringField(item, ["symbol", "name"]),
        score: numberField(item, ["score", "rank", "hotness"]),
        churn: numberField(item, ["churn", "commits"]),
        centrality: numberField(item, ["centrality", "degree"]),
        note: stringField(item, ["note", "reason", "description"]),
      },
    ];
  }

  private toDependencyEdge(item: Rec, workspace: string): DependencyEdge[] {
    const from = stringField(item, ["from", "source", "dependent", "caller"]);
    const to = stringField(item, ["to", "target", "dependency", "callee"]);
    if (!from || !to) return [];
    const rawPath = stringField(item, ["path", "file", "filepath"]);
    const path = rawPath ? normalizeWorkspacePath(workspace, rawPath) : null;
    if (rawPath && !path) return [];
    return [
      {
        from,
        to,
        kind: dependencyKind(stringField(item, ["kind", "type", "relation"])),
        ...(path ? { path } : {}),
        line: numberField(item, ["line", "line_number"]),
      },
    ];
  }

  private toSymbol(item: Rec, workspace: string): SymbolInfo | null {
    const name = stringField(item, ["name", "symbol"]);
    const path = this.path(item, workspace);
    if (!name || !path) return null;
    return {
      name,
      kind: stringField(item, ["kind", "type"]),
      path,
      line: numberField(item, ["line", "line_number"]),
    };
  }
}

function parseToolResult(result: unknown): unknown {
  if (typeof result !== "object" || result === null) return result;
  const record = result as { structuredContent?: unknown; content?: unknown };
  if (record.structuredContent !== undefined) return record.structuredContent;
  if (!Array.isArray(record.content)) return result;
  for (const item of record.content) {
    const content = asRec(item);
    if (content?.type !== "text" || typeof content.text !== "string") continue;
    try {
      return JSON.parse(content.text);
    } catch {
      throw new SidequestError(
        "INTELLIGENCE_UNAVAILABLE",
        "OpenVisio returned a malformed tool result.",
      );
    }
  }
  return result;
}

function asRec(value: unknown): Rec | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function firstArray(record: Rec, keys: readonly string[]): unknown[] | null {
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return null;
}

function records(payload: unknown, keys: readonly string[]): Rec[] | null {
  const direct = Array.isArray(payload) ? payload : null;
  if (direct) return direct.map(asRec).filter((item): item is Rec => item !== null);
  const record = asRec(payload);
  if (!record) return null;
  const nested = asRec(record.data);
  const array = firstArray(record, keys) ?? (nested ? firstArray(nested, keys) : null);
  if (!array) return null;
  return array.map(asRec).filter((item): item is Rec => item !== null);
}

function stringField(record: Rec, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function numberField(record: Rec, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      return Number(value);
    }
  }
  return undefined;
}

function stringList(record: Rec, keys: readonly string[]): string[] {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value
        .map((item) => (typeof item === "string" ? item : asRec(item)?.name))
        .filter((item): item is string => typeof item === "string");
    }
  }
  return [];
}

function pathList(record: Rec, workspace: string, keys: readonly string[]): string[] {
  return stringList(record, keys)
    .map((value) => normalizeWorkspacePath(workspace, value))
    .filter((value): value is string => value !== null);
}

function evidenceAnchor(
  path: string,
  tool: string,
  query: string | undefined,
  fetchedAt: string,
): EvidenceAnchor {
  return { path, tool, fetchedAt, ...(query ? { query } : {}) };
}

function dependencyKind(value: string | undefined): DependencyEdge["kind"] {
  if (value === "import" || value === "call" || value === "reference") return value;
  return "unknown";
}

function stripUndefined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}
