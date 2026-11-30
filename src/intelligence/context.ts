import { basename } from "node:path";
import type { Preferences, Quest, Session } from "../shared/schema.js";
import type { ContextInput } from "./port.js";

export interface ContextBuildOptions {
  maxTaskChars?: number;
  maxFiles?: number;
  maxRecentQuests?: number;
}

export interface BuiltContext {
  workspace: string;
  taskSummary: string;
  filesInFlight: string[];
  expectedMinutes?: number;
  recentQuestTitles: string[];
  preferredQuestTypes: Preferences["preferredQuestTypes"];
  /** Stable, non-secret identifier used to link candidates to their context. */
  contextKey: string;
}

/**
 * Build a capped, reproducible context from structured session metadata only.
 * It never reads files, scans the repository, or infers intent from prose.
 */
export function buildContext(
  session: Session,
  preferences: Preferences,
  recentQuests: readonly Quest[] = [],
  options: ContextBuildOptions = {},
): BuiltContext {
  const maxTaskChars = options.maxTaskChars ?? 500;
  const maxFiles = options.maxFiles ?? 50;
  const maxRecentQuests = options.maxRecentQuests ?? 10;
  const taskSummary = (session.taskSummary ?? `Orient in ${basename(session.workspace)}`).slice(
    0,
    maxTaskChars,
  );
  const filesInFlight = unique(session.filesInFlight).slice(0, maxFiles);
  const recentQuestTitles = unique(
    recentQuests
      .filter((quest) => quest.status === "completed" || quest.status === "skipped")
      .map((quest) => quest.title),
  ).slice(0, maxRecentQuests);
  const context: BuiltContext = {
    workspace: session.workspace,
    taskSummary,
    filesInFlight,
    recentQuestTitles,
    preferredQuestTypes: [...preferences.preferredQuestTypes],
    contextKey: "",
    ...(session.expectedMinutes !== undefined ? { expectedMinutes: session.expectedMinutes } : {}),
  };
  context.contextKey = contextFingerprint(context);
  return context;
}

export function toContextInput(context: BuiltContext): ContextInput {
  return {
    workspace: context.workspace,
    taskSummary: context.taskSummary,
    filesInFlight: [...context.filesInFlight],
    ...(context.expectedMinutes !== undefined ? { expectedMinutes: context.expectedMinutes } : {}),
    recentQuestTitles: [...context.recentQuestTitles],
    preferredQuestTypes: [...context.preferredQuestTypes],
  };
}

function contextFingerprint(context: BuiltContext): string {
  const value = [
    context.workspace,
    context.taskSummary,
    context.filesInFlight.join(","),
    context.expectedMinutes ?? "",
  ].join("\u0000");
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return `ctx-${hash.toString(16)}`;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
