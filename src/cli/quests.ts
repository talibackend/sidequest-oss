import type { DaemonClient } from "../daemon/client.js";
import type { ViewSnapshot } from "../shared/schema.js";
import type { Quest } from "../shared/schema.js";

export interface QuestBrief {
  id: string;
  dedupeKey?: string;
  title: string;
  summary: string;
  type: Quest["type"];
  estimatedMinutes: number;
}

export interface QuestReport {
  ok: true;
  workspace: string;
  seq: number;
  recommendationStatus: ViewSnapshot["recommendationStatus"];
  quests: QuestBrief[];
  web?: {
    url: string;
    expiresAt: string;
    command: string;
  };
}

export interface QuestReportOptions {
  limit?: number;
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const DEFAULT_LIMIT = 3;
const DEFAULT_WAIT_MS = 12_000;
const DEFAULT_POLL_MS = 250;

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolvePromise) => {
    setTimeout(resolvePromise, ms).unref();
  });
}

function toBrief(quest: Quest): QuestBrief {
  return {
    id: quest.id,
    ...(quest.dedupeKey ? { dedupeKey: quest.dedupeKey } : {}),
    title: quest.title,
    summary: quest.summary,
    type: quest.type,
    estimatedMinutes: quest.estimatedMinutes,
  };
}

/**
 * Read the current quest board, waiting briefly for an in-flight recommendation
 * pass. The web link is only minted when there is something to show, because
 * each link is a one-time token.
 */
export async function collectQuestReport(
  client: DaemonClient,
  options: QuestReportOptions = {},
): Promise<QuestReport> {
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_LIMIT, 1), 10);
  const waitMs = Math.max(options.waitMs ?? DEFAULT_WAIT_MS, 0);
  const pollMs = Math.max(options.pollMs ?? DEFAULT_POLL_MS, 10);
  const sleep = options.sleep ?? delay;
  const now = options.now ?? (() => Date.now());

  const deadline = now() + waitMs;
  let snapshot = await client.snapshot();
  while (snapshot.recommendationStatus === "pending" && now() < deadline) {
    await sleep(pollMs);
    snapshot = await client.snapshot();
  }

  const quests = snapshot.quests
    .filter((quest) => quest.status === "recommended")
    .sort((left, right) => left.estimatedMinutes - right.estimatedMinutes)
    .slice(0, limit)
    .map(toBrief);

  const links = await client.links();
  const web =
    quests.length > 0
      ? { ...(await client.createWebSession()), command: links.web.command }
      : undefined;

  return {
    ok: true,
    workspace: snapshot.session?.workspace ?? "",
    seq: snapshot.seq,
    recommendationStatus: snapshot.recommendationStatus,
    quests,
    ...(web ? { web } : {}),
  };
}

export function formatQuestReport(report: QuestReport): string {
  const lines = [
    `Recommendations: ${report.recommendationStatus} (seq ${report.seq})`,
    `Recommended quests: ${report.quests.length}`,
  ];
  for (const quest of report.quests) {
    lines.push(`- [${quest.type}] ${quest.title} (~${quest.estimatedMinutes} min)`);
  }
  if (report.web) {
    lines.push("", `Web view: ${report.web.url}`, `Expires: ${report.web.expiresAt}`);
  } else if (report.quests.length === 0) {
    lines.push("", "No quests are available right now.");
  }
  return `${lines.join("\n")}\n`;
}
