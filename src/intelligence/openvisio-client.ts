import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { OpenVisioHealth } from "../shared/schema.js";
import { SidequestError } from "../shared/errors.js";
import type { OpenVisioConfig } from "./config.js";
import { DISABLED_OPENVISIO, REQUIRED_OPENVISIO_TOOLS } from "./port.js";
import type { IntelligenceToolClient } from "./openvisio-adapter.js";

const VERIFY_TOOL = "get_languages";
const MAX_CALL_ATTEMPTS = 3;

/**
 * MCP client for OpenVisio. Connection failures become a typed, non-sensitive
 * `INTELLIGENCE_UNAVAILABLE`; credentials are never returned or logged.
 */
export class OpenVisioClient implements IntelligenceToolClient {
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;

  constructor(
    private readonly config: OpenVisioConfig,
    private readonly clientVersion = "0.1.0",
  ) {}

  async probe(): Promise<OpenVisioHealth> {
    if (this.config.transport === "none") {
      return { ...DISABLED_OPENVISIO, checkedAt: new Date().toISOString() };
    }

    const existing = this.client;
    try {
      const client = await this.ensureClient();
      const tools = await client.listTools(undefined, { timeout: this.config.timeoutMs });
      const toolNames = tools.tools.map((tool) => tool.name);
      const missingTools = REQUIRED_OPENVISIO_TOOLS.filter((tool) => !toolNames.includes(tool));

      let verifiedTool: string | undefined;
      if (toolNames.includes(VERIFY_TOOL)) {
        try {
          await client.callTool({ name: VERIFY_TOOL, arguments: {} }, undefined, {
            timeout: this.config.timeoutMs,
          });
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
        ...(missingTools.length > 0 ? { missingTools } : {}),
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
      if (!existing) await this.close();
    }
  }

  /** Call a tool with per-request timeout and bounded reconnect retries. */
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.config.transport === "none") {
      throw new SidequestError(
        "INTELLIGENCE_UNAVAILABLE",
        "OpenVisio is not configured. Add an openvisio entry to ~/.sidequest/config.json.",
      );
    }
    for (let attempt = 1; attempt <= MAX_CALL_ATTEMPTS; attempt += 1) {
      try {
        const client = await this.ensureClient();
        return await client.callTool({ name, arguments: args }, undefined, {
          timeout: this.config.timeoutMs,
        });
      } catch (error) {
        if (!isRetryableConnectionError(error)) {
          throw new SidequestError(
            "INTELLIGENCE_UNAVAILABLE",
            `OpenVisio tool ${name} failed. Check the tool input and run sidequest-mcp doctor.`,
            { tool: name },
          );
        }
        await this.close();
        if (attempt < MAX_CALL_ATTEMPTS) {
          await delay(100 * attempt);
        }
      }
    }
    throw new SidequestError(
      "INTELLIGENCE_UNAVAILABLE",
      `OpenVisio tool ${name} is unavailable. Check the connection and run sidequest-mcp doctor.`,
      { tool: name, attempts: MAX_CALL_ATTEMPTS },
    );
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.connecting = null;
    if (!client) return;
    try {
      await client.close();
    } catch {
      // The transport may already be gone.
    }
  }

  private async ensureClient(): Promise<Client> {
    if (this.client) return this.client;
    if (this.connecting) return this.connecting;
    this.connecting = this.connect().then(
      (client) => {
        this.client = client;
        this.connecting = null;
        return client;
      },
      (error: unknown) => {
        this.connecting = null;
        throw error;
      },
    );
    return this.connecting;
  }

  private async connect(): Promise<Client> {
    if (this.config.transport === "none") {
      throw new SidequestError("INTELLIGENCE_UNAVAILABLE", "OpenVisio is not configured.");
    }
    const timeoutMs = this.config.timeoutMs;
    const client = new Client(
      { name: "sidequest-mcp", version: this.clientVersion },
      { capabilities: {} },
    );
    let transport: Transport;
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

    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("OpenVisio handshake timed out.")), timeoutMs);
        timer.unref();
      });
      await Promise.race([client.connect(transport), timeout]);
      return client;
    } catch (error) {
      try {
        await client.close();
      } catch {
        // Ignore cleanup failures.
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function isRetryableConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return (
    message.includes("closed") ||
    message.includes("not connected") ||
    message.includes("connection") ||
    message.includes("econn") ||
    message.includes("timed out") ||
    message.includes("timeout")
  );
}
