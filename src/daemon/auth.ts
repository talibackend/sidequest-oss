import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { newToken } from "../shared/ids.js";

export interface WebSession {
  token: string;
  url: string;
  expiresAt: string;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) result[key] = decodeURIComponent(value);
  }
  return result;
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
}

export function isHostAllowed(host: string | undefined, port: number): boolean {
  if (!host) return false;
  return allowedHosts(port).has(host.toLowerCase());
}

export function isOriginAllowed(origin: string | undefined, port: number): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.port === String(port) &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1")
    );
  } catch {
    return false;
  }
}

/**
 * Owns the runtime bearer token, browser session cookies, and short-lived
 * one-time web exchange tokens.
 */
const WEB_EXCHANGE_TTL_MS = 10 * 60_000;

export class AuthState {
  readonly runtimeToken: string;
  private readonly cookies = new Set<string>();
  private readonly oneTime = new Map<string, number>();

  constructor(runtimeToken: string = newToken()) {
    this.runtimeToken = runtimeToken;
  }

  authenticate(request: IncomingMessage): boolean {
    const authorization = request.headers.authorization ?? "";
    const expected = `Bearer ${this.runtimeToken}`;
    if (constantTimeEqual(authorization, expected)) return true;
    const cookie = parseCookies(request.headers.cookie)["sq_session"];
    return Boolean(cookie && this.cookies.has(cookie));
  }

  createWebSession(port: number): WebSession {
    const token = newToken();
    const expires = Date.now() + WEB_EXCHANGE_TTL_MS;
    this.oneTime.set(token, expires);
    return {
      token,
      url: `http://127.0.0.1:${port}/auth?token=${encodeURIComponent(token)}`,
      expiresAt: new Date(expires).toISOString(),
    };
  }

  exchange(token: string): string | null {
    const expires = this.oneTime.get(token);
    if (!expires) return null;
    this.oneTime.delete(token);
    if (expires < Date.now()) return null;
    const cookie = newToken();
    this.cookies.add(cookie);
    return cookie;
  }

  pruneExpired(now = Date.now()): void {
    for (const [token, expires] of this.oneTime) {
      if (expires < now) this.oneTime.delete(token);
    }
  }
}
