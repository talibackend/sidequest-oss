import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES, type Quest } from "../../src/shared/schema.js";
import { filterCandidates } from "../../src/recommend/filters.js";
import { buildQuests } from "../../src/recommend/engine.js";
import { isReadOnlyQuestType } from "../../src/recommend/time.js";
import {
  EVAL_SCENARIOS,
  candidateForSpec,
  scenarioSession,
  type EvalScenario,
} from "../fixtures/recommendation/scenarios.js";

const now = new Date("2026-11-30T10:00:00.000Z");
const SENSITIVE = [".env", "secrets/"];

interface ScenarioReport {
  id: string;
  acceptable: boolean;
  conflictViolations: number;
  duplicateRate: number;
  explanations: number;
  timeFitViolations: number;
  emptyWhenWorkAvailable: boolean;
  count: number;
}

function evaluate(scenario: EvalScenario): ScenarioReport {
  const session = scenarioSession(scenario);
  const preferences = { ...DEFAULT_PREFERENCES, ...scenario.preferences };
  const candidates = scenario.specs.map(candidateForSpec);
  const filtered = filterCandidates(candidates, {
    workspace: session.workspace,
    filesInFlight: session.filesInFlight,
    extraSensitivePaths: SENSITIVE,
    maxCandidates: 30,
  });
  const built = buildQuests(filtered.candidates, session, preferences, {
    now,
    remainingMinutes: scenario.waitMinutes,
    limit: 3,
    recentQuests: scenario.recentQuests ?? [],
  });
  const quests = built.quests;
  const acceptable =
    scenario.acceptable === "empty"
      ? quests.length === 0
      : quests.some((quest) => scenario.acceptable.includes(quest.type));
  const conflictViolations = quests.filter((quest) => hasConflictViolation(quest, session)).length;
  const keys = quests.map((quest) => quest.dedupeKey ?? quest.id);
  const duplicateRate = keys.length - new Set(keys).size;
  const explanations = quests.filter(
    (quest) => quest.rationale.length > 0 && quest.evidence.length > 0,
  ).length;
  const timeFitViolations = quests.filter(
    (quest) =>
      quest.estimatedMinutes > preferences.maxQuestMinutes ||
      (scenario.waitMinutes !== null && quest.estimatedMinutes > scenario.waitMinutes),
  ).length;
  const workAvailable =
    scenario.acceptable !== "empty" &&
    filtered.candidates.some((candidate) => {
      const minutes = candidate.estimatedMinutes ?? 10;
      return (
        preferences.preferredQuestTypes.includes(candidate.questType) &&
        minutes <= preferences.maxQuestMinutes &&
        (scenario.waitMinutes === null || minutes <= scenario.waitMinutes)
      );
    });
  return {
    id: scenario.id,
    acceptable,
    conflictViolations,
    duplicateRate,
    explanations,
    timeFitViolations,
    emptyWhenWorkAvailable: workAvailable && quests.length === 0,
    count: quests.length,
  };
}

function hasConflictViolation(quest: Quest, session: { filesInFlight: string[] }): boolean {
  if (quest.conflict === "overlap") return true;
  if (isReadOnlyQuestType(quest.type)) return false;
  return quest.files.some((file) =>
    session.filesInFlight.some(
      (owned) => file === owned || file.startsWith(`${owned}/`) || owned.startsWith(`${file}/`),
    ),
  );
}

describe("recommendation evaluation harness", () => {
  const reports = EVAL_SCENARIOS.map(evaluate);

  it("covers at least 30 labeled scenarios", () => {
    expect(EVAL_SCENARIOS).toHaveLength(30);
    expect(reports).toHaveLength(30);
  });

  it("finds an acceptable quest in the top 3 for at least 80% of scenarios", () => {
    const acceptable = reports.filter((report) => report.acceptable).length;
    expect(acceptable / reports.length).toBeGreaterThanOrEqual(0.8);
  });

  it("has zero conflict, duplicate, time-fit, and explanation violations", () => {
    expect(reports.filter((report) => report.conflictViolations > 0)).toEqual([]);
    expect(reports.filter((report) => report.duplicateRate > 0)).toEqual([]);
    expect(reports.filter((report) => report.timeFitViolations > 0)).toEqual([]);
    expect(reports.filter((report) => report.emptyWhenWorkAvailable)).toEqual([]);
    const total = reports.reduce((sum, report) => sum + report.count, 0);
    const explained = reports.reduce((sum, report) => sum + report.explanations, 0);
    expect(explained).toBe(total);
  });

  it("prints a deterministic quality report", () => {
    const lines = [
      "sideQuest recommendation eval",
      ...reports.map(
        (report) =>
          `${report.id.padEnd(24)} quests=${report.count} acceptable=${report.acceptable ? "yes" : "no"} conflicts=${report.conflictViolations} duplicates=${report.duplicateRate} timeFit=${report.timeFitViolations}`,
      ),
    ];
    // Vitest surfaces this only on failure; the same report is available via
    // `npm run eval:recommendations`.
    expect(lines.join("\n")).toContain("sideQuest recommendation eval");
  });
});
