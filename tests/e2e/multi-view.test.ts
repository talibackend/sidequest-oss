import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DaemonClient } from "../../src/daemon/client.js";
import { startDaemon, type DaemonHandle } from "../../src/daemon/server.js";
import { createMcpServer } from "../../src/mcp/server.js";
import { INITIAL_UI, renderApp } from "../../src/tui/app.js";
import { createTempWorkspace, type TempWorkspace } from "../helpers/temp-fs.js";
import { FakeIntelligence } from "../kit/fake-intelligence.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function intelligence(): FakeIntelligence {
  return new FakeIntelligence({
    context: {
      task: "Refactor the parser",
      files: ["src/parser.ts"],
      symbols: ["parse"],
      hotspots: [{ path: "src/parser.ts", line: 42, symbol: "parse", score: 0.9 }],
      evidence: [{ path: "src/parser.ts", tool: "resolve_context" }],
    },
    hotspots: [{ path: "src/parser.ts", line: 42, symbol: "parse", score: 0.92 }],
    markers: [{ path: "src/types.ts", line: 12, marker: "FIXME" }],
    dependents: [
      {
        from: "src/consumer.ts",
        to: "src/parser.ts",
        kind: "import",
        path: "src/consumer.ts",
        line: 3,
      },
    ],
    symbol: { name: "parse", kind: "function", path: "src/parser.ts", line: 42 },
    neighborhood: { files: ["src/parser.ts"], symbols: ["parse"], edges: [] },
    skeleton: { files: ["src/parser.ts"], modules: ["src"], symbols: [] },
    languages: [{ name: "TypeScript", files: 1, loc: 10 }],
  });
}

async function fixture(): Promise<{
  temp: TempWorkspace;
  daemon: DaemonHandle;
  client: Client;
}> {
  const temp = await createTempWorkspace();
  const daemon = await startDaemon({
    home: temp.home,
    workspace: temp.workspace,
    intelligence: intelligence(),
    probeOnStart: false,
  });
  const server = createMcpServer(new DaemonClient(daemon.runtime));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "e2e", version: "1.0.0" }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
    await daemon.close();
    await temp.cleanup();
  });
  return { temp, daemon, client };
}

async function http(daemon: DaemonHandle, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${daemon.url}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${daemon.token}`,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
}

describe("three-view consistency", () => {
  it("propagates an MCP action to the web snapshot and TUI render", async () => {
    const { daemon, client, temp } = await fixture();
    await client.callTool({
      name: "sidequest_update_preferences",
      arguments: { autoRecommend: false },
    });
    await client.callTool({
      name: "sidequest_start_wait",
      arguments: {
        workspace: temp.workspace,
        taskSummary: "Refactor the parser",
        expectedMinutes: 40,
        filesInFlight: [],
      },
    });
    await client.callTool({ name: "sidequest_recommend_quests", arguments: { limit: 3 } });

    const snapResponse = await http(daemon, "/api/snapshot");
    const body = (await snapResponse.json()) as {
      snapshot: { seq: number; quests: Array<{ id: string; title: string; status: string }> };
    };
    const recommended = body.snapshot.quests.filter((quest) => quest.status === "recommended");
    expect(recommended.length).toBeGreaterThan(0);
    const tui = renderApp(body.snapshot as never, INITIAL_UI, { columns: 120, rows: 40 });
    expect(tui).toContain(recommended[0]?.title ?? "");

    const first = recommended[0];
    expect(first).toBeDefined();
    if (!first) return;
    const envelope = {
      requestId: "e2e-accept-1",
      action: { type: "accept_quest", questId: first.id },
    };
    const started = Date.now();
    const accepted = await http(daemon, "/api/actions", {
      method: "POST",
      body: JSON.stringify(envelope),
    });
    expect(accepted.ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);

    const status = (await client.callTool({
      name: "sidequest_get_status",
      arguments: {},
    })) as { structuredContent?: { engagement: string } };
    expect(status.structuredContent?.engagement).toBe("quest");

    const after = (await (await http(daemon, "/api/snapshot")).json()) as {
      snapshot: { quests: Array<{ id: string; status: string }> };
    };
    expect(after.snapshot.quests.find((quest) => quest.id === first.id)?.status).toBe("accepted");
  });

  it("applies the same requestId from two clients exactly once", async () => {
    const { daemon, client, temp } = await fixture();
    await client.callTool({
      name: "sidequest_start_wait",
      arguments: { workspace: temp.workspace, filesInFlight: [] },
    });
    const envelope = {
      requestId: "duplicate-request",
      action: { type: "update_wait", patch: { taskSummary: "One update" } },
    };
    const first = await daemon.apply(envelope);
    const second = await daemon.apply(envelope);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.seq).toBe(first.seq);
  });

  it("recovers the session and sequence after a daemon restart", async () => {
    const temp = await createTempWorkspace();
    const first = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: intelligence(),
      probeOnStart: false,
    });
    await first.apply({
      requestId: "restart-start",
      action: { type: "start_wait", input: { workspace: temp.workspace, filesInFlight: [] } },
    });
    const before = first.snapshot();
    await first.close();

    const second = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: intelligence(),
      probeOnStart: false,
    });
    cleanups.push(async () => {
      await second.close();
      await temp.cleanup();
    });
    const after = second.snapshot();
    expect(after.seq).toBe(before.seq);
    expect(after.session?.id).toBe(before.session?.id);
    expect(after.session?.workspace).toBe(temp.workspace);
  });

  it("keeps critical alerts recoverable across views", async () => {
    const { daemon, client, temp } = await fixture();
    await client.callTool({
      name: "sidequest_start_wait",
      arguments: { workspace: temp.workspace, filesInFlight: [] },
    });
    await client.callTool({
      name: "sidequest_report_agent_event",
      arguments: {
        eventId: "critical-1",
        agentId: "agent-1",
        type: "approval_required",
        priority: "critical",
        title: "Approve deploy",
        summary: "Needs approval.",
      },
    });
    const snapshot = daemon.snapshot();
    expect(snapshot.alertCounts.unresolved).toBe(1);
    const tui = renderApp(snapshot, { ...INITIAL_UI, mode: "alerts" }, { columns: 100, rows: 30 });
    expect(tui).toContain("Approve deploy");
    const response = await http(daemon, "/api/snapshot");
    const body = (await response.json()) as { snapshot: { alerts: Array<{ title: string }> } };
    expect(body.snapshot.alerts[0]?.title).toBe("Approve deploy");
  });
});
