import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import {
  ActionResultSchema,
  HealthResponseSchema,
  type ActionResult,
  type HealthResponse,
  type OpenVisioHealth,
  type ViewLinks,
  type ViewSnapshot,
} from "../shared/schema.js";
import { SidequestError, type TypedError } from "../shared/errors.js";
import { ensurePrivateDir } from "../store/atomic.js";
import { canonicalWorkspace, sidequestPaths } from "../store/paths.js";
import { readRuntimeFile, type RuntimeFile } from "./discovery.js";

export type DaemonEvent =
  { event: "snapshot"; data: ViewSnapshot } | { event: "action-result"; data: ActionResult };

export async function fetchHealth(
  runtime: RuntimeFile,
  timeoutMs = 1500,
): Promise<HealthResponse | null> {
  try {
    const response = await fetch(`${runtime.url}/api/health`, {
      headers: { Authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { ok?: boolean; health?: unknown };
    const parsed = HealthResponseSchema.safeParse(body.health);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export class DaemonClient {
  readonly runtimeFile: string;

  constructor(
    public runtime: RuntimeFile,
    runtimeFile: string = sidequestPaths().runtimeFile(runtime.workspace),
  ) {
    this.runtimeFile = runtimeFile;
  }

  get url(): string {
    return this.runtime.url;
  }

  /**
   * Re-read the discovery file so a long-lived client survives a daemon
   * restart on a new port (or a rotated runtime token). The daemon address is
   * ephemeral by design; callers hold the client, not the address.
   */
  async refresh(): Promise<boolean> {
    const next = await readRuntimeFile(this.runtimeFile);
    if (!next || next.workspace !== this.runtime.workspace) return false;
    const changed =
      next.pid !== this.runtime.pid ||
      next.url !== this.runtime.url ||
      next.token !== this.runtime.token;
    if (!changed) return false;
    this.runtime = next;
    return true;
  }

  private async request(
    path: string,
    init: RequestInit = {},
    allowRetry = true,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.runtime.url}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.runtime.token}`,
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (allowRetry && (await this.refresh())) {
        return this.request(path, init, false);
      }
      throw new SidequestError(
        "INVALID_STATE",
        `sideQuest daemon is unreachable at ${this.runtime.url}.`,
        { cause: error instanceof Error ? error.message : "unknown" },
      );
    }
    if (response.status === 401) {
      if (allowRetry && (await this.refresh())) {
        return this.request(path, init, false);
      }
      throw new SidequestError("AUTH_REQUIRED", "Daemon rejected the runtime token.");
    }
    return response;
  }

  async health(): Promise<HealthResponse> {
    const response = await this.request("/api/health");
    const body = (await response.json()) as { ok?: boolean; health?: unknown; error?: TypedError };
    if (!response.ok || !body.ok) {
      throw new SidequestError(
        body.error?.code ?? "INVALID_STATE",
        body.error?.message ?? "Daemon health check failed.",
      );
    }
    return HealthResponseSchema.parse(body.health);
  }

  async snapshot(): Promise<ViewSnapshot> {
    const response = await this.request("/api/snapshot");
    const body = (await response.json()) as { snapshot?: ViewSnapshot };
    if (!response.ok || !body.snapshot) {
      throw new SidequestError("INVALID_STATE", "Daemon returned no snapshot.");
    }
    return body.snapshot;
  }

  async act(envelope: unknown): Promise<ActionResult> {
    const response = await this.request("/api/actions", {
      method: "POST",
      body: JSON.stringify(envelope),
    });
    const body: unknown = await response.json();
    return ActionResultSchema.parse(body);
  }

  async links(): Promise<ViewLinks> {
    const response = await this.request("/api/views/links");
    const body = (await response.json()) as { links?: ViewLinks };
    if (!response.ok || !body.links) {
      throw new SidequestError("INVALID_STATE", "Daemon returned no view links.");
    }
    return body.links;
  }

  async createWebSession(): Promise<{ url: string; expiresAt: string }> {
    const response = await this.request("/api/web/session", { method: "POST" });
    const body = (await response.json()) as { url?: string; expiresAt?: string };
    if (!response.ok || !body.url || !body.expiresAt) {
      throw new SidequestError("INVALID_STATE", "Daemon could not create a web session.");
    }
    return { url: body.url, expiresAt: body.expiresAt };
  }

  async probeIntelligence(): Promise<OpenVisioHealth> {
    const response = await this.request("/api/intelligence/probe", { method: "POST" });
    const body = (await response.json()) as { openvisio?: OpenVisioHealth };
    if (!response.ok || !body.openvisio) {
      throw new SidequestError("INTELLIGENCE_UNAVAILABLE", "OpenVisio probe failed.");
    }
    return body.openvisio;
  }

  async subscribe(
    onEvent: (event: DaemonEvent) => void,
    signal: AbortSignal,
    allowRetry = true,
  ): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${this.runtime.url}/api/events`, {
        headers: {
          Authorization: `Bearer ${this.runtime.token}`,
          Accept: "text/event-stream",
        },
        signal,
      });
    } catch (error) {
      if (allowRetry && !signal.aborted && (await this.refresh())) {
        return this.subscribe(onEvent, signal, false);
      }
      throw error;
    }
    if (response.status === 401 && allowRetry && (await this.refresh())) {
      return this.subscribe(onEvent, signal, false);
    }
    if (!response.ok) {
      throw new SidequestError("INVALID_STATE", "Could not subscribe to daemon events.");
    }
    if (!response.body) {
      throw new SidequestError("INVALID_STATE", "Daemon stream has no body.");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n\n");
      while (index !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        this.dispatchFrame(frame, onEvent);
        index = buffer.indexOf("\n\n");
      }
    }
  }

  private dispatchFrame(frame: string, onEvent: (event: DaemonEvent) => void): void {
    let event = "message";
    const data: string[] = [];
    for (const rawLine of frame.split("\n")) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length === 0) return;
    try {
      const parsed: unknown = JSON.parse(data.join("\n"));
      if (event === "snapshot" || event === "action-result") {
        onEvent({ event, data: parsed } as DaemonEvent);
      }
    } catch {
      // Ignore malformed frames; the next snapshot repairs view state.
    }
  }
}

export interface EnsureDaemonOptions {
  workspace: string;
  home?: string;
  timeoutMs?: number;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function spawnDaemon(options: EnsureDaemonOptions, home: string): Promise<void> {
  if (process.env.SIDEQUEST_NO_SPAWN === "1") {
    throw new SidequestError("INVALID_STATE", "No sideQuest daemon is running.");
  }
  const cli = process.argv[1];
  if (!cli) {
    throw new SidequestError("INVALID_STATE", "Cannot determine the sidequest-mcp CLI path.");
  }
  const execArgv = process.execArgv.filter(
    (arg) => !arg.startsWith("--inspect") && arg !== "--watch",
  );
  const args = [...execArgv, cli, "daemon", "--workspace", options.workspace];
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, SIDEQUEST_HOME: home },
  });
  child.unref();
}

export async function ensureDaemon(options: EnsureDaemonOptions): Promise<DaemonClient> {
  const paths = sidequestPaths(options.home);
  const workspace = await canonicalWorkspace(options.workspace);
  const runtimeFile = paths.runtimeFile(workspace);
  await ensurePrivateDir(paths.home);
  await ensurePrivateDir(dirname(runtimeFile));
  const timeoutMs = options.timeoutMs ?? 10_000;
  const deadline = Date.now() + timeoutMs;

  const existing = await readRuntimeFile(runtimeFile);
  if (existing) {
    const client = new DaemonClient(existing, runtimeFile);
    try {
      await client.health();
      if (existing.workspace !== workspace) {
        if (processAlive(existing.pid)) {
          throw new SidequestError(
            "CONFLICT",
            `A sideQuest daemon for ${existing.workspace} is already registered for this workspace.`,
          );
        }
        await fs.rm(runtimeFile, { force: true });
      } else {
        return client;
      }
    } catch (error) {
      if (error instanceof SidequestError && error.code !== "INVALID_STATE") throw error;
      const current = await readRuntimeFile(runtimeFile);
      if (current?.token === existing.token && !processAlive(existing.pid)) {
        await fs.rm(runtimeFile, { force: true });
      }
    }
  }

  await spawnDaemon({ ...options, workspace }, paths.home);

  while (Date.now() < deadline) {
    const runtime = await readRuntimeFile(runtimeFile);
    if (runtime) {
      const client = new DaemonClient(runtime, runtimeFile);
      try {
        await client.health();
        if (runtime.workspace !== workspace) {
          throw new SidequestError(
            "CONFLICT",
            `A sideQuest daemon for ${runtime.workspace} is already registered for this workspace.`,
          );
        }
        return client;
      } catch (error) {
        if (error instanceof SidequestError && error.code === "CONFLICT") throw error;
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
  }

  throw new SidequestError("INVALID_STATE", "Timed out waiting for the sideQuest daemon to start.");
}
