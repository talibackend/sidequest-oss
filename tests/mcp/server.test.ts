import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DaemonClient } from "../../src/daemon/client.js";
import { createMcpServer } from "../../src/mcp/server.js";
import { startTestDaemon, type TestDaemon } from "../helpers/test-daemon.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function fixture(): Promise<{
  daemonFixture: TestDaemon;
  client: Client;
  server: ReturnType<typeof createMcpServer>;
}> {
  const daemonFixture = await startTestDaemon();
  const server = createMcpServer(new DaemonClient(daemonFixture.daemon.runtime));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "sidequest-test-client", version: "1.0.0" },
    { capabilities: {} },
  );
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(async () => {
    await client.close();
    await server.close();
    await daemonFixture.cleanup();
  });
  return { daemonFixture, client, server };
}

describe("MCP stdio surface", () => {
  it("initializes and lists the Phase 0 tools", async () => {
    const { client } = await fixture();
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    expect(names).toContain("sidequest_get_status");
    expect(names).toContain("sidequest_open_view");
    const statusTool = tools.tools.find((tool) => tool.name === "sidequest_get_status");
    expect(statusTool?.description).toContain("wait session");
  });

  it("returns structured status reflecting daemon state", async () => {
    const { client, daemonFixture } = await fixture();
    await daemonFixture.daemon.apply({
      requestId: "req-mcp-start",
      action: {
        type: "start_wait",
        input: { workspace: daemonFixture.temp.workspace, filesInFlight: [] },
      },
    });
    const result = await client.callTool({
      name: "sidequest_get_status",
      arguments: { includeAlerts: true },
    });
    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      seq: number;
      engagement: string;
      session: { workspace: string } | null;
    };
    expect(structured.seq).toBe(1);
    expect(structured.engagement).toBe("idle");
    expect(structured.session?.workspace).toBe(daemonFixture.temp.workspace);
    expect(JSON.stringify(result)).not.toContain(daemonFixture.daemon.token);
  });

  it("returns view links without credentials", async () => {
    const { client } = await fixture();
    const result = await client.callTool({
      name: "sidequest_open_view",
      arguments: { view: "tui" },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ view: "tui", command: "sidequest-mcp tui" });
    expect(JSON.stringify(result)).not.toContain("token=");
  });

  it("exposes the view links resource", async () => {
    const { client } = await fixture();
    const resource = await client.readResource({ uri: "sidequest://views/links" });
    expect(resource.contents).toHaveLength(1);
    const first = resource.contents[0];
    const text = first && "text" in first ? first.text : "";
    expect(text).toContain("sidequest-mcp web");
    expect(text).not.toContain("token=");
  });

  it("turns daemon failures into typed MCP errors", async () => {
    const { client, daemonFixture } = await fixture();
    await daemonFixture.daemon.close();
    const result = await client.callTool({
      name: "sidequest_get_status",
      arguments: {},
    });
    expect(result.isError).toBe(true);
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    expect(text).toMatch(/INVALID_STATE|AUTH_REQUIRED/);
  });
});
