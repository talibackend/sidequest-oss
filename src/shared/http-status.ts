import type { ErrorCode } from "./errors.js";

/** HTTP status for a typed action failure. Success is always 200. */
export const ACTION_ERROR_HTTP: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  INVALID_STATE: 409,
  SESSION_NOT_FOUND: 404,
  INTELLIGENCE_UNAVAILABLE: 503,
  CONFLICT: 409,
  AUTH_REQUIRED: 401,
  STATE_RECOVERED: 500,
  GAME_RESTORE_FAILED: 409,
};
