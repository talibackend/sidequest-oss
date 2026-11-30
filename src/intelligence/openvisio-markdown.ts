/**
 * Parsers for OpenVisio 0.3.x text output.
 *
 * OpenVisio answers MCP tool calls with human-readable Markdown rather than
 * JSON, so sideQuest cannot rely on `structuredContent` alone. Every parser
 * here returns `null` when the text does not match the expected shape, which
 * lets the adapter distinguish "no results" from "malformed output". Paths are
 * returned exactly as anchored (`@path:line`) so the adapter can normalize
 * them against the workspace.
 */

const ANCHOR = /@([^\s@]+):(\d+)(?:-(\d+))?/;

export interface ParsedAnchor {
  path: string;
  line?: number;
}

export interface ParsedHotspot extends ParsedAnchor {
  centrality?: number;
  churn?: number;
}

export interface ParsedLanguage {
  name: string;
  files: number;
  loc?: number;
}

export interface ParsedMatch extends ParsedAnchor {
  marker: string;
  snippet?: string;
}

export interface ParsedEdge extends ParsedAnchor {
  from: string;
  to: string;
  kind: "import";
}

export interface ParsedCall extends ParsedAnchor {
  caller: string;
  callee: string;
}

export interface ParsedSymbol extends ParsedAnchor {
  name: string;
  kind?: string;
}

export interface ParsedNeighborhood {
  files: string[];
  symbols: string[];
  edges: ParsedEdge[];
}

export interface ParsedSkeleton {
  files: string[];
  symbols: ParsedSymbol[];
}

export interface ParsedContext {
  task?: string;
  files: string[];
  symbols: string[];
}

function anchorAt(line: string): ParsedAnchor | null {
  const match = ANCHOR.exec(line);
  if (!match?.[1] || !match[2]) return null;
  return { path: match[1], line: Number(match[2]) };
}

function declarationKind(declaration: string): string | undefined {
  return /\b(function|class|interface|type|enum|const|let|var)\b/.exec(declaration)?.[1];
}

function declarationName(declaration: string): string | null {
  const text = declaration.replace(/^\s*[·•]\s*/, "").trim();
  const keyword =
    /\b(?:async\s+)?(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(
      text,
    );
  if (keyword?.[1]) return keyword[1];
  const getter = /^\s*(?:get|set|readonly)?\s*([A-Za-z_$][\w$]*)\s*[(:<]/.exec(text);
  return getter?.[1] ?? null;
}

function declarationText(line: string): string {
  const index = line.indexOf("@");
  return (index === -1 ? line : line.slice(0, index)).trim();
}

function stripSnippet(line: string): string {
  return line
    .replace(/\s{2,}@\S+:\d+(?:-\d+)?\s*$/, "")
    .replace(/\s{2,}\(in [^)]*\)\s*$/, "")
    .trim();
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function parseHotspots(text: string): ParsedHotspot[] | null {
  const recognized = /^#\s*hotspots\b/m.test(text);
  const items: ParsedHotspot[] = [];
  for (const line of text.split("\n")) {
    const anchor = anchorAt(line);
    if (!anchor || !/^\s{2,}\S/.test(line)) continue;
    const stats = /\(centrality\s+([\d.]+),\s+(\d+)\s+commits?\)/.exec(line);
    items.push({
      ...anchor,
      ...(stats?.[1] ? { centrality: Number(stats[1]) } : {}),
      ...(stats?.[2] ? { churn: Number(stats[2]) } : {}),
    });
  }
  if (!recognized && items.length === 0) return null;
  return items;
}

export function parseLanguages(text: string): ParsedLanguage[] | null {
  const recognized = /language\(s\) across/i.test(text);
  const items: ParsedLanguage[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s{2}(\S+)\s+(\d+)\s+file\(s\)\s+(\d+)\s+loc\b/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    items.push({
      name: match[1],
      files: Number(match[2]),
      ...(match[3] ? { loc: Number(match[3]) } : {}),
    });
  }
  if (!recognized && items.length === 0) return null;
  return items;
}

export function parseSearchMatches(text: string, markers: readonly string[]): ParsedMatch[] | null {
  const recognized = /^#\s*search:/m.test(text);
  const items: ParsedMatch[] = [];
  let currentFile: string | null = null;
  for (const line of text.split("\n")) {
    const block = /^(\S+)\s+\([^)]*\)\s+—\s+\d+\s+hit\(s\)/.exec(line);
    if (block?.[1]) {
      currentFile = block[1];
      continue;
    }
    const hit = /^\s+(\d+):\s?(.*)$/.exec(line);
    if (!hit || !currentFile) continue;
    const body = hit[2] ?? "";
    const anchor = anchorAt(line);
    const path = anchor?.path ?? currentFile;
    const marker = markers.find((candidate) => body.includes(candidate)) ?? markers[0] ?? "TODO";
    items.push({
      path,
      line: anchor?.line ?? Number(hit[1]),
      marker,
      ...(stripSnippet(body) ? { snippet: stripSnippet(body) } : {}),
    });
  }
  if (!recognized && items.length === 0) return null;
  return items;
}

export function parseDependents(text: string, target: string): ParsedEdge[] | null {
  const header = /^(\S+) is imported by\s+\d+\s+file\(s\):/m.exec(text);
  const inferredTarget = header?.[1] ?? target;
  const items: ParsedEdge[] = [];
  for (const line of text.split("\n")) {
    if (!/^\s{2,}\S/.test(line) || !line.includes("centrality")) continue;
    const anchor = anchorAt(line);
    if (!anchor) continue;
    items.push({ ...anchor, from: anchor.path, to: inferredTarget, kind: "import" });
  }
  if (!header && items.length === 0) return null;
  return items;
}

interface CallNode {
  indent: number;
  name: string;
  anchor: ParsedAnchor;
}

export function parseCallTrace(text: string, root: string): ParsedCall[] | null {
  if (!/^#\s*call trace:/m.test(text)) return null;
  const nodes: CallNode[] = [];
  for (const line of text.split("\n")) {
    const match = /^(\s*)←\s+(\S+)\s+@([^\s@]+):(\d+)/.exec(line);
    if (!match?.[2] || !match[3] || !match[4]) continue;
    nodes.push({
      indent: (match[1] ?? "").length,
      name: match[2],
      anchor: { path: match[3], line: Number(match[4]) },
    });
  }
  const edges: ParsedCall[] = [];
  const stack: CallNode[] = [];
  for (const node of nodes) {
    while (stack.length > 0 && (stack.at(-1)?.indent ?? -1) >= node.indent) stack.pop();
    const parent = stack.at(-1);
    edges.push({
      caller: node.name,
      callee: parent?.name ?? root,
      path: node.anchor.path,
      line: node.anchor.line,
    });
    stack.push(node);
  }
  return edges;
}

export function parseFindSymbol(text: string): ParsedSymbol | null {
  for (const line of text.split("\n")) {
    if (!line.trim() || !anchorAt(line)) continue;
    const declaration = declarationText(line);
    const name = declarationName(declaration);
    const anchor = anchorAt(line);
    if (!name || !anchor) continue;
    const kind = declarationKind(declaration);
    return { ...anchor, name, ...(kind ? { kind } : {}) };
  }
  return null;
}

export function parseNeighborhood(text: string): ParsedNeighborhood | null {
  const roles: { role: string; path: string }[] = [];
  for (const line of text.split("\n")) {
    const match = /^\[(CENTER|dependency|dependent)\]\s+(\S+)/.exec(line);
    if (match?.[1] && match[2]) roles.push({ role: match[1], path: match[2] });
  }
  if (roles.length === 0) return null;

  const center = roles.find((entry) => entry.role === "CENTER")?.path ?? null;
  const edges: ParsedEdge[] = [];
  for (const { role, path } of roles) {
    if (!center || path === center) continue;
    if (role === "dependency") edges.push({ from: center, to: path, kind: "import", path });
    if (role === "dependent") edges.push({ from: path, to: center, kind: "import", path });
  }

  const symbols: string[] = [];
  for (const line of text.split("\n")) {
    if (/^\[/.test(line.trim()) || !anchorAt(line)) continue;
    const name = declarationName(declarationText(line));
    if (name) symbols.push(name);
  }

  return {
    files: unique(roles.map((entry) => entry.path)),
    symbols: unique(symbols),
    edges,
  };
}

export function parseSkeleton(text: string): ParsedSkeleton | null {
  const recognized = /—\s*skeleton\s*\(/m.test(text) || /^#\s*Every other file\b/m.test(text);
  const files: string[] = [];
  const symbols: ParsedSymbol[] = [];
  let inventory = false;
  for (const line of text.split("\n")) {
    if (/^#\s*Every other file\b/.test(line)) {
      inventory = true;
      continue;
    }
    if (inventory) {
      const path = line.trim();
      if (path && !path.startsWith("#") && !path.startsWith("—")) files.push(path);
      continue;
    }
    const block = /^(\S+)\s+\((?:[a-z]+),\s*\d+\s+loc\)/.exec(line);
    if (block?.[1]) {
      files.push(block[1]);
      continue;
    }
    if (!/^\s{2,}/.test(line)) continue;
    const anchor = anchorAt(line);
    if (!anchor) continue;
    const name = declarationName(declarationText(line));
    if (!name) continue;
    const kind = declarationKind(declarationText(line));
    symbols.push({ ...anchor, name, ...(kind ? { kind } : {}) });
  }
  if (!recognized && files.length === 0 && symbols.length === 0) return null;
  return { files: unique(files), symbols };
}

function contextSection(text: string): string {
  const start = text.indexOf("## Most relevant files");
  if (start === -1) return text;
  const rest = text.slice(start);
  const next = rest.indexOf("\n## ", 1);
  return next === -1 ? rest : rest.slice(0, next);
}

export function parseContext(text: string): ParsedContext | null {
  const task = /^#\s*context for:\s*(.+)$/m.exec(text)?.[1]?.trim();
  const skeleton = parseSkeleton(contextSection(text));
  if (!task && !skeleton) return null;
  return {
    ...(task ? { task } : {}),
    files: skeleton?.files ?? [],
    symbols: unique((skeleton?.symbols ?? []).map((symbol) => symbol.name)),
  };
}
