import { isAbsolute, relative, resolve, sep } from "node:path";
import { SidequestError } from "../shared/errors.js";
import type { AgentStatus, Session, WaitWindow } from "../shared/schema.js";

/** An inactive session is surfaced as stale; it is never ended silently. */
export const DEFAULT_STALE_AFTER_MS = 30 * 60_000;

const TERMINAL_STATUSES: ReadonlySet<AgentStatus> = new Set(["completed", "failed"]);

const ALLOWED_STATUS_TRANSITIONS: Readonly<Record<AgentStatus, readonly AgentStatus[]>> = {
  working: ["waiting_for_human", "completed", "failed", "unknown"],
  waiting_for_human: ["working", "completed", "failed"],
  unknown: ["working", "waiting_for_human", "completed", "failed"],
  completed: [],
  failed: [],
};

export function isTerminalAgentStatus(status: AgentStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function canTransitionAgentStatus(from: AgentStatus, to: AgentStatus): boolean {
  if (from === to) return true;
  return ALLOWED_STATUS_TRANSITIONS[from].includes(to);
}

export function assertAgentStatusTransition(from: AgentStatus, to: AgentStatus): void {
  if (!canTransitionAgentStatus(from, to)) {
    throw new SidequestError(
      "INVALID_STATE",
      `Agent status cannot move from ${from} to ${to}. Start a new session instead.`,
      { from, to },
    );
  }
}

/**
 * A wait window is always derived from explicit host input. Elapsed time is
 * always available; remaining time is null when no estimate was supplied.
 */
export function deriveWaitWindow(
  session: Session,
  now: Date,
  staleAfterMs: number = DEFAULT_STALE_AFTER_MS,
): WaitWindow {
  const startedAt = Date.parse(session.startedAt);
  const lastActivityAt = Date.parse(session.lastActivityAt);
  const elapsedMs = Number.isFinite(startedAt) ? Math.max(0, now.getTime() - startedAt) : 0;
  const idleMs = Number.isFinite(lastActivityAt) ? now.getTime() - lastActivityAt : 0;
  const remainingMinutes =
    session.expectedMinutes === undefined
      ? null
      : Math.max(0, session.expectedMinutes - elapsedMs / 60_000);
  return {
    elapsedMinutes: round(elapsedMs / 60_000),
    remainingMinutes: remainingMinutes === null ? null : round(remainingMinutes),
    stale: idleMs >= staleAfterMs,
  };
}

export function isSessionStale(
  session: Session,
  now: Date,
  staleAfterMs: number = DEFAULT_STALE_AFTER_MS,
): boolean {
  return deriveWaitWindow(session, now, staleAfterMs).stale;
}

/**
 * Normalize agent-owned files to workspace-relative POSIX paths. Files outside
 * the workspace are rejected rather than silently widened into a conflict.
 */
export function normalizeFilesInFlight(workspace: string, files: readonly string[]): string[] {
  return files.map((file) => {
    const absolute = isAbsolute(file) ? resolve(file) : resolve(workspace, file);
    const rel = relative(workspace, absolute);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
      throw new SidequestError("INVALID_INPUT", "filesInFlight must stay inside the workspace.", {
        file,
      });
    }
    return rel.split(sep).join("/");
  });
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
