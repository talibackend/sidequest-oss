import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { OpenVisioHealth } from "../shared/schema.js";
import type { OpenVisioConfig } from "./config.js";
import { DISABLED_OPENVISIO, type IntelligencePort } from "./port.js";

const VERIFY_TOOL = "get_languages";

/**
 * MCP client for OpenVisio. Connection failures become a typed, non-sensitive
 * `INTELLIGENCE_UNAVAILABLE`; credentials are never returned or logged.
 */
export class OpenVisioClient implements IntelligencePort {
  constructor(
    private readonly config: OpenVisioConfig,
    private readonly clientVersion = "0.1.0",
  ) {}

  async probe(): Promise<OpenVisioHealth> {
    if (this.config.transport === "none") {
      return { ...DISABLED_OPENVISIO, checkedAt: new Date().toISOString() };
    }

    const client = new Client(
      { name: "sidequest-mcp", version: this.clientVersion },
      { capabilities: {} },
    );
    let transport: Transport | undefined;
    let timer: NodeJS.Timeout | undefined;
    const timeoutMs = this.config.timeoutMs;

    try {
      if (this.config.transport === "stdio") {
        const env: Record<string, string> = {};
        for (const [key, value] of Object.entries(process.env)) {
          if (value !== undefined) env[key] = value;
        }
        Object.assign(env, this.config.env ?? {});
        transport = new StdioClientTransport({
          command: this.config.command,
          args: this.config.args,
          env,
          stderr: "pipe",
        });
      } else {
        const headers = this.config.headers;
        transport = new StreamableHTTPClientTransport(new URL(this.config.url), {
          ...(headers ? { requestInit: { headers } } : {}),
        });
      }

      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("OpenVisio handshake timed out.")), timeoutMs);
        timer.unref();
      });
      await Promise.race([client.connect(transport), timeout]);

      const tools = await Promise.race([client.listTools(), timeout]);
      const toolNames = tools.tools.map((tool) => tool.name);

      let verifiedTool: string | undefined;
      if (toolNames.includes(VERIFY_TOOL)) {
        try {
          await Promise.race([client.callTool({ name: VERIFY_TOOL, arguments: {} }), timeout]);
          verifiedTool = VERIFY_TOOL;
        } catch {
          // Handshake succeeded; a tool-level failure is still degraded intelligence.
        }
      }

      return {
        status: "ok",
        checkedAt: new Date().toISOString(),
        toolCount: toolNames.length,
        tools: toolNames,
        ...(verifiedTool ? { verifiedTool } : {}),
      };
    } catch (error) {
      const timedOut = error instanceof Error && error.message.toLowerCase().includes("timed out");
      return {
        status: "unavailable",
        checkedAt: new Date().toISOString(),
        error: {
          code: "INTELLIGENCE_UNAVAILABLE",
          message: timedOut
            ? "OpenVisio handshake timed out."
            : "OpenVisio handshake failed. Check the transport and credentials, then run sidequest-mcp doctor.",
        },
      };
    } finally {
      if (timer) clearTimeout(timer);
      try {
        await client.close();
      } catch {
        // The transport may already be gone.
      }
    }
  }
}
