import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "fake-openvisio", version: "1.0.0" });

server.registerTool(
  "get_languages",
  {
    description: "Return an empty language inventory.",
    inputSchema: { workspace: z.string().optional() },
  },
  async () => ({
    content: [{ type: "text", text: JSON.stringify({ languages: [] }) }],
    structuredContent: { languages: [] },
  }),
);

server.registerTool(
  "get_hotspots",
  {
    description: "Return an empty hotspot list.",
    inputSchema: {},
  },
  async () => ({
    content: [{ type: "text", text: JSON.stringify({ hotspots: [] }) }],
    structuredContent: { hotspots: [] },
  }),
);

await server.connect(new StdioServerTransport());
