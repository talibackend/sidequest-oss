import { promises as fs } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { ActionEnvelopeSchema } from "../shared/schema.js";
import type {
  Action,
  ActionResult,
  HealthResponse,
  OpenVisioHealth,
  ViewLinks,
  ViewSnapshot,
} from "../shared/schema.js";
import { ACTION_ERROR_HTTP } from "../shared/http-status.js";
import { SidequestError, toTypedError } from "../shared/errors.js";
import { newToken } from "../shared/ids.js";
import { buildAlertCounts, buildArcadeViewState, buildWaitWindow } from "../shared/view-model.js";
import {
  DISABLED_OPENVISIO,
  type CodebaseIntelligencePort,
  type IntelligencePort,
} from "../intelligence/port.js";
import { OpenVisioClient } from "../intelligence/openvisio-client.js";
import { OpenVisioAdapter } from "../intelligence/openvisio-adapter.js";
import { RecommendationService, type RecommendationOutcome } from "../recommend/service.js";
import { expireSupersededQuests } from "../domain/quest.js";
import { loadConfig } from "../intelligence/config.js";
import { ensurePrivateDir } from "../store/atomic.js";
import { JsonFileStore } from "../store/json-store.js";
import { acquireWorkspaceLock, removeRuntimeFile, writeRuntimeFile } from "../store/lock.js";
import { migratePersistedState } from "../store/migrations.js";
import { canonicalWorkspace, sidequestPaths } from "../store/paths.js";
import { applyAction, sweepExpiredQuests } from "./actions.js";
import { AuthState, isHostAllowed, isOriginAllowed } from "./auth.js";
import { CURRENT_PROTOCOL, CURRENT_SCHEMA, type RuntimeFile } from "./discovery.js";
import { EventHub } from "./events.js";
import { DaemonLogger } from "./logger.js";
import { createEmptyState, PersistedStateSchema, type PersistedState } from "./state.js";
import { VERSION } from "../version.js";

const BODY_LIMIT = 64 * 1024;
const MAX_CACHED_RESULTS = 25;

export interface DaemonOptions {
  workspace: string;
  home?: string;
  port?: number;
  version?: string;
  intelligence?: IntelligencePort;
  /** Optional prebuilt recommendation service; otherwise derived from intelligence. */
  recommendation?: RecommendationService;
  probeOnStart?: boolean;
  now?: () => Date;
}

export interface DaemonHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly token: string;
  readonly workspace: string;
  readonly runtime: RuntimeFile;
  health(): HealthResponse;
  snapshot(): ViewSnapshot;
  apply(envelope: unknown): Promise<ActionResult>;
  probeIntelligence(): Promise<OpenVisioHealth>;
  close(): Promise<void>;
}

function baseHeaders(): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  };
}

function sendJson(
  response: ServerResponse,
  status: number,
  value: unknown,
  extra: Record<string, string> = {},
): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    ...baseHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body).toString(),
    ...extra,
  });
  response.end(body);
}

function sendError(response: ServerResponse, status: number, code: string, message: string): void {
  sendJson(response, status, { ok: false, error: { code, message } });
}

async function readBody(request: IncomingMessage, limit = BODY_LIMIT): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) {
      throw new SidequestError("INVALID_INPUT", "Request body is too large.");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

class Daemon {
  private readonly paths;
  private readonly workspace: string;
  private readonly logger: DaemonLogger;
  private readonly store: JsonFileStore<PersistedState>;
  private readonly lock: Awaited<ReturnType<typeof acquireWorkspaceLock>>;
  private readonly auth: AuthState;
  private readonly events = new EventHub();
  private readonly server: Server;
  private readonly intelligence: IntelligencePort;
  private readonly recommendation: RecommendationService | undefined;
  private readonly now: () => Date;
  private state: PersistedState;
  private stateRecovered: boolean;
  private openvisio: OpenVisioHealth = { status: "unknown" };
  private persistenceDegraded = false;
  private probePromise: Promise<OpenVisioHealth> | null = null;
  private recommendationInFlight: Promise<void> | null = null;
  private closed = false;
  private readonly startedAtMs = Date.now();
  private portValue = 0;

  private constructor(
    options: DaemonOptions,
    paths: ReturnType<typeof sidequestPaths>,
    lock: Awaited<ReturnType<typeof acquireWorkspaceLock>>,
    state: PersistedState,
    stateRecovered: boolean,
    intelligence: IntelligencePort,
    recommendation: RecommendationService | undefined,
  ) {
    this.workspace = resolve(options.workspace);
    this.paths = paths;
    this.lock = lock;
    this.state = state;
    this.stateRecovered = stateRecovered;
    this.intelligence = intelligence;
    this.recommendation = recommendation;
    this.now = options.now ?? (() => new Date());
    this.logger = new DaemonLogger(paths.logFile);
    this.auth = new AuthState(newToken());
    this.store = new JsonFileStore<PersistedState>(
      join(paths.workspaceDir(this.workspace), "state.json"),
      PersistedStateSchema,
      createEmptyState,
      { migrate: migratePersistedState },
    );
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        const typed = toTypedError(error);
        if (!response.headersSent) {
          sendJson(response, 500, { ok: false, error: typed });
        } else {
          response.end();
        }
      });
    });
  }

  static async start(options: DaemonOptions): Promise<DaemonHandle> {
    if (!options.workspace) throw new SidequestError("INVALID_INPUT", "workspace is required.");
    const paths = sidequestPaths(options.home);
    const workspace = await canonicalWorkspace(options.workspace);
    await ensurePrivateDir(paths.home);
    const workspaceDir = paths.workspaceDir(workspace);
    await ensurePrivateDir(workspaceDir);
    const lock = await acquireWorkspaceLock(workspaceDir, workspace);

    try {
      const store = new JsonFileStore<PersistedState>(
        join(workspaceDir, "state.json"),
        PersistedStateSchema,
        createEmptyState,
        { migrate: migratePersistedState },
      );
      const loaded = await store.load();
      const state = loaded.data;
      if (loaded.recovered) {
        state.recoveredAt = new Date().toISOString();
        await store.save(state);
      }

      let intelligence: IntelligencePort = {
        async probe() {
          return { ...DISABLED_OPENVISIO, checkedAt: new Date().toISOString() };
        },
      };
      let recommendation = options.recommendation;
      if (options.intelligence) {
        intelligence = options.intelligence;
        if (!recommendation && isCodebaseIntelligencePort(options.intelligence)) {
          recommendation = new RecommendationService(options.intelligence);
        }
      } else {
        try {
          const config = await loadConfig(paths.configFile);
          if (config.openvisio && config.openvisio.transport !== "none") {
            const client = new OpenVisioClient(config.openvisio, options.version ?? VERSION);
            intelligence = client;
            recommendation =
              recommendation ?? new RecommendationService(new OpenVisioAdapter(client));
          }
        } catch {
          intelligence = {
            async probe() {
              return {
                status: "unavailable",
                checkedAt: new Date().toISOString(),
                error: {
                  code: "INTELLIGENCE_UNAVAILABLE",
                  message: "OpenVisio config is invalid or unreadable. See sidequest-mcp doctor.",
                },
              };
            },
          };
        }
      }

      const daemon = new Daemon(
        { ...options, workspace },
        paths,
        lock,
        state,
        loaded.recovered,
        intelligence,
        recommendation,
      );

      if (!options.intelligence) {
        const configured = await daemon.isOpenVisioConfigured(paths.configFile);
        if (!configured) {
          daemon.openvisio = { ...DISABLED_OPENVISIO, checkedAt: new Date().toISOString() };
        }
      }

      await daemon.listen(options.port ?? 0);
      const runtime = await daemon.publishRuntime(options.version ?? VERSION);
      daemon.runtime = runtime;

      if (options.probeOnStart !== false) {
        void daemon.probeIntelligence();
      }
      await daemon.logger.info("daemon.started", {
        port: daemon.portValue,
        recovered: loaded.recovered,
      });
      return daemon.createHandle(runtime);
    } catch (error) {
      await lock.release();
      throw error;
    }
  }

  private runtime!: RuntimeFile;

  private async isOpenVisioConfigured(configFile: string): Promise<boolean> {
    try {
      const config = await loadConfig(configFile);
      return Boolean(config.openvisio && config.openvisio.transport !== "none");
    } catch {
      return false;
    }
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      const onError = (error: Error): void => reject(error);
      this.server.once("error", onError);
      this.server.listen(port, "127.0.0.1", () => {
        this.server.off("error", onError);
        this.portValue = (this.server.address() as AddressInfo).port;
        resolvePromise();
      });
    });
  }

  private async publishRuntime(version: string): Promise<RuntimeFile> {
    const runtime: RuntimeFile = {
      pid: process.pid,
      port: this.portValue,
      token: this.auth.runtimeToken,
      startedAt: new Date().toISOString(),
      version,
      protocol: CURRENT_PROTOCOL,
      schemaVersion: CURRENT_SCHEMA,
      workspace: this.workspace,
      url: `http://127.0.0.1:${this.portValue}`,
    };
    await writeRuntimeFile(this.paths.runtimeFile(this.workspace), runtime);
    return runtime;
  }

  private createHandle(runtime: RuntimeFile): DaemonHandle {
    return {
      host: "127.0.0.1",
      port: this.portValue,
      url: `http://127.0.0.1:${this.portValue}`,
      token: this.auth.runtimeToken,
      workspace: this.workspace,
      runtime,
      health: () => this.health(),
      snapshot: () => this.snapshot(),
      apply: (envelope) => this.applyEnvelope(envelope),
      probeIntelligence: () => this.probeIntelligence(),
      close: () => this.close(),
    };
  }

  private health(): HealthResponse {
    return {
      status: this.persistenceDegraded ? "degraded" : "ok",
      version: this.runtime.version,
      protocol: CURRENT_PROTOCOL,
      workspace: this.workspace,
      pid: process.pid,
      uptimeMs: Date.now() - this.startedAtMs,
      seq: this.state.seq,
      checkedAt: new Date().toISOString(),
      state: this.stateRecovered ? "recovered" : "ok",
      openvisio: this.openvisio,
    };
  }

  private snapshot(): ViewSnapshot {
    const session = this.state.session;
    const alerts = this.state.alerts;
    return {
      seq: this.state.seq,
      session,
      wait: buildWaitWindow(session, this.now()),
      recommendationStatus: this.state.recommendationStatus,
      quests: this.state.quests,
      alerts,
      alertCounts: buildAlertCounts(alerts),
      preferences: this.state.preferences,
      arcade: buildArcadeViewState(session, alerts),
      health: {
        daemon: this.persistenceDegraded ? "degraded" : "ok",
        openvisio: this.openvisio.status,
        state: this.stateRecovered ? "recovered" : "ok",
      },
    };
  }

  private async persist(): Promise<void> {
    try {
      await this.store.save(this.state);
      this.persistenceDegraded = false;
    } catch (error) {
      this.persistenceDegraded = true;
      await this.logger.error("state.save_failed", { code: toTypedError(error).code });
    }
  }

  /** Lazily expire recommended quests whose TTL has passed. */
  private async sweepExpired(): Promise<void> {
    const swept = sweepExpiredQuests(this.state, this.now());
    if (!swept.changed) return;
    this.state = { ...swept.state, seq: this.state.seq + 1 };
    await this.persist();
    this.events.broadcast("snapshot", this.snapshot());
  }

  async probeIntelligence(): Promise<OpenVisioHealth> {
    if (this.probePromise) return this.probePromise;
    this.probePromise = (async () => {
      const result = await this.intelligence.probe();
      this.openvisio = result;
      this.events.broadcast("snapshot", this.snapshot());
      await this.logger.info("openvisio.probe", { status: result.status });
      return result;
    })().finally(() => {
      this.probePromise = null;
    });
    return this.probePromise;
  }

  async applyEnvelope(input: unknown): Promise<ActionResult> {
    const parsed = ActionEnvelopeSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        seq: this.state.seq,
        error: {
          code: "INVALID_INPUT",
          message: "Action envelope is invalid.",
          details: { issues: parsed.error.issues.length },
        },
      };
    }
    const envelope = parsed.data;
    await this.sweepExpired();

    const prior = this.state.requestResults[envelope.requestId];
    if (prior) return prior;

    if (envelope.expectedSeq !== undefined && envelope.expectedSeq !== this.state.seq) {
      return {
        ok: false,
        requestId: envelope.requestId,
        seq: this.state.seq,
        error: {
          code: "CONFLICT",
          message: "The snapshot is stale. Refresh before retrying.",
          details: { expectedSeq: envelope.expectedSeq, currentSeq: this.state.seq },
        },
      };
    }

    if (envelope.action.type === "recommend") {
      return this.applyRecommend(envelope.requestId, envelope.action.input);
    }

    try {
      const applied = applyAction(this.state, envelope.action, this.now());
      if (applied.changed) {
        this.state = { ...applied.state, seq: this.state.seq + 1 };
      } else {
        this.state = applied.state;
      }
      const snapshot = this.snapshot();
      const success: ActionResult = {
        ok: true,
        requestId: envelope.requestId,
        seq: this.state.seq,
        summary: applied.summary,
        snapshot,
      };
      this.state = {
        ...this.state,
        requestResults: this.cacheResult(envelope.requestId, success),
      };
      await this.persist();
      this.events.broadcast("action-result", success);
      this.events.broadcast("snapshot", this.snapshot());
      this.maybeAutoRecommend(envelope.action, applied.sessionStarted === true);
      return success;
    } catch (error) {
      const typed = toTypedError(error);
      const failure: ActionResult = {
        ok: false,
        requestId: envelope.requestId,
        seq: this.state.seq,
        error: typed,
      };
      this.state = {
        ...this.state,
        requestResults: this.cacheResult(envelope.requestId, failure),
      };
      await this.persist();
      return failure;
    }
  }

  /**
   * Recommendations are a daemon concern now, so hooks and watchers get the
   * same behavior as the MCP tools. Generation is detached from the action
   * response; the snapshot reports pending/ready/error.
   */
  private maybeAutoRecommend(action: Action, sessionStarted: boolean): void {
    if (!this.recommendation || !this.state.session) return;
    if (!this.state.preferences.autoRecommend) return;

    let force = false;
    if (action.type === "ensure_wait") {
      force = action.input.recommend === true;
      if (!sessionStarted && !force && this.state.session.status !== "waiting_for_human") return;
    } else if (action.type === "update_wait") {
      if (this.state.session.status !== "waiting_for_human") return;
      force = true;
    } else {
      return;
    }

    if (!force && this.state.recommendationStatus === "ready") return;
    if (this.recommendationInFlight) return;

    // Mark the pass as pending before generation starts, so a client that
    // reads the snapshot after a hook signal can tell old quests from the new
    // pass and wait instead of announcing stale results.
    if (this.state.recommendationStatus !== "pending") {
      this.state = {
        ...this.state,
        recommendationStatus: "pending",
        seq: this.state.seq + 1,
      };
      this.events.broadcast("snapshot", this.snapshot());
    }

    const requestId = `auto-${newToken(8)}`;
    this.recommendationInFlight = this.applyRecommend(requestId, { refresh: force })
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.recommendationInFlight = null;
      });
  }

  private async applyRecommend(
    requestId: string,
    input: { refresh?: boolean; limit?: number },
  ): Promise<ActionResult> {
    const session = this.state.session;
    if (!session) {
      return {
        ok: false,
        requestId,
        seq: this.state.seq,
        error: { code: "SESSION_NOT_FOUND", message: "No active wait session." },
      };
    }
    if (!this.recommendation) {
      return {
        ok: false,
        requestId,
        seq: this.state.seq,
        error: {
          code: "INTELLIGENCE_UNAVAILABLE",
          message:
            "OpenVisio is not configured. Add an openvisio entry to ~/.sidequest/config.json.",
        },
      };
    }

    if (input.refresh) {
      this.recommendation.invalidate(session.workspace);
    }

    try {
      const outcome = await this.recommendation.recommend({
        session,
        preferences: this.state.preferences,
        recentQuests: this.state.quests,
        now: this.now(),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      });
      const keepIds = new Set(outcome.quests.map((quest) => quest.id));
      const superseded = expireSupersededQuests(this.state.quests, session.id, keepIds);
      const existingIds = new Set(superseded.quests.map((quest) => quest.id));
      const additions = outcome.quests.filter((quest) => !existingIds.has(quest.id));
      const quests = [...superseded.quests, ...additions].slice(0, 200);
      this.state = {
        ...this.state,
        quests,
        recommendationStatus: outcome.quests.length > 0 ? "ready" : "idle",
        seq: this.state.seq + 1,
      };
      const snapshot = this.snapshot();
      const success: ActionResult = {
        ok: true,
        requestId,
        seq: this.state.seq,
        summary: recommendationSummary(outcome),
        snapshot,
      };
      this.state = {
        ...this.state,
        requestResults: this.cacheResult(requestId, success),
      };
      await this.persist();
      this.events.broadcast("action-result", success);
      this.events.broadcast("snapshot", this.snapshot());
      return success;
    } catch (error) {
      const typed = toTypedError(error);
      const failure: ActionResult = {
        ok: false,
        requestId,
        seq: this.state.seq + 1,
        error: typed,
      };
      this.state = {
        ...this.state,
        recommendationStatus: "error",
        seq: this.state.seq + 1,
        requestResults: this.cacheResult(requestId, failure),
      };
      await this.persist();
      this.events.broadcast("snapshot", this.snapshot());
      return failure;
    }
  }

  private cacheResult(requestId: string, result: ActionResult): Record<string, ActionResult> {
    const cached = { ...this.state.requestResults, [requestId]: result };
    const keys = Object.keys(cached);
    if (keys.length > MAX_CACHED_RESULTS) {
      for (const key of keys.slice(0, keys.length - MAX_CACHED_RESULTS)) {
        delete cached[key];
      }
    }
    return cached;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.closed) {
      sendError(response, 503, "INVALID_STATE", "Daemon is shutting down.");
      return;
    }
    const port = this.portValue;
    if (!isHostAllowed(request.headers.host, port)) {
      sendError(response, 400, "INVALID_INPUT", "Unexpected Host header.");
      return;
    }
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    const method = request.method ?? "GET";

    if (method === "POST" && !isOriginAllowed(request.headers.origin, port)) {
      sendError(response, 403, "AUTH_REQUIRED", "Unexpected Origin header.");
      return;
    }

    if (url.pathname === "/auth" && method === "GET") {
      this.handleAuthExchange(url, response);
      return;
    }

    if (
      url.pathname.startsWith("/api/") ||
      url.pathname === "/" ||
      url.pathname === "/arcade" ||
      url.pathname.startsWith("/assets/")
    ) {
      if (!this.auth.authenticate(request)) {
        sendError(response, 401, "AUTH_REQUIRED", "Authentication required.");
        return;
      }
    }

    if (url.pathname === "/api/health" && method === "GET") {
      sendJson(response, 200, { ok: true, health: this.health() });
      return;
    }

    if (url.pathname === "/api/snapshot" && method === "GET") {
      await this.sweepExpired();
      const sinceParam = url.searchParams.get("since");
      const since = sinceParam === null || sinceParam === "" ? Number.NaN : Number(sinceParam);
      if (Number.isInteger(since) && since === this.state.seq) {
        sendJson(response, 200, { ok: true, unchanged: true, seq: this.state.seq });
      } else {
        sendJson(response, 200, { ok: true, snapshot: this.snapshot() });
      }
      return;
    }

    if (url.pathname === "/api/events" && method === "GET") {
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Referrer-Policy", "no-referrer");
      this.events.add(response, this.snapshot());
      return;
    }

    if (url.pathname === "/api/actions" && method === "POST") {
      let body: string;
      try {
        body = await readBody(request);
      } catch (error) {
        const typed = toTypedError(error);
        sendJson(response, 400, { ok: false, error: typed });
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        sendError(response, 400, "INVALID_INPUT", "Request body must be JSON.");
        return;
      }
      const result = await this.applyEnvelope(json);
      const status = result.ok ? 200 : (ACTION_ERROR_HTTP[result.error.code] ?? 400);
      sendJson(response, status, result);
      return;
    }

    if (url.pathname === "/api/views/links" && method === "GET") {
      const links: ViewLinks = {
        tui: { command: "sidequest-mcp tui" },
        web: { command: "sidequest-mcp web", url: `http://127.0.0.1:${port}/` },
        arcade: { command: "sidequest-mcp web", path: "/arcade" },
      };
      sendJson(response, 200, { ok: true, links });
      return;
    }

    if (url.pathname === "/api/web/session" && method === "POST") {
      const session = this.auth.createWebSession(port);
      sendJson(response, 200, { ok: true, url: session.url, expiresAt: session.expiresAt });
      return;
    }

    if (url.pathname === "/api/intelligence/probe" && method === "POST") {
      const health = await this.probeIntelligence();
      sendJson(response, 200, { ok: true, openvisio: health });
      return;
    }

    if ((url.pathname === "/" || url.pathname === "/arcade") && method === "GET") {
      await this.serveAsset(response, "index.html", "text/html; charset=utf-8", true);
      return;
    }

    if (url.pathname.startsWith("/assets/") && method === "GET") {
      const name = url.pathname.slice("/assets/".length);
      const type = ASSET_TYPES[name];
      if (!type) {
        sendError(response, 404, "INVALID_INPUT", "Asset not found.");
        return;
      }
      await this.serveAsset(response, name, type, false);
      return;
    }

    sendError(response, 404, "INVALID_INPUT", "Route not found.");
  }

  private handleAuthExchange(url: URL, response: ServerResponse): void {
    const token = url.searchParams.get("token") ?? "";
    const cookie = this.auth.exchange(token);
    if (!cookie) {
      sendError(response, 401, "AUTH_REQUIRED", "Web authentication token is invalid or expired.");
      return;
    }
    response.writeHead(303, {
      ...baseHeaders(),
      "Set-Cookie": `sq_session=${encodeURIComponent(cookie)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`,
      Location: "/",
      "Cache-Control": "no-store",
    });
    response.end();
  }

  private async serveAsset(
    response: ServerResponse,
    name: string,
    contentType: string,
    html: boolean,
  ): Promise<void> {
    try {
      const body = await fs.readFile(new URL(`../web/assets/${name}`, import.meta.url));
      response.writeHead(200, {
        ...baseHeaders(),
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "Content-Length": body.length.toString(),
        ...(html
          ? {
              "Content-Security-Policy":
                "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            }
          : {}),
      });
      response.end(body);
    } catch {
      sendError(response, 500, "INVALID_STATE", "Web asset is unavailable.");
    }
  }

  private async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.events.close();
    await new Promise<void>((resolvePromise) => {
      this.server.close(() => resolvePromise());
      setTimeout(resolvePromise, 1000).unref();
    });
    const intelligence = this.intelligence as IntelligencePort & {
      close?: () => Promise<void> | void;
    };
    if (typeof intelligence.close === "function") {
      try {
        await intelligence.close();
      } catch {
        // Intel process teardown must not block daemon shutdown.
      }
    }
    await removeRuntimeFile(this.paths.runtimeFile(this.workspace), process.pid);
    await this.lock.release();
    await this.logger.info("daemon.stopped");
  }
}

function isCodebaseIntelligencePort(value: IntelligencePort): value is CodebaseIntelligencePort {
  const candidate = value as Partial<CodebaseIntelligencePort>;
  return typeof candidate.hotspots === "function" && typeof candidate.context === "function";
}

function recommendationSummary(outcome: RecommendationOutcome): string {
  const bits = [`Recommended ${outcome.quests.length} quest(s).`];
  if (outcome.filteredCount > 0) bits.push(`${outcome.filteredCount} filtered for safety.`);
  if (outcome.partial) bits.push("Some intelligence tools were unavailable.");
  if (outcome.stale) bits.push("Using cached intelligence.");
  return bits.join(" ");
}

const ASSET_TYPES: Record<string, string> = {
  "app.js": "text/javascript; charset=utf-8",
  "styles.css": "text/css; charset=utf-8",
  "games/arcade.js": "text/javascript; charset=utf-8",
  "games/rng.js": "text/javascript; charset=utf-8",
  "games/snake.js": "text/javascript; charset=utf-8",
  "games/game2048.js": "text/javascript; charset=utf-8",
  "games/tetris.js": "text/javascript; charset=utf-8",
  "games/pong.js": "text/javascript; charset=utf-8",
  "games/breakout.js": "text/javascript; charset=utf-8",
  "games/tictactoe.js": "text/javascript; charset=utf-8",
};

export async function startDaemon(options: DaemonOptions): Promise<DaemonHandle> {
  return Daemon.start(options);
}
