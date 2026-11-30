import { fileKey, normalizeWorkspacePath } from "../intelligence/paths.js";
import type { ConflictRisk, QuestType } from "../shared/schema.js";
import type { QuestCandidate } from "./candidates.js";

const READ_ONLY_TYPES: ReadonlySet<QuestType> = new Set(["review", "investigate", "orientation"]);

export interface ConflictFilterOptions {
  workspace: string;
  filesInFlight: readonly string[];
  /** Paths that must never be targeted even if OpenVisio returns them. */
  extraSensitivePaths?: readonly string[];
  maxCandidates?: number;
}

export interface FilteredCandidates {
  candidates: QuestCandidate[];
  filtered: {
    candidate: QuestCandidate;
    reason: "overlap" | "outside_workspace" | "sensitive" | "missing_evidence";
  }[];
}

/**
 * Enforce conflict safety before candidates become quests. Read-only candidates
 * may overlap agent-owned files but carry an explicit `read_only` warning;
 * edit-oriented candidates with overlap are dropped.
 */
export function filterCandidates(
  candidates: readonly QuestCandidate[],
  options: ConflictFilterOptions,
): FilteredCandidates {
  const inFlight = new Set(options.filesInFlight.map(fileKey));
  const extraSensitive = new Set((options.extraSensitivePaths ?? []).map((path) => fileKey(path)));
  const max = options.maxCandidates ?? 20;
  const accepted: QuestCandidate[] = [];
  const filtered: FilteredCandidates["filtered"] = [];

  for (const candidate of candidates) {
    if (accepted.length >= max) break;
    const normalizedFiles: string[] = [];
    let unsafe = false;
    let outside = false;
    for (const file of candidate.files) {
      const normalized = normalizeWorkspacePath(options.workspace, file);
      if (!normalized) {
        outside = true;
        break;
      }
      if (extraSensitive.has(fileKey(normalized))) {
        unsafe = true;
        break;
      }
      normalizedFiles.push(normalized);
    }
    if (outside) {
      filtered.push({ candidate, reason: "outside_workspace" });
      continue;
    }
    if (unsafe) {
      filtered.push({ candidate, reason: "sensitive" });
      continue;
    }
    if (candidate.evidence.length === 0 && candidate.questType !== "orientation") {
      filtered.push({ candidate, reason: "missing_evidence" });
      continue;
    }
    const evidence = candidate.evidence
      .map((item) => {
        const normalized = normalizeWorkspacePath(options.workspace, item.path);
        return normalized ? { ...item, path: normalized } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    if (evidence.length === 0 && candidate.questType !== "orientation") {
      filtered.push({ candidate, reason: "outside_workspace" });
      continue;
    }

    const overlapping = normalizedFiles.some((file) =>
      [...inFlight].some((flight) => pathsOverlap(fileKey(file), flight)),
    );
    const conflict = classifyConflict(normalizedFiles, inFlight, candidate.questType);
    if (overlapping && !READ_ONLY_TYPES.has(candidate.questType)) {
      filtered.push({ candidate, reason: "overlap" });
      continue;
    }
    accepted.push({
      ...candidate,
      files: normalizedFiles,
      evidence,
      conflict: overlapping ? "read_only" : conflict,
    });
  }

  return { candidates: accepted, filtered };
}

export function classifyConflict(
  files: readonly string[],
  filesInFlight: ReadonlySet<string>,
  questType: QuestType,
): ConflictRisk {
  if (files.length === 0) return "unknown";
  const overlaps = files.some((file) =>
    [...filesInFlight].some((flight) => pathsOverlap(fileKey(file), flight)),
  );
  if (!overlaps) return "none";
  return READ_ONLY_TYPES.has(questType) ? "read_only" : "overlap";
}

function pathsOverlap(left: string, right: string): boolean {
  if (left === right) return true;
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

export function isReadOnlyQuestType(type: QuestType): boolean {
  return READ_ONLY_TYPES.has(type);
}
