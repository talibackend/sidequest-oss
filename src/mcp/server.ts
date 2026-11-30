import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DaemonClient } from "../daemon/client.js";
import { VERSION } from "../version.js";
import { startNotificationBridge } from "./notifications.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { registerTools } from "./tools.js";

const INSTRUCTIONS = [
  "sideQuest turns agent wait time into small, useful engineering quests.",
  "Call sidequest_get_status to see the current wait session, engagement, alerts, and health.",
  "When the engineer is waiting, start a session with sidequest_start_wait and request quests with sidequest_recommend_quests.",
  "Report agent attention events with sidequest_report_agent_event. Delivery never marks an alert seen or resolved.",
  "Read sidequest://session/current, sidequest://quests/recommended, and sidequest://alerts/inbox for durable state.",
  "Call sidequest_open_view to hand the engineer to the TUI or web view.",
  "sideQuest never edits code, runs commands, approves agent requests, or resumes a game automatically.",
].join(" ");

/**
 * Build the agent-facing MCP surface. The bridge owns no state; every tool and
 * resource proxies the local daemon action API.
 */
export function createMcpServer(client: DaemonClient): McpServer {
  const server = new McpServer(
    { name: "sidequest-mcp", version: VERSION },
    {
      instructions: INSTRUCTIONS,
      capabilities: {
        resources: { subscribe: true, listChanged: true },
        prompts: { listChanged: true },
        logging: {},
      },
    },
  );

  registerTools(server, {
    client,
    workspace: client.runtime.workspace,
  });
  registerResources(server, client);
  registerPrompts(server);

  const bridge = startNotificationBridge(server, client);
  const priorOnClose = server.server.onclose;
  server.server.onclose = (): void => {
    bridge.stop();
    priorOnClose?.();
  };

  return server;
}
