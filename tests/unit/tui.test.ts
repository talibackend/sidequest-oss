import { describe, expect, it } from "vitest";
import { emptySnapshot } from "../../src/shared/view-model.js";
import type { Quest } from "../../src/shared/schema.js";
import { INITIAL_UI, renderApp, sanitizeText, selectedQuest } from "../../src/tui/app.js";
import { keyToCommand } from "../../src/tui/keys.js";

const now = new Date("2026-11-30T10:00:00.000Z");

function quest(overrides: Partial<Quest> = {}): Quest {
  return {
    id: "quest-1",
    sessionId: "sess-1",
    title: "Review parser hotspot",
    summary: "Check the parser's hottest function.",
    type: "review",
    rationale: ["Related to the agent task.", "Read-only and safe."],
    evidence: [{ path: "src/parser.ts", line: 42, tool: "get_hotspots" }],
    files: ["src/parser.ts"],
    estimatedMinutes: 8,
    estimateConfidence: "high",
    difficulty: "small",
    conflict: "read_only",
    status: "recommended",
    source: { tool: "get_hotspots", generatedAt: now.toISOString() },
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    ...overrides,
  };
}

function snapshot(quests: Quest[] = [quest()]) {
  const base = emptySnapshot(3, undefined, undefined, quests, [], null, now);
  return {
    ...base,
    session: {
      id: "sess-1",
      workspace: "/tmp/workspace",
      status: "waiting_for_human" as const,
      startedAt: now.toISOString(),
      filesInFlight: ["src/agent.ts"],
      engagement: "idle" as const,
      lastActivityAt: now.toISOString(),
    },
    wait: { elapsedMinutes: 3, remainingMinutes: 7, stale: false },
    recommendationStatus: "ready" as const,
  };
}

describe("TUI rendering", () => {
  it("renders the header, quest list, detail, and rationale", () => {
    const output = renderApp(snapshot(), INITIAL_UI, { columns: 120, rows: 40 });
    expect(output).toContain("sideQuest");
    expect(output).toContain("waiting_for_human");
    expect(output).toContain("Review parser hotspot");
    expect(output).toContain("Why this:");
    expect(output).toContain("src/parser.ts:42");
    expect(output).toContain("read-only overlap");
  });

  it("renders a usable compact layout at 80x24", () => {
    const output = renderApp(snapshot(), INITIAL_UI, { columns: 80, rows: 24 });
    expect(output.split("\n").length).toBeLessThanOrEqual(24);
    expect(output).toContain("Review parser hotspot");
  });

  it("renders empty and degraded states without crashing", () => {
    const empty = renderApp(snapshot([]), INITIAL_UI, { columns: 80, rows: 24 });
    expect(empty).toContain("No quests right now");
    const degraded = renderApp(
      { ...snapshot(), health: { daemon: "degraded", openvisio: "unavailable", state: "ok" } },
      INITIAL_UI,
      { columns: 80, rows: 24 },
    );
    expect(degraded).toContain("unavailable");
    expect(degraded).toContain("degraded");
  });

  it("strips terminal escape sequences from untrusted content", () => {
    expect(sanitizeText("\u001b[31mred\u001b[0m")).toBe("red");
    expect(sanitizeText("a\u0007b")).toBe("ab");
    const output = renderApp(
      snapshot([
        quest({
          title: "\u001b[2Jowned",
          summary: "\u001b]0;title\u0007",
        }),
      ]),
      INITIAL_UI,
      { columns: 100, rows: 30 },
    );
    expect(output).not.toContain("\u001b[2J");
    expect(output).toContain("owned");
  });

  it("preserves selection by id and recovers when it disappears", () => {
    const state = { ...INITIAL_UI, selectedQuestId: "quest-1" };
    expect(selectedQuest(snapshot(), state)?.id).toBe("quest-1");
    expect(selectedQuest(snapshot([]), state)).toBeUndefined();
  });

  it("shows alert and help overlays", () => {
    const withAlert = snapshot();
    withAlert.alerts = [
      {
        id: "alert-1",
        eventId: "event-1",
        agentId: "agent-1",
        type: "approval_required",
        priority: "critical",
        title: "Approve deploy",
        summary: "The agent needs approval.",
        createdAt: now.toISOString(),
        status: "pending",
      },
    ];
    const alerts = renderApp(
      withAlert,
      { ...INITIAL_UI, mode: "alerts" },
      { columns: 100, rows: 30 },
    );
    expect(alerts).toContain("Approve deploy");
    const help = renderApp(snapshot(), { ...INITIAL_UI, mode: "help" }, { columns: 100, rows: 30 });
    expect(help).toContain("Dismissal never resolves");
  });
});

describe("TUI keys", () => {
  it("maps navigation and actions", () => {
    expect(keyToCommand("j", "normal")).toEqual({ type: "move", delta: 1 });
    expect(keyToCommand("k", "normal")).toEqual({ type: "move", delta: -1 });
    expect(keyToCommand("a", "normal")).toEqual({ type: "accept" });
    expect(keyToCommand("s", "normal")).toEqual({ type: "skip" });
    expect(keyToCommand("c", "normal")).toEqual({ type: "complete" });
    expect(keyToCommand("r", "normal")).toEqual({ type: "refresh" });
    expect(keyToCommand("g", "normal")).toEqual({ type: "open_web" });
    expect(keyToCommand("!", "normal")).toEqual({ type: "alerts" });
    expect(keyToCommand("?", "normal")).toEqual({ type: "help" });
    expect(keyToCommand("p", "normal")).toEqual({ type: "toggle_quiet" });
    expect(keyToCommand("q", "normal")).toEqual({ type: "quit" });
    expect(keyToCommand("\u0003", "normal")).toEqual({ type: "quit" });
  });

  it("maps skip reasons and confirmations", () => {
    expect(keyToCommand("2", "skip")).toEqual({ type: "skip_reason", reason: "too_long" });
    expect(keyToCommand("9", "skip")).toEqual({ type: "noop" });
    expect(keyToCommand("y", "complete")).toEqual({ type: "confirm_complete" });
    expect(keyToCommand("y", "resolve")).toEqual({ type: "confirm_resolve" });
    expect(keyToCommand("\u001b", "normal")).toEqual({ type: "cancel" });
  });

  it("maps alert inbox controls with distinct dismiss and resolve", () => {
    expect(keyToCommand("d", "alerts")).toEqual({ type: "dismiss_alert" });
    expect(keyToCommand("x", "alerts")).toEqual({ type: "resolve_alert" });
  });
});
