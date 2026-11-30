import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface SidequestPaths {
  home: string;
  configFile: string;
  logFile: string;
  workspaceDir(workspace: string): string;
  /** Per-workspace daemon discovery file. */
  runtimeFile(workspace: string): string;
}

export function resolveSidequestHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SIDEQUEST_HOME?.trim();
  if (explicit) return resolve(explicit);
  return join(env.HOME?.trim() || homedir(), ".sidequest");
}

/** Resolve symlinks (for example macOS /var -> /private/var) before comparing workspaces. */
export async function canonicalWorkspace(workspace: string): Promise<string> {
  const absolute = resolve(workspace);
  try {
    return await fs.realpath(absolute);
  } catch {
    return absolute;
  }
}

export function workspaceHash(workspace: string): string {
  return createHash("sha256").update(resolve(workspace)).digest("hex").slice(0, 16);
}

export function sidequestPaths(home: string = resolveSidequestHome()): SidequestPaths {
  const resolvedHome = resolve(home);
  const workspaceDir = (workspace: string): string =>
    join(resolvedHome, "workspaces", workspaceHash(workspace));
  return {
    home: resolvedHome,
    configFile: join(resolvedHome, "config.json"),
    logFile: join(resolvedHome, "logs", "daemon.log"),
    workspaceDir,
    runtimeFile(workspace: string): string {
      return join(workspaceDir(workspace), "runtime.json");
    },
  };
}
