import { SidequestError } from "../shared/errors.js";
import type { Quest, QuestStatus } from "../shared/schema.js";

const ALLOWED_QUEST_TRANSITIONS: Readonly<Record<QuestStatus, readonly QuestStatus[]>> = {
  recommended: ["accepted", "skipped", "expired"],
  accepted: ["completed", "skipped", "expired"],
  completed: [],
  skipped: [],
  expired: [],
};

export function isTerminalQuestStatus(status: QuestStatus): boolean {
  return status === "completed" || status === "skipped" || status === "expired";
}

export function canTransitionQuestStatus(from: QuestStatus, to: QuestStatus): boolean {
  if (from === to) return true;
  return ALLOWED_QUEST_TRANSITIONS[from].includes(to);
}

export function assertQuestTransition(from: QuestStatus, to: QuestStatus): void {
  if (!canTransitionQuestStatus(from, to)) {
    throw new SidequestError("INVALID_STATE", `Quest cannot move from ${from} to ${to}.`, {
      from,
      to,
    });
  }
}

export function assertQuestOwnership(quest: Quest, sessionId: string): void {
  if (quest.sessionId !== sessionId) {
    throw new SidequestError("CONFLICT", "Quest belongs to a different wait session.", {
      questId: quest.id,
    });
  }
}

export function isQuestExpired(quest: Quest, now: Date): boolean {
  if (quest.status !== "recommended") return false;
  const expiresAt = Date.parse(quest.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt <= now.getTime();
}

export interface ExpiryResult {
  quests: Quest[];
  changed: boolean;
}

/** Expire recommended quests whose TTL has passed. Accepted quests live until session end. */
export function expireStaleQuests(quests: readonly Quest[], now: Date): ExpiryResult {
  let changed = false;
  const next = quests.map((quest) => {
    if (!isQuestExpired(quest, now)) return quest;
    changed = true;
    return { ...quest, status: "expired" as const };
  });
  return { quests: changed ? next : [...quests], changed };
}

/** End-of-session expiry applies to recommended and accepted quests. */
export function expireSessionQuests(quests: readonly Quest[], sessionId: string): ExpiryResult {
  let changed = false;
  const next = quests.map((quest) => {
    if (quest.sessionId !== sessionId) return quest;
    if (quest.status !== "recommended" && quest.status !== "accepted") return quest;
    changed = true;
    return { ...quest, status: "expired" as const };
  });
  return { quests: changed ? next : [...quests], changed };
}

/** Superseded recommendations are expired rather than deleted, preserving audit history. */
export function expireSupersededQuests(
  quests: readonly Quest[],
  sessionId: string,
  keepIds: ReadonlySet<string>,
): ExpiryResult {
  let changed = false;
  const next = quests.map((quest) => {
    if (quest.sessionId !== sessionId || quest.status !== "recommended") return quest;
    if (keepIds.has(quest.id)) return quest;
    changed = true;
    return { ...quest, status: "expired" as const };
  });
  return { quests: changed ? next : [...quests], changed };
}
