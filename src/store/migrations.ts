import { SidequestError } from "../shared/errors.js";
import { SCHEMA_VERSION } from "../shared/schema.js";

/**
 * Explicit migration stub. Only schemaVersion 1 exists in Phase 0. Unknown
 * versions are treated as unreadable so the caller backs the file up instead of
 * overwriting data written by a newer sideQuest.
 */
export function migratePersistedState(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SidequestError("INVALID_STATE", "State file must be a JSON object.");
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion === SCHEMA_VERSION) return value;
  throw new SidequestError(
    "INVALID_STATE",
    `Unsupported state schema version: ${String(record.schemaVersion)}.`,
  );
}
