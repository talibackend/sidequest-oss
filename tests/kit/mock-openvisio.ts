import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TSX_LOADER } from "../helpers/tsx.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { OpenVisioConfig } from "../../src/intelligence/config.js";

export type MockOpenVisioMode =
  "healthy" | "markdown" | "slow" | "missing_tool" | "malformed" | "partial" | "empty";

function fixture<T>(name: string): T {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/openvisio/${name}.json`, import.meta.url), "utf8"),
  ) as T;
}

/** Real OpenVisio 0.3.x replies with Markdown, not JSON. */
function textFixture(name: string) {
  const text = readFileSync(
    new URL(`../fixtures/openvisio/text/${name}.txt`, import.meta.url),
    "utf8",
  );
  return { content: [{ type: "text" as const, text }] };
}

const workspace = z.string().optional();
const mode = (process.env.MOCK_OPENVISIO_MODE ?? "healthy") as MockOpenVisioMode;

export function mockOpenVisioConfig(selected: MockOpenVisioMode = "healthy"): OpenVisioConfig {
  return {
    transport: "stdio",
    command: process.execPath,
    args: ["--import", TSX_LOADER, fileURLToPath(import.meta.url)],
    env: { MOCK_OPENVISIO_MODE: selected },
    timeoutMs: 8_000,
  };
}

function result(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: value as Record<string, unknown>,
  };
}

function empty<T>(key: string): Record<string, T[]> {
  return { [key]: [] };
}

export function createMockServer(selected: MockOpenVisioMode = mode): McpServer {
  const server = new McpServer({ name: "mock-openvisio", version: "1.0.0" });

  server.registerTool(
    "get_languages",
    { description: "Language inventory.", inputSchema: { workspace } },
    async () => {
      if (selected === "markdown") return textFixture("languages");
      if (selected === "partial") throw new Error("simulated language failure");
      if (selected === "empty") return result(empty("languages"));
      return result(fixture("languages"));
    },
  );

  server.registerTool(
    "get_hotspots",
    { description: "Hotspots.", inputSchema: { workspace, limit: z.number().optional() } },
    async () => {
      if (selected === "markdown") return textFixture("hotspots");
      if (selected === "slow")
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 1_500));
      if (selected === "empty") return result(empty("hotspots"));
      return result(fixture("hotspots"));
    },
  );

  server.registerTool(
    "search_code",
    {
      description: "Marker search.",
      inputSchema: { workspace, query: z.string().optional(), limit: z.number().optional() },
    },
    async () => {
      if (selected === "markdown") return textFixture("markers");
      if (selected === "malformed") {
        return { content: [{ type: "text" as const, text: "this is not json" }] };
      }
      if (selected === "empty") return result(empty("matches"));
      return result(fixture("markers"));
    },
  );

  server.registerTool(
    "get_dependents",
    {
      description: "Dependents.",
      inputSchema: { workspace, symbol: z.string().optional(), path: z.string().optional() },
    },
    async () => {
      if (selected === "markdown") return textFixture("dependents");
      if (selected === "empty") return result(empty("dependents"));
      return result(fixture("dependents"));
    },
  );

  if (selected !== "missing_tool") {
    server.registerTool(
      "trace_calls",
      { description: "Callers.", inputSchema: { workspace, symbol_name: z.string().optional() } },
      async () => {
        if (selected === "markdown") return textFixture("callers");
        if (selected === "empty") return result(empty("callers"));
        return result(fixture("callers"));
      },
    );
  }

  server.registerTool(
    "find_symbol",
    { description: "Find symbol.", inputSchema: { workspace, name: z.string().optional() } },
    async () => {
      if (selected === "markdown") return textFixture("symbol");
      if (selected === "empty") return result({ symbol: null });
      return result(fixture("symbol"));
    },
  );

  server.registerTool(
    "get_neighborhood",
    { description: "Neighborhood.", inputSchema: { workspace, target: z.string().optional() } },
    async () => {
      if (selected === "markdown") return textFixture("neighborhood");
      if (selected === "empty") {
        return result({ neighborhood: { files: [], symbols: [], edges: [] } });
      }
      return result(fixture("neighborhood"));
    },
  );

  server.registerTool(
    "get_repo_skeleton",
    { description: "Skeleton.", inputSchema: { workspace, limit: z.number().optional() } },
    async () => {
      if (selected === "markdown") return textFixture("skeleton");
      if (selected === "empty") {
        return result({ skeleton: { files: [], modules: [], symbols: [] } });
      }
      return result(fixture("skeleton"));
    },
  );

  server.registerTool(
    "resolve_context",
    {
      description: "Resolve context.",
      inputSchema: {
        workspace,
        task: z.string().optional(),
        files: z.array(z.string()).optional(),
      },
    },
    async () => {
      if (selected === "markdown") return textFixture("context");
      if (selected === "empty") {
        return result({ context: { task: "", files: [], symbols: [], hotspots: [] } });
      }
      return result(fixture("context"));
    },
  );

  return server;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const server = createMockServer();
  await server.connect(new StdioServerTransport());
}
