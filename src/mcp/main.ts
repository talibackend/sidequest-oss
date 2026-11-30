import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ensureDaemon } from "../daemon/client.js";
import { createMcpServer } from "./server.js";

/**
 * The stdio bridge owns no state and writes nothing to stdout except MCP
 * frames. It ensures the daemon exists, then proxies tools over local HTTP.
 */
export async function runStdioBridge(): Promise<void> {
  const client = await ensureDaemon({ workspace: process.cwd() });
  const server = createMcpServer(client);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = (): void => {
    void server.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
