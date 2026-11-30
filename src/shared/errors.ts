/**
 * Typed error codes shared by the daemon, MCP adapter, TUI, and web view.
 * Frozen in Phase 0; adding a code is a contract change (see ADR-023).
 */
export const ERROR_CODES = [
  "INVALID_INPUT",
  "INVALID_STATE",
  "SESSION_NOT_FOUND",
  "INTELLIGENCE_UNAVAILABLE",
  "CONFLICT",
  "AUTH_REQUIRED",
  "STATE_RECOVERED",
  "GAME_RESTORE_FAILED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface TypedError {
  code: ErrorCode;
  message: string;
  /** Optional structured, non-sensitive context. Never include code content or credentials. */
  details?: Record<string, string | number | boolean>;
}

export class SidequestError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, string | number | boolean>;

  constructor(
    code: ErrorCode,
    message: string,
    details?: Record<string, string | number | boolean>,
  ) {
    super(message);
    this.name = "SidequestError";
    this.code = code;
    this.details = details;
  }
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

export function toTypedError(error: unknown): TypedError {
  if (error instanceof SidequestError) {
    return { code: error.code, message: error.message, details: error.details };
  }
  if (error instanceof Error) {
    return { code: "INVALID_STATE", message: error.message };
  }
  return { code: "INVALID_STATE", message: "Unknown error" };
}
