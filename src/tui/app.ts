import type { Alert, Quest, ViewSnapshot } from "../shared/schema.js";

export type TuiMode = "normal" | "help" | "alerts" | "skip" | "complete" | "resolve";

export interface TuiUiState {
  selectedQuestId?: string;
  mode: TuiMode;
  pendingQuestId?: string;
  alertCursor: number;
  message: string;
  messageIsError: boolean;
  showDetail: boolean;
}

export interface TuiDimensions {
  columns: number;
  rows: number;
}

export const INITIAL_UI: TuiUiState = {
  mode: "normal",
  alertCursor: 0,
  message: "Connected. Press ? for keys.",
  messageIsError: false,
  showDetail: true,
};

export const SKIP_REASONS = [
  "not_relevant",
  "too_long",
  "already_done",
  "conflicts",
  "other",
] as const;

export function sanitizeText(value: string): string {
  // Strip C0/C1 controls and ESC so code or task text cannot inject sequences.
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
      .replace(/\t/g, "  ")
  );
}

export function activeQuests(snapshot: ViewSnapshot): Quest[] {
  return snapshot.quests.filter(
    (quest) => quest.status === "recommended" || quest.status === "accepted",
  );
}

export function selectedQuest(snapshot: ViewSnapshot, ui: TuiUiState): Quest | undefined {
  const quests = activeQuests(snapshot);
  return quests.find((quest) => quest.id === ui.selectedQuestId) ?? quests[0];
}

export function moveSelection(snapshot: ViewSnapshot, ui: TuiUiState, delta: number): TuiUiState {
  const quests = activeQuests(snapshot);
  if (quests.length === 0) return ui;
  const current = Math.max(
    0,
    quests.findIndex((quest) => quest.id === ui.selectedQuestId),
  );
  const next = Math.max(0, Math.min(quests.length - 1, current + delta));
  const quest = quests[next];
  return quest ? { ...ui, selectedQuestId: quest.id } : ui;
}

export function unresolvedAlerts(snapshot: ViewSnapshot): Alert[] {
  return snapshot.alerts.filter((alert) => alert.status !== "resolved");
}

export function renderApp(
  snapshot: ViewSnapshot,
  ui: TuiUiState,
  dims: TuiDimensions = { columns: 100, rows: 30 },
): string {
  const width = Math.max(40, dims.columns);
  const lines: string[] = [];
  const session = snapshot.session;
  const quests = activeQuests(snapshot);
  const selected = selectedQuest(snapshot, ui);
  const alerts = unresolvedAlerts(snapshot);

  lines.push(rule("sideQuest", width));
  const wait = snapshot.wait;
  const elapsed = wait ? `${formatMinutes(wait.elapsedMinutes)} elapsed` : "no timer";
  const remaining =
    wait?.remainingMinutes === null || wait?.remainingMinutes === undefined
      ? "remaining unknown"
      : `~${formatMinutes(wait.remainingMinutes)} remaining (estimate)`;
  lines.push(
    fit(
      `Agent: ${session?.status ?? "none"}   Engagement: ${session?.engagement ?? "idle"}   ${elapsed}   ${remaining}`,
      width,
    ),
  );
  lines.push(
    fit(
      `OpenVisio: ${snapshot.health.openvisio}   Daemon: ${snapshot.health.daemon}   Recommendations: ${snapshot.recommendationStatus}   seq ${snapshot.seq}`,
      width,
    ),
  );
  lines.push(
    fit(
      session
        ? `Workspace: ${session.workspace}${session.taskSummary ? ` — ${session.taskSummary}` : ""}`
        : "No active wait session. Start one with `sidequest_start_wait` from the agent.",
      width,
    ),
  );
  lines.push("");

  if (ui.mode === "help") {
    lines.push(...overlay(HELP_LINES, width));
  } else if (ui.mode === "alerts") {
    lines.push(...overlay(alertLines(alerts, ui.alertCursor), width));
  } else if (ui.mode === "skip") {
    lines.push(...overlay(skipLines(selected), width));
  } else if (ui.mode === "complete") {
    lines.push(...overlay(completeLines(selected), width));
  } else if (ui.mode === "resolve") {
    const alert = alerts[ui.alertCursor];
    lines.push(...overlay(resolveLines(alert), width));
  } else {
    const compact = width < 100;
    if (compact) {
      lines.push(...questList(quests, selected, width, Math.min(10, Math.max(4, dims.rows - 18))));
      lines.push("");
      if (ui.showDetail && selected) lines.push(...questDetail(selected, width, 10));
    } else {
      const leftWidth = Math.min(42, Math.max(30, Math.floor(width * 0.38)));
      const rightWidth = width - leftWidth - 3;
      const list = questList(quests, selected, leftWidth, Math.max(6, dims.rows - 14));
      const detail = selected
        ? questDetail(selected, rightWidth, Math.max(6, dims.rows - 14))
        : ["(no quest selected)"];
      const height = Math.max(list.length, detail.length);
      for (let index = 0; index < height; index += 1) {
        const left = pad(list[index] ?? "", leftWidth);
        const right = fit(detail[index] ?? "", rightWidth);
        lines.push(`${left} │ ${right}`);
      }
    }
  }

  lines.push("");
  const alertLine =
    alerts.length === 0
      ? "Alerts: none"
      : `Alerts: ${snapshot.alertCounts.unread} unread, ${snapshot.alertCounts.unresolved} unresolved${
          alerts.some((alert) => alert.priority === "critical") ? "  [CRITICAL]" : ""
        }`;
  lines.push(fit(alertLine, width));
  lines.push(fit(footer(ui), width));
  const message = `${ui.messageIsError ? "!" : "›"} ${ui.message}`;
  lines.push(fit(sanitizeText(message), width));
  return lines.slice(0, dims.rows).join("\n");
}

function questList(
  quests: readonly Quest[],
  selected: Quest | undefined,
  width: number,
  maxRows: number,
): string[] {
  if (quests.length === 0) return ["No quests right now.", "Press r to refresh."];
  const lines: string[] = [`Quests (${quests.length})`, ""];
  for (const quest of quests.slice(0, Math.max(1, maxRows - 2))) {
    const marker = quest.id === selected?.id ? "▶" : " ";
    const status = quest.status === "accepted" ? "●" : "○";
    lines.push(
      fit(
        `${marker}${status} ${quest.title} · ${quest.estimatedMinutes}m · ${quest.conflict}`,
        width,
      ),
    );
  }
  return lines;
}

function questDetail(quest: Quest, width: number, maxRows: number): string[] {
  const lines = [
    sanitizeText(quest.title),
    `${quest.type} · ${quest.estimatedMinutes} min (${quest.estimateConfidence ?? "low"} confidence) · ${quest.difficulty}`,
    `Conflict: ${quest.conflict}${quest.conflict === "read_only" ? " (read-only overlap)" : ""}`,
    "",
    ...wrap(sanitizeText(quest.summary), width),
    "",
    "Why this:",
    ...quest.rationale.flatMap((line) => wrap(`• ${sanitizeText(line)}`, width)),
    "",
    "Evidence:",
    ...quest.evidence
      .slice(0, 6)
      .flatMap((item) =>
        wrap(
          `• ${sanitizeText(item.path)}${item.line ? `:${item.line}` : ""} (${item.tool})`,
          width,
        ),
      ),
    "",
    `Files: ${quest.files.slice(0, 5).map(sanitizeText).join(", ") || "—"}`,
    quest.status === "accepted" ? "Active quest. Press c to complete." : "Press a to accept.",
  ];
  return lines.slice(0, maxRows);
}

function alertLines(alerts: readonly Alert[], cursor: number): string[] {
  if (alerts.length === 0) return ["Alert inbox", "", "No alerts."];
  const lines = ["Alert inbox (j/k to move, d dismiss, x resolve, Esc close)", ""];
  alerts.forEach((alert, index) => {
    const marker = index === cursor ? "▶" : " ";
    const critical = alert.priority === "critical" ? " [CRITICAL]" : "";
    lines.push(
      `${marker} ${alert.priority.toUpperCase()}${critical} ${alert.type} — ${sanitizeText(alert.title)} (${alert.status})`,
    );
  });
  const selected = alerts[cursor];
  if (selected) {
    lines.push("", ...wrap(sanitizeText(selected.summary), 72));
    lines.push("", "d = dismiss (never resolves)   x = resolve (confirmation required)");
  }
  return lines;
}

function skipLines(quest: Quest | undefined): string[] {
  return [
    `Skip ${quest ? sanitizeText(quest.title) : "quest"} — choose a reason:`,
    "",
    ...SKIP_REASONS.map((reason, index) => `  ${index + 1}. ${reason}`),
    "",
    "Esc cancels.",
  ];
}

function completeLines(quest: Quest | undefined): string[] {
  return [
    `Complete ${quest ? sanitizeText(quest.title) : "quest"}?`,
    "",
    "y = confirm   n/Esc = cancel",
    "",
    "Completion never edits code or approves the agent.",
  ];
}

function resolveLines(alert: Alert | undefined): string[] {
  return [
    `Resolve ${alert ? sanitizeText(alert.title) : "alert"}?`,
    "",
    "Confirm the underlying agent request is handled. Resolution never resumes a game.",
    "",
    "y = resolve   n/Esc = cancel",
  ];
}

function footer(ui: TuiUiState): string {
  if (ui.mode !== "normal") return "Esc back   q quit";
  return "j/k move  a accept  s skip  c complete  r refresh  g web  p quiet  ! alerts  ? help  q quit";
}

function overlay(lines: readonly string[], width: number): string[] {
  const inner = Math.min(width - 4, 76);
  const border = `+${"-".repeat(inner)}+`;
  const body = lines.map((line) => `| ${pad(line, inner - 2)} |`);
  return [border, ...body, border];
}

const HELP_LINES = [
  "Keyboard",
  "",
  "j / down    next quest        k / up     previous quest",
  "a           accept quest      s          skip with reason",
  "c           complete quest    r          refresh recommendations",
  "g           open web view     p          toggle quiet mode",
  "!           alert inbox       ?          this help",
  "q           quit",
  "",
  "Dismissal never resolves an alert; resolution never resumes a game.",
  "The TUI never writes to the MCP stdio bridge.",
];

function formatMinutes(value: number): string {
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours > 0 ? `${hours}h${minutes.toString().padStart(2, "0")}m` : `${minutes}m`;
}

function rule(label: string, width: number): string {
  const prefix = `── ${label} `;
  return prefix + "─".repeat(Math.max(0, width - prefix.length));
}

function fit(value: string, width: number): string {
  const clean = sanitizeText(value);
  if (clean.length <= width) return clean;
  return `${clean.slice(0, Math.max(0, width - 1))}…`;
}

function pad(value: string, width: number): string {
  const fitted = fit(value, width);
  return fitted + " ".repeat(Math.max(0, width - fitted.length));
}

function wrap(value: string, width: number): string[] {
  if (width <= 4) return [fit(value, width)];
  const words = sanitizeText(value).split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current.length === 0) current = word;
    else if (current.length + 1 + word.length <= width) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
}
