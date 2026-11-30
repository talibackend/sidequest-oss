export type ClientName = "generic" | "claude-desktop" | "cursor" | "vscode";

export interface InitConfig {
  client: ClientName;
  path: string;
  content: string;
}

const SERVER = {
  command: "npx",
  args: ["-y", "sidequest-mcp"],
  env: {},
};

export function supportedClients(): ClientName[] {
  return ["generic", "claude-desktop", "cursor", "vscode"];
}

/**
 * Example MCP client configurations. They never contain tokens or machine
 * specific credentials; the daemon token lives only in ~/.sidequest/runtime.json.
 */
export function buildInitConfig(client: ClientName = "generic"): InitConfig {
  switch (client) {
    case "claude-desktop":
      return {
        client,
        path: "~/Library/Application Support/Claude/claude_desktop_config.json",
        content: JSON.stringify({ mcpServers: { sidequest: SERVER } }, null, 2) + "\n",
      };
    case "cursor":
      return {
        client,
        path: "~/.cursor/mcp.json",
        content: JSON.stringify({ mcpServers: { sidequest: SERVER } }, null, 2) + "\n",
      };
    case "vscode":
      return {
        client,
        path: ".vscode/mcp.json",
        content:
          JSON.stringify(
            {
              servers: { sidequest: { type: "stdio", command: SERVER.command, args: SERVER.args } },
            },
            null,
            2,
          ) + "\n",
      };
    case "generic":
    default:
      return {
        client: "generic",
        path: "sidequest-mcp.json",
        content: JSON.stringify({ mcpServers: { sidequest: SERVER } }, null, 2) + "\n",
      };
  }
}
