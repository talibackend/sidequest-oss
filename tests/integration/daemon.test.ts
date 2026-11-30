import { promises as fs } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonClient, ensureDaemon } from "../../src/daemon/client.js";
import type { RuntimeFile } from "../../src/daemon/discovery.js";
import { startDaemon, type DaemonHandle } from "../../src/daemon/server.js";
import { SidequestError } from "../../src/shared/errors.js";
import { workspaceHash } from "../../src/store/paths.js";
import { createTempWorkspace } from "../helpers/temp-fs.js";
import { FakeOpenVisio } from "../helpers/fake-openvisio.js";
import { startTestDaemon, type TestDaemon } from "../helpers/test-daemon.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function daemonFixture(): Promise<TestDaemon> {
  const fixture = await startTestDaemon();
  cleanups.push(fixture.cleanup);
  return fixture;
}

function auth(daemon: DaemonHandle): Record<string, string> {
  return { Authorization: `Bearer ${daemon.token}` };
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe("daemon local API", () => {
  it("requires authentication for health and snapshots", async () => {
    const { daemon } = await daemonFixture();
    const health = await fetch(`${daemon.url}/api/health`);
    expect(health.status).toBe(401);
    const body = await json<{ error: { code: string } }>(health);
    expect(body.error.code).toBe("AUTH_REQUIRED");

    const snapshot = await fetch(`${daemon.url}/api/snapshot`);
    expect(snapshot.status).toBe(401);

    const authorized = await fetch(`${daemon.url}/api/health`, { headers: auth(daemon) });
    expect(authorized.status).toBe(200);
    const healthBody = await json<{ ok: boolean; health: { workspace: string; state: string } }>(
      authorized,
    );
    expect(healthBody.ok).toBe(true);
    expect(healthBody.health.workspace).toBe(daemon.workspace);
    expect(healthBody.health.state).toBe("ok");
  });

  it("returns a full snapshot when no since value is supplied", async () => {
    const { daemon } = await daemonFixture();
    const response = await fetch(`${daemon.url}/api/snapshot`, { headers: auth(daemon) });
    expect(response.status).toBe(200);
    const body = await json<{ snapshot?: { seq: number } }>(response);
    expect(body.snapshot?.seq).toBe(0);
  });

  it("rejects unexpected Host headers and binds localhost", async () => {
    const { daemon } = await daemonFixture();
    expect(daemon.runtime.url.startsWith("http://127.0.0.1:")).toBe(true);
    const status = await new Promise<number>((resolvePromise, reject) => {
      const request = httpRequest(
        {
          hostname: "127.0.0.1",
          port: daemon.port,
          path: "/api/health",
          headers: { Host: "evil.test", Authorization: `Bearer ${daemon.token}` },
        },
        (response) => {
          response.resume();
          resolvePromise(response.statusCode ?? 0);
        },
      );
      request.on("error", reject);
      request.end();
    });
    expect(status).toBe(400);
  });

  it("applies actions with sequence and requestId idempotency", async () => {
    const { daemon } = await daemonFixture();
    const started = await daemon.apply({
      requestId: "req-start",
      action: {
        type: "start_wait",
        input: { workspace: daemon.workspace, filesInFlight: ["src/a.ts"] },
      },
    });
    expect(started.ok).toBe(true);
    expect(started.seq).toBe(1);

    const updated = await daemon.apply({
      requestId: "req-update",
      action: { type: "update_wait", patch: { status: "waiting_for_human" } },
    });
    expect(updated.ok).toBe(true);
    expect(updated.seq).toBe(2);

    const replay = await daemon.apply({
      requestId: "req-start",
      action: { type: "end_wait" },
    });
    expect(replay.ok).toBe(true);
    expect(replay.seq).toBe(1);
    expect(replay.requestId).toBe("req-start");
    if (replay.ok) {
      expect(replay.snapshot.session?.status).toBe("working");
    }
    expect(daemon.snapshot().seq).toBe(2);

    const stale = await daemon.apply({
      requestId: "req-stale",
      expectedSeq: 0,
      action: { type: "end_wait" },
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("CONFLICT");
  });

  it("reports typed failures without applying state", async () => {
    const { daemon } = await daemonFixture();
    const noSession = await daemon.apply({ requestId: "req-1", action: { type: "end_wait" } });
    expect(noSession.ok).toBe(false);
    if (!noSession.ok) expect(noSession.error.code).toBe("SESSION_NOT_FOUND");

    const invalid = await daemon.apply({
      requestId: "req-2",
      action: { type: "recommend", input: {} },
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("SESSION_NOT_FOUND");

    const malformed = await daemon.apply({ requestId: "req-3", action: { type: "nope" } });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error.code).toBe("INVALID_INPUT");
    expect(daemon.snapshot().seq).toBe(0);
  });

  it("probes OpenVisio through the daemon and exposes only normalized health", async () => {
    const { daemon } = await daemonFixture();
    const probe = await fetch(`${daemon.url}/api/intelligence/probe`, {
      method: "POST",
      headers: auth(daemon),
    });
    expect(probe.status).toBe(200);
    const body = await json<{ openvisio: { status: string; toolCount: number } }>(probe);
    expect(body.openvisio.status).toBe("ok");
    expect(body.openvisio.toolCount).toBe(9);
    expect(JSON.stringify(body)).not.toContain("token");
  });

  it("streams snapshots and action results over SSE", async () => {
    const { daemon } = await daemonFixture();
    const controller = new AbortController();
    cleanups.push(async () => controller.abort());
    const response = await fetch(`${daemon.url}/api/events`, {
      headers: auth(daemon),
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    expect(reader).toBeTruthy();
    const decoder = new TextDecoder();
    let buffer = "";

    const nextEvent = async (): Promise<{ event: string; data: unknown }> => {
      for (;;) {
        const index = buffer.indexOf("\n\n");
        if (index !== -1) {
          const frame = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          let event = "message";
          const data: string[] = [];
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            if (line.startsWith("data:")) data.push(line.slice(5).trim());
          }
          if (data.length === 0) continue;
          return { event, data: JSON.parse(data.join("\n")) };
        }
        const chunk = await reader?.read();
        if (!chunk || chunk.done) throw new Error("SSE stream ended");
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    };

    const initial = await nextEvent();
    expect(initial.event).toBe("snapshot");
    expect((initial.data as { seq: number }).seq).toBe(0);

    await daemon.apply({
      requestId: "req-sse",
      action: { type: "start_wait", input: { workspace: daemon.workspace, filesInFlight: [] } },
    });

    let resultEvent = await nextEvent();
    while (resultEvent.event !== "action-result") resultEvent = await nextEvent();
    expect((resultEvent.data as { requestId: string }).requestId).toBe("req-sse");
    const snapshot = await nextEvent();
    expect(snapshot.event).toBe("snapshot");
    expect((snapshot.data as { session: { id: string } | null }).session).not.toBeNull();
    await reader?.cancel();
  });

  it("rejects unauthenticated web access and exchanges a one-time token", async () => {
    const { daemon } = await daemonFixture();
    const page = await fetch(`${daemon.url}/`);
    expect(page.status).toBe(401);
    expect(await page.text()).not.toContain("Wait time, used well.");

    const sessionResponse = await fetch(`${daemon.url}/api/web/session`, {
      method: "POST",
      headers: auth(daemon),
    });
    expect(sessionResponse.status).toBe(200);
    const session = await json<{ url: string }>(sessionResponse);
    expect(session.url).toContain("/auth?token=");

    const exchange = await fetch(session.url, { redirect: "manual" });
    expect(exchange.status).toBe(303);
    expect(exchange.headers.get("location")).toBe("/");
    const setCookie = exchange.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookie = setCookie.split(";")[0] ?? "";
    expect(cookie).toContain("sq_session=");

    const authenticatedPage = await fetch(`${daemon.url}/`, {
      headers: { Cookie: cookie },
    });
    expect(authenticatedPage.status).toBe(200);
    const html = await authenticatedPage.text();
    expect(html).toContain("sideQuest");
    expect(authenticatedPage.headers.get("content-security-policy")).toContain(
      "default-src 'self'",
    );

    const replay = await fetch(session.url, { redirect: "manual" });
    expect(replay.status).toBe(401);

    const badOrigin = await fetch(`${daemon.url}/api/actions`, {
      method: "POST",
      headers: { ...auth(daemon), "Content-Type": "application/json", Origin: "http://evil.test" },
      body: JSON.stringify({ requestId: "req-origin", action: { type: "end_wait" } }),
    });
    expect(badOrigin.status).toBe(403);
  });

  it("recovers from corrupt state without crashing", async () => {
    const temp = await createTempWorkspace();
    const intelligence = new FakeOpenVisio();
    let daemon = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence,
      probeOnStart: false,
    });
    cleanups.push(async () => temp.cleanup());
    await daemon.apply({
      requestId: "req-state",
      action: { type: "start_wait", input: { workspace: temp.workspace, filesInFlight: [] } },
    });
    expect(daemon.snapshot().seq).toBe(1);
    await daemon.close();

    const statePath = join(temp.home, "workspaces", workspaceHash(temp.workspace), "state.json");
    await fs.writeFile(statePath, "{corrupt", "utf8");

    daemon = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence,
      probeOnStart: false,
    });
    cleanups.push(daemon.close);
    const health = daemon.health();
    expect(health.state).toBe("recovered");
    expect(daemon.snapshot().seq).toBe(0);
    const files = await fs.readdir(join(temp.home, "workspaces", workspaceHash(temp.workspace)));
    expect(files.some((file) => file.startsWith("state.json.corrupt-"))).toBe(true);
  });

  it("refuses a second daemon for the same workspace", async () => {
    const { daemon, temp } = await daemonFixture();
    await expect(
      startDaemon({
        home: temp.home,
        workspace: temp.workspace,
        intelligence: new FakeOpenVisio(),
        probeOnStart: false,
      }),
    ).rejects.toBeInstanceOf(SidequestError);
    expect(daemon.snapshot().seq).toBe(0);
  });

  it("allows one daemon per workspace and several workspaces per home", async () => {
    const temp = await createTempWorkspace();
    const secondWorkspace = join(temp.root, "workspace-2");
    await fs.mkdir(secondWorkspace, { recursive: true });
    const first = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    cleanups.push(async () => temp.cleanup());
    const second = await startDaemon({
      home: temp.home,
      workspace: secondWorkspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    cleanups.push(second.close);
    expect(first.workspace).toBe(temp.workspace);
    expect(second.workspace).toBe(secondWorkspace);
    expect(first.port).not.toBe(second.port);

    const firstRuntime = join(
      temp.home,
      "workspaces",
      workspaceHash(first.workspace),
      "runtime.json",
    );
    const secondRuntime = join(
      temp.home,
      "workspaces",
      workspaceHash(second.workspace),
      "runtime.json",
    );
    await expect(fs.access(firstRuntime)).resolves.toBeUndefined();
    await expect(fs.access(secondRuntime)).resolves.toBeUndefined();

    const firstClient = await ensureDaemon({ home: temp.home, workspace: first.workspace });
    const secondClient = await ensureDaemon({ home: temp.home, workspace: second.workspace });
    expect(firstClient.runtime.pid).toBe(first.runtime.pid);
    expect(secondClient.runtime.pid).toBe(second.runtime.pid);

    await first.close();
    await expect(fs.access(firstRuntime)).rejects.toThrow();
    await expect(fs.access(secondRuntime)).resolves.toBeUndefined();
  });

  it("removes its runtime file on close and tolerates a stale file", async () => {
    const temp = await createTempWorkspace();
    const daemon = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    cleanups.push(async () => temp.cleanup());
    const runtimePath = join(
      temp.home,
      "workspaces",
      workspaceHash(temp.workspace),
      "runtime.json",
    );
    const runtime = JSON.parse(await fs.readFile(runtimePath, "utf8")) as {
      pid: number;
      port: number;
      token: string;
    };
    expect(runtime.port).toBe(daemon.port);
    await daemon.close();
    await expect(fs.access(runtimePath)).rejects.toThrow();

    await fs.writeFile(
      runtimePath,
      JSON.stringify({
        pid: 2_147_483_647,
        port: 9,
        token: "stale-token-value",
        startedAt: new Date().toISOString(),
        version: "0.1.0",
        protocol: 1,
        schemaVersion: 1,
        workspace: temp.workspace,
        url: "http://127.0.0.1:9",
      }),
      "utf8",
    );
    const restarted = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    cleanups.push(restarted.close);
    expect(restarted.port).not.toBe(9);
    const runtimeAfter = JSON.parse(await fs.readFile(runtimePath, "utf8")) as { pid: number };
    expect(runtimeAfter.pid).toBe(process.pid);
  });

  it("re-resolves the runtime file after a daemon restart or token rotation", async () => {
    const temp = await createTempWorkspace();
    cleanups.push(async () => temp.cleanup());
    const first = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    const runtimePath = join(
      temp.home,
      "workspaces",
      workspaceHash(first.workspace),
      "runtime.json",
    );
    const staleClient = new DaemonClient(first.runtime, runtimePath);
    expect((await staleClient.health()).status).toBe("ok");

    await first.close();
    const second = await startDaemon({
      home: temp.home,
      workspace: temp.workspace,
      intelligence: new FakeOpenVisio(),
      probeOnStart: false,
    });
    cleanups.push(second.close);

    expect((await staleClient.health()).status).toBe("ok");
    expect(staleClient.runtime.port).toBe(second.port);

    const good = JSON.parse(await fs.readFile(runtimePath, "utf8")) as RuntimeFile;
    const rotated = { ...good, token: "stale-token-value" };
    await fs.writeFile(runtimePath, JSON.stringify(rotated), "utf8");
    const rotatedClient = new DaemonClient(rotated, runtimePath);
    await fs.writeFile(runtimePath, JSON.stringify(good), "utf8");

    expect((await rotatedClient.health()).status).toBe("ok");
    expect(rotatedClient.runtime.token).toBe(good.token);
  });
});
