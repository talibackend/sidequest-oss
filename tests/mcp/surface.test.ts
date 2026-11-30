import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DaemonClient } from "../../src/daemon/client.js";
import { startDaemon, type DaemonHandle } from "../../src/daemon/server.js";
import { createMcpServer } from "../../src/mcp/server.js";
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
    hotspots: [
      { path: "src/parser.ts", line: 42, symbol: "parse", score: 0.92 },
      { path: "src/types.ts", line: 7, symbol: "Types", score: 0.4 },
    ],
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
  const client = new Client({ name: "surface-test", version: "1.0.0" }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
    await daemon.close();
    await temp.cleanup();
  });
  return { temp, daemon, client };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text: string }>;
}> {
  return (await client.callTool({ name, arguments: args })) as never;
}

describe("MCP agent surface", () => {
  it("advertises every tool, resource, and prompt with instructions", async () => {
    const { client } = await fixture();
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    for (const name of [
      "sidequest_get_status",
      "sidequest_start_wait",
      "sidequest_ensure_wait",
      "sidequest_update_wait",
      "sidequest_end_wait",
      "sidequest_recommend_quests",
      "sidequest_accept_quest",
      "sidequest_skip_quest",
      "sidequest_complete_quest",
      "sidequest_list_alerts",
      "sidequest_report_agent_event",
      "sidequest_dismiss_alert",
      "sidequest_resolve_alert",
      "sidequest_open_view",
      "sidequest_update_preferences",
    ]) {
      expect(names).toContain(name);
    }

    const resources = await client.listResources();
    expect(resources.resources.map((resource) => resource.uri)).toEqual(
      expect.arrayContaining([
        "sidequest://session/current",
        "sidequest://quests/recommended",
        "sidequest://alerts/inbox",
        "sidequest://views/links",
      ]),
    );

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((prompt) => prompt.name)).toEqual(
      expect.arrayContaining([
        "what-should-i-do-while-agent-works",
        "review-my-sidequests",
        "triage-sidequest-alerts",
      ]),
    );

    const prompt = await client.getPrompt({ name: "triage-sidequest-alerts" });
    const text = prompt.messages[0]?.content;
    expect(text && "text" in text ? text.text : "").toContain("Dismissal is presentation only");
  });

  it("runs the full quest loop through tools", async () => {
    const { client, temp } = await fixture();
    await call(client, "sidequest_update_preferences", { autoRecommend: false });
    const started = await call(client, "sidequest_start_wait", {
      workspace: temp.workspace,
      taskSummary: "Refactor the parser",
      expectedMinutes: 60,
      filesInFlight: ["src/agent.ts"],
    });
    expect(started.isError).toBeFalsy();

    const recommended = await call(client, "sidequest_recommend_quests", { limit: 3 });
    expect(recommended.isError).toBeFalsy();
    const quests = recommended.structuredContent?.quests as Array<{
      id: string;
      rationale: string[];
      evidence: unknown[];
      estimatedMinutes: number;
    }>;
    expect(quests.length).toBeGreaterThan(0);
    expect(quests.every((quest) => quest.rationale.length > 0)).toBe(true);
    expect(quests.every((quest) => quest.evidence.length > 0)).toBe(true);

    const first = quests[0];
    expect(first).toBeDefined();
    if (!first) return;
    const accepted = await call(client, "sidequest_accept_quest", { questId: first.id });
    expect(accepted.isError).toBeFalsy();
    const completed = await call(client, "sidequest_complete_quest", {
      questId: first.id,
      actualMinutes: 9,
    });
    expect(completed.isError).toBeFalsy();

    const second = quests[1];
    if (second) {
      const skipped = await call(client, "sidequest_skip_quest", {
        questId: second.id,
        reason: "too_long",
      });
      expect(skipped.isError).toBeFalsy();
    }
  });

  it("keeps alerts recoverable and distinguishes dismiss from resolve", async () => {
    const { client } = await fixture();
    const reported = await call(client, "sidequest_report_agent_event", {
      eventId: "event-1",
      agentId: "agent-1",
      type: "approval_required",
      priority: "critical",
      title: "Approve deploy",
      summary: "The agent needs approval to deploy.",
      actionUrl: "https://example.com/approve",
    });
    expect(reported.isError).toBeFalsy();

    const listed = await call(client, "sidequest_list_alerts", {});
    const alerts = listed.structuredContent?.alerts as Array<{ id: string; status: string }>;
    expect(alerts).toHaveLength(1);
    const alert = alerts[0];
    expect(alert).toBeDefined();
    if (!alert) return;

    const dismiss = await call(client, "sidequest_dismiss_alert", { alertId: alert.id });
    expect(dismiss.isError).toBeFalsy();
    const afterDismiss = await call(client, "sidequest_list_alerts", {});
    const dismissed = (afterDismiss.structuredContent?.alerts as Array<{ status: string }>)[0];
    expect(dismissed?.status).toBe("dismissed");
    expect(afterDismiss.structuredContent?.alertCounts).toMatchObject({ unresolved: 1 });

    const resolve = await call(client, "sidequest_resolve_alert", { alertId: alert.id });
    expect(resolve.isError).toBeFalsy();
    const afterResolve = await call(client, "sidequest_list_alerts", {});
    expect(afterResolve.structuredContent?.alertCounts).toMatchObject({ unresolved: 0 });
  });

  it("rejects unsafe URLs and invalid input with typed errors", async () => {
    const { client } = await fixture();
    const unsafe = await call(client, "sidequest_report_agent_event", {
      eventId: "event-2",
      agentId: "agent-1",
      type: "approval_required",
      priority: "critical",
      title: "Bad URL",
      summary: "javascript URL must be rejected.",
      actionUrl: "javascript:alert(1)",
    });
    expect(unsafe.isError).toBe(true);

    const invalid = await call(client, "sidequest_accept_quest", { questId: "missing" });
    expect(invalid.isError).toBe(true);
    const text = invalid.content?.[0]?.text ?? "";
    expect(text).toMatch(/INVALID_INPUT|SESSION_NOT_FOUND|INVALID_STATE/);
  });

  it("reads resources without credentials or raw payloads", async () => {
    const { client, temp } = await fixture();
    await call(client, "sidequest_start_wait", {
      workspace: temp.workspace,
      filesInFlight: [],
    });
    for (const uri of [
      "sidequest://session/current",
      "sidequest://quests/recommended",
      "sidequest://alerts/inbox",
      "sidequest://views/links",
    ]) {
      const resource = await client.readResource({ uri });
      const first = resource.contents[0];
      const text = first && "text" in first ? first.text : "";
      expect(text).not.toContain("Bearer");
      expect(text).not.toContain("runtime.json");
      expect(text).not.toContain(temp.home);
    }
  });
});
