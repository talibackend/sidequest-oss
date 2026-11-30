import { SidequestError } from "../shared/errors.js";
import { TtlCache, cacheKey } from "./cache.js";
import {
  parseCallTrace,
  parseContext,
  parseDependents,
  parseFindSymbol,
  parseHotspots,
  parseLanguages,
  parseNeighborhood,
  parseSearchMatches,
  parseSkeleton,
} from "./openvisio-markdown.js";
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
        task_description: input.taskSummary ?? "",
        budget_tokens: budgetFor(input.limit),
      },
      input,
    );
    const parsed = typeof payload === "string" ? parseContext(payload) : null;
    if (typeof payload === "string") {
      if (!parsed) throw malformed("resolve_context");
      const files = normalizePaths(input.workspace, parsed.files);
      return {
        task: parsed.task ?? input.taskSummary ?? "",
        files,
        symbols: parsed.symbols,
        hotspots: [],
        evidence: files.map((path) =>
          evidenceAnchor(path, "resolve_context", input.taskSummary, this.now().toISOString()),
        ),
      };
    }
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
      { budget_tokens: budgetFor(input.limit) },
      input,
    );
    const jsonItems = records(payload, ["hotspots", "results", "items"]);
    if (jsonItems) return jsonItems.flatMap((item) => this.toHotspot(item, input.workspace));
    const parsed = typeof payload === "string" ? parseHotspots(payload) : null;
    if (!parsed) throw malformed("get_hotspots");
    return parsed.flatMap((item) => {
      const path = normalizeWorkspacePath(input.workspace, item.path);
      if (!path) return [];
      return [
        {
          path,
          line: item.line,
          centrality: item.centrality,
          churn: item.churn,
        },
      ];
    });
  }

  async searchMarkers(input: SearchMarkerInput): Promise<CodeMatch[]> {
    const markers = input.markers && input.markers.length > 0 ? input.markers : DEFAULT_MARKERS;
    const payload = await this.call(
      "search_code",
      input.workspace,
      {
        query: markers.map(escapeRegExp).join("|"),
        regex: true,
        budget_tokens: budgetFor(input.limit),
        ...(input.paths?.[0] ? { path_filter: input.paths[0] } : {}),
      },
      input,
    );
    const jsonItems = records(payload, ["matches", "results", "items", "code"]);
    if (jsonItems) {
      return jsonItems.flatMap((item) => {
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
    const parsed = typeof payload === "string" ? parseSearchMatches(payload, markers) : null;
    if (!parsed) throw malformed("search_code");
    return parsed.flatMap((item) => {
      const path = normalizeWorkspacePath(input.workspace, item.path);
      if (!path) return [];
      return [{ path, line: item.line, marker: item.marker, snippet: item.snippet }];
    });
  }

  async dependents(input: SymbolOrPathInput): Promise<DependencyEdge[]> {
    const target = input.symbol ?? input.path;
    if (!target) return [];
    const payload = await this.call(
      "get_dependents",
      input.workspace,
      {
        target,
        direction: input.direction ?? "dependents",
        budget_tokens: budgetFor(input.limit),
      },
      input,
    );
    const jsonItems = records(payload, ["dependents", "edges", "results", "items"]);
    if (jsonItems) return jsonItems.flatMap((item) => this.toDependencyEdge(item, input.workspace));
    const parsed = typeof payload === "string" ? parseDependents(payload, target) : null;
    if (!parsed) throw malformed("get_dependents");
    return parsed.flatMap((item) => {
      const from = normalizeWorkspacePath(input.workspace, item.from);
      if (!from) return [];
      const to = normalizeWorkspacePath(input.workspace, item.to) ?? item.to;
      return [{ from, to, kind: item.kind, path: from, line: item.line }];
    });
  }

  async callers(input: SymbolInput): Promise<CallEdge[]> {
    const payload = await this.call(
      "trace_calls",
      input.workspace,
      {
        symbol_name: input.symbol,
        direction: "callers",
        depth: 2,
        budget_tokens: budgetFor(input.limit),
      },
      input,
    );
    const jsonItems = records(payload, ["callers", "edges", "calls", "results"]);
    if (jsonItems) {
      return jsonItems.flatMap((item) => {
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
    const parsed = typeof payload === "string" ? parseCallTrace(payload, input.symbol) : null;
    if (!parsed) throw malformed("trace_calls");
    return parsed.flatMap((item) => {
      const path = normalizeWorkspacePath(input.workspace, item.path);
      if (!path) return [];
      return [{ caller: item.caller, callee: item.callee, path, line: item.line }];
    });
  }

  async symbol(input: SymbolInput): Promise<SymbolInfo | null> {
    const payload = await this.call(
      "find_symbol",
      input.workspace,
      { name: input.symbol, budget_tokens: budgetFor(input.limit) },
      input,
    );
    if (typeof payload === "string") {
      const parsed = parseFindSymbol(payload);
      if (!parsed) return null;
      const path = normalizeWorkspacePath(input.workspace, parsed.path);
      if (!path) return null;
      return { name: parsed.name, kind: parsed.kind, path, line: parsed.line };
    }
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
      { target: input.target, depth: input.depth ?? 1 },
      input,
    );
    if (typeof payload === "string") {
      const parsed = parseNeighborhood(payload);
      if (!parsed) throw malformed("get_neighborhood");
      return {
        files: normalizePaths(input.workspace, parsed.files),
        symbols: parsed.symbols,
        edges: parsed.edges.flatMap((item) => {
          const path = normalizeWorkspacePath(input.workspace, item.path);
          if (!path) return [];
          return [
            {
              from: normalizeWorkspacePath(input.workspace, item.from) ?? item.from,
              to: normalizeWorkspacePath(input.workspace, item.to) ?? item.to,
              kind: item.kind,
              path,
              line: item.line,
            },
          ];
        }),
      };
    }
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
      { budget_tokens: budgetFor(input.limit) },
      input,
    );
    if (typeof payload === "string") {
      const parsed = parseSkeleton(payload);
      if (!parsed) throw malformed("get_repo_skeleton");
      const files = normalizePaths(input.workspace, parsed.files);
      return {
        files,
        modules: uniqueTopLevel(files),
        symbols: parsed.symbols.flatMap((item) => {
          const path = normalizeWorkspacePath(input.workspace, item.path);
          return path ? [{ name: item.name, path, line: item.line }] : [];
        }),
      };
    }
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
      { budget_tokens: budgetFor(input.limit) },
      input,
    );
    if (typeof payload === "string") {
      const parsed = parseLanguages(payload);
      if (!parsed) throw malformed("get_languages");
      return parsed;
    }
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
  const record = result as { isError?: unknown; structuredContent?: unknown; content?: unknown };
  const text = textContent(record.content);
  if (record.isError === true) {
    throw new SidequestError(
      "INTELLIGENCE_UNAVAILABLE",
      text
        ? `OpenVisio rejected the request: ${text.slice(0, 300)}`
        : "OpenVisio reported a tool error.",
    );
  }
  if (record.structuredContent !== undefined) return record.structuredContent;
  if (text === null) return result;
  try {
    return JSON.parse(text);
  } catch {
    // OpenVisio 0.3.x answers with human-readable Markdown, not JSON. The
    // per-tool parsers understand that shape; unrecognized text fails there.
    return text;
  }
}

function textContent(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    const entry = asRec(item);
    if (entry?.type === "text" && typeof entry.text === "string") return entry.text;
  }
  return null;
}

function malformed(tool: string): SidequestError {
  return new SidequestError(
    "INTELLIGENCE_UNAVAILABLE",
    `OpenVisio returned an unrecognized ${tool} result.`,
    { tool },
  );
}

function budgetFor(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  return Math.min(Math.max(limit * 200, 500), 20_000);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePaths(workspace: string, paths: readonly string[]): string[] {
  return paths.flatMap((raw) => {
    const path = normalizeWorkspacePath(workspace, raw);
    return path ? [path] : [];
  });
}

function uniqueTopLevel(paths: readonly string[]): string[] {
  return [...new Set(paths.flatMap((path) => (path.includes("/") ? [path.split("/")[0]!] : [])))];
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
