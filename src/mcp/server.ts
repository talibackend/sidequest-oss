import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DaemonClient } from "../daemon/client.js";
import { toTypedError } from "../shared/errors.js";
import { VERSION } from "../version.js";

const INSTRUCTIONS = [
  "sideQuest turns agent wait time into small, useful engineering quests.",
  "Call sidequest_get_status to see the current wait session, engagement, alerts, and health.",
  "Call sidequest_open_view to hand the engineer to the TUI or web view.",
  "sideQuest never edits code, runs commands, or approves agent actions.",
].join(" ");

function errorResult(error: unknown): {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} {
  const typed = toTypedError(error);
  return {
    isError: true,
    content: [{ type: "text", text: `${typed.code}: ${typed.message}` }],
  };
}

export function createMcpServer(client: DaemonClient): McpServer {
  const server = new McpServer(
    { name: "sidequest-mcp", version: VERSION },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "sidequest_get_status",
    {
      title: "Get sideQuest status",
      description:
        "Return the current wait session, engagement, unread alert count, sequence, and daemon/OpenVisio health.",
      inputSchema: {
        includeAlerts: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ includeAlerts }) => {
      try {
        const snapshot = await client.snapshot();
        const unread = snapshot.alerts.filter(
          (alert) => alert.status === "pending" || alert.status === "seen",
        );
        const lines = [
          `Session: ${snapshot.session ? `${snapshot.session.status} since ${snapshot.session.startedAt}` : "none"}`,
          `Engagement: ${snapshot.session?.engagement ?? "idle"}`,
          `Unread alerts: ${unread.length}`,
          `OpenVisio: ${snapshot.health.openvisio}`,
          `Sequence: ${snapshot.seq}`,
        ];
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: {
            seq: snapshot.seq,
            session: snapshot.session,
            engagement: snapshot.session?.engagement ?? "idle",
            unreadAlerts: unread.length,
            recommendationStatus: snapshot.recommendationStatus,
            health: snapshot.health,
            ...(includeAlerts ? { alerts: unread } : {}),
          },
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "sidequest_open_view",
    {
      title: "Open a sideQuest view",
      description:
        "Return the command and local, non-credentialed link for the TUI, web, or arcade view. Authentication is handled by the view itself.",
      inputSchema: {
        view: z.enum(["tui", "web", "arcade"]),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ view }) => {
      try {
        const links = await client.links();
        const selected = view === "tui" ? links.tui : view === "arcade" ? links.arcade : links.web;
        const text =
          view === "tui"
            ? `Run: ${links.tui.command}`
            : view === "arcade"
              ? `Run: ${links.arcade.command}, then open ${links.arcade.path}`
              : `Run: ${links.web.command}`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { view, ...selected },
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerResource(
    "view-links",
    "sidequest://views/links",
    {
      title: "sideQuest view links",
      description: "Local commands and non-credentialed URLs for the TUI, web, and arcade views.",
      mimeType: "application/json",
    },
    async (uri) => {
      try {
        const links = await client.links();
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify(links, null, 2),
            },
          ],
        };
      } catch (error) {
        const typed = toTypedError(error);
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify({ error: typed }, null, 2),
            },
          ],
        };
      }
    },
  );

  return server;
}
