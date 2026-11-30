import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { startTestDaemon, type TestDaemon } from "../helpers/test-daemon.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function fixture(): Promise<TestDaemon> {
  const fixture = await startTestDaemon();
  cleanups.push(() => fixture.cleanup());
  return fixture;
}

function auth(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function rawStatus(url: string, host: string, token: string): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const req = request(
      url,
      { headers: { Host: host, Authorization: `Bearer ${token}` } },
      (response) => {
        response.resume();
        response.on("end", () => resolvePromise(response.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("web server", () => {
  it("rejects unauthenticated access with 401 and no state", async () => {
    const { daemon } = await fixture();
    for (const path of ["/", "/arcade", "/api/snapshot", "/assets/app.js"]) {
      const response = await fetch(`${daemon.url}${path}`);
      expect(response.status).toBe(401);
      const body = await response.text();
      expect(body).not.toContain("workspace");
    }
  });

  it("serves the shell with a strict CSP and local-only assets", async () => {
    const { daemon } = await fixture();
    const response = await fetch(`${daemon.url}/`, { headers: auth(daemon.token) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    const html = await response.text();
    expect(html).toContain("Quests");
    expect(html).toContain("Arcade");
    expect(html).not.toMatch(/https?:\/\//);

    const arcade = await fetch(`${daemon.url}/arcade`, { headers: auth(daemon.token) });
    expect(arcade.status).toBe(200);
  });

  it("serves the game modules and rejects unknown assets", async () => {
    const { daemon } = await fixture();
    for (const asset of [
      "games/snake.js",
      "games/game2048.js",
      "games/tetris.js",
      "games/pong.js",
      "games/breakout.js",
      "games/tictactoe.js",
      "games/arcade.js",
      "app.js",
    ]) {
      const response = await fetch(`${daemon.url}/assets/${asset}`, {
        headers: auth(daemon.token),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("javascript");
    }
    const missing = await fetch(`${daemon.url}/assets/../../etc/passwd`, {
      headers: auth(daemon.token),
    });
    expect(missing.status).toBeGreaterThanOrEqual(400);
  });

  it("exchanges a one-time token for an HttpOnly, SameSite=Strict cookie", async () => {
    const { daemon } = await fixture();
    const sessionResponse = await fetch(`${daemon.url}/api/web/session`, {
      method: "POST",
      headers: auth(daemon.token),
    });
    expect(sessionResponse.status).toBe(200);
    const session = (await sessionResponse.json()) as { url: string };
    const token = new URL(session.url).searchParams.get("token");
    expect(token).toBeTruthy();

    const exchange = await fetch(`${daemon.url}/auth?token=${token}`, { redirect: "manual" });
    expect(exchange.status).toBe(303);
    const setCookie = exchange.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookie = setCookie.split(";")[0] ?? "";

    const shell = await fetch(`${daemon.url}/`, { headers: { Cookie: cookie } });
    expect(shell.status).toBe(200);

    const replay = await fetch(`${daemon.url}/auth?token=${token}`, { redirect: "manual" });
    expect(replay.status).toBe(401);
  });

  it("rejects unexpected Host and Origin headers", async () => {
    const { daemon } = await fixture();
    const badHost = await rawStatus(`${daemon.url}/api/snapshot`, "evil.example", daemon.token);
    expect(badHost).toBe(400);

    const badOrigin = await fetch(`${daemon.url}/api/actions`, {
      method: "POST",
      headers: {
        ...auth(daemon.token),
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ requestId: "x", action: { type: "end_wait" } }),
    });
    expect(badOrigin.status).toBe(403);
  });

  it("reports an unauthenticated health endpoint only with the runtime token", async () => {
    const { daemon } = await fixture();
    const response = await fetch(`${daemon.url}/api/health`, { headers: auth(daemon.token) });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { health: { workspace: string } };
    expect(body.health.workspace).toBe(daemon.workspace);
  });
});
