import { promises as fs } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const SENSITIVE_SEGMENTS = new Set([
  ".git",
  ".ssh",
  ".sidequest",
  "node_modules",
  ".env",
  "secrets",
]);

/**
 * Convert a tool-supplied path into a workspace-relative POSIX path. Absolute
 * paths outside the workspace, traversal, and sensitive locations are rejected.
 */
export function normalizeWorkspacePath(workspace: string, raw: string | undefined): string | null {
  if (!raw) return null;
  const absolute = isAbsolute(raw) ? resolve(raw) : resolve(workspace, raw);
  const rel = relative(workspace, absolute);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  const normalized = rel.split(sep).join("/");
  const segments = normalized.split("/").map((segment) => segment.toLowerCase());
  if (segments.some((segment) => SENSITIVE_SEGMENTS.has(segment))) return null;
  if (segments.some((segment) => segment.includes(".env"))) return null;
  return normalized;
}

/** Case-normalized key for overlap checks on case-insensitive filesystems. */
export function fileKey(path: string): string {
  return path.split("\\").join("/").toLowerCase();
}

export function isWithinWorkspace(workspace: string, path: string): boolean {
  return normalizeWorkspacePath(workspace, path) !== null;
}

/**
 * Optional symlink check for candidate files. This only resolves paths already
 * validated as workspace-relative; it never reads file contents or indexes code.
 */
export async function assertNoSymlinkEscape(workspace: string, path: string): Promise<boolean> {
  const normalized = normalizeWorkspacePath(workspace, path);
  if (!normalized) return false;
  try {
    const realWorkspace = await fs.realpath(workspace);
    const realFile = await fs.realpath(resolve(workspace, normalized));
    const rel = relative(realWorkspace, realFile);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  } catch {
    // Missing files are not symlink escapes; generators only use evidence paths.
    return true;
  }
}
