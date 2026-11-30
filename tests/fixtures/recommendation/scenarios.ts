import type { Preferences, Quest, QuestType, Session } from "../../../src/shared/schema.js";
import type { CandidateTemplate, QuestCandidate } from "../../../src/recommend/candidates.js";

export interface EvalCandidateSpec {
  type: QuestType;
  minutes?: number;
  file: string;
  conflict?: QuestCandidate["conflict"];
  anchors?: number;
}

export interface EvalScenario {
  id: string;
  waitMinutes: number | null;
  filesInFlight: string[];
  specs: EvalCandidateSpec[];
  acceptable: QuestType[] | "empty";
  recentQuests?: Quest[];
  preferences?: Partial<Preferences>;
}

const TEMPLATE: Record<QuestType, CandidateTemplate> = {
  review: "hotspot_review",
  test: "test_gap",
  docs: "symbol_docs",
  triage: "marker_cleanup",
  investigate: "caller_impact",
  orientation: "orientation",
};

export function candidateForSpec(spec: EvalCandidateSpec, index: number): QuestCandidate {
  const template = TEMPLATE[spec.type];
  const anchors = spec.anchors ?? 1;
  const evidence = Array.from({ length: anchors }, (_, anchorIndex) => ({
    path: spec.file,
    line: anchorIndex + 1,
    tool: "fixture",
    ...(template === "symbol_docs" ? { symbol: `symbol${index}` } : {}),
  }));
  return {
    template,
    questType: spec.type,
    title: `${spec.type} ${index}: ${spec.file}`,
    summary: `A ${spec.type} quest for ${spec.file}.`,
    files: [spec.file],
    evidence,
    sizeSignal: (spec.minutes ?? 8) > 12 ? "medium" : "small",
    ...(spec.minutes !== undefined ? { estimatedMinutes: spec.minutes } : {}),
    conflict: spec.conflict ?? "none",
    sourceTool: "fixture",
    sourceQuery: template,
  };
}

export function scenarioSession(scenario: EvalScenario): Session {
  return {
    id: `sess-${scenario.id}`,
    workspace: "/tmp/sidequest-eval",
    taskSummary: "Fixture task",
    status: "waiting_for_human",
    startedAt: "2026-11-30T10:00:00.000Z",
    ...(scenario.waitMinutes !== null ? { expectedMinutes: scenario.waitMinutes } : {}),
    filesInFlight: scenario.filesInFlight,
    engagement: "idle",
    lastActivityAt: "2026-11-30T10:00:00.000Z",
  };
}

function evalScenario(
  id: string,
  waitMinutes: number | null,
  filesInFlight: string[],
  specs: Array<[QuestType, number?, string?, QuestCandidate["conflict"]?]>,
  acceptable: QuestType[] | "empty",
  extra: Partial<EvalScenario> = {},
): EvalScenario {
  return {
    id,
    waitMinutes,
    filesInFlight,
    specs: specs.map(([type, minutes, file, conflict]) => ({
      type,
      minutes,
      file: file ?? `src/${id}.ts`,
      conflict,
    })),
    acceptable,
    ...extra,
  };
}

/**
 * Thirty labeled scenarios covering short/long/unknown waits, overlap,
 * missing metadata, partial evidence, duplicate evidence, and empty pools.
 * Provenance: hand-authored for the MVP; they are illustrative, not a
 * benchmark of real repositories.
 */
export const EVAL_SCENARIOS: EvalScenario[] = [
  evalScenario(
    "short-read",
    5,
    [],
    [
      ["review", 4],
      ["triage", 6],
      ["test", 20],
    ],
    ["review"],
  ),
  evalScenario(
    "short-docs",
    5,
    [],
    [
      ["docs", 4],
      ["review", 8],
    ],
    ["docs"],
  ),
  evalScenario(
    "exact-fit",
    8,
    [],
    [
      ["review", 8],
      ["test", 9],
    ],
    ["review"],
  ),
  evalScenario("over-window", 5, [], [["test", 20]], "empty"),
  evalScenario(
    "unknown-wait",
    null,
    [],
    [
      ["review", 4],
      ["test", 30],
    ],
    ["review", "orientation"],
  ),
  evalScenario(
    "long-wait",
    60,
    [],
    [
      ["test", 20],
      ["review", 12],
      ["docs", 10],
    ],
    ["test", "review", "docs"],
  ),
  evalScenario(
    "in-flight-edit",
    10,
    ["src/agent.ts"],
    [
      ["triage", 5, "src/agent.ts"],
      ["review", 6, "src/read.ts"],
    ],
    ["review"],
  ),
  evalScenario(
    "in-flight-read-only",
    10,
    ["src/agent.ts"],
    [["review", 6, "src/agent.ts", "read_only"]],
    ["review"],
  ),
  evalScenario(
    "duplicate-evidence",
    10,
    [],
    [
      ["review", 5, "src/dup.ts"],
      ["review", 5, "src/dup.ts"],
    ],
    ["review"],
  ),
  evalScenario("empty-pool", 10, [], [], "empty"),
  evalScenario(
    "max-minutes",
    30,
    [],
    [
      ["docs", 25],
      ["review", 5],
    ],
    ["review"],
    {
      preferences: { maxQuestMinutes: 10 },
    },
  ),
  evalScenario("orientation-only", 10, [], [["orientation", 4]], ["orientation"]),
  evalScenario("docs-only", 12, [], [["docs", 10]], ["docs"]),
  evalScenario("test-only", 20, [], [["test", 10]], ["test"]),
  evalScenario(
    "hotspot-broad",
    20,
    [],
    [
      ["review", 12, "src/hot.ts"],
      ["review", 5, "src/cold.ts"],
    ],
    ["review"],
  ),
  evalScenario(
    "caller-impact",
    15,
    [],
    [
      ["investigate", 8, "src/consumer.ts"],
      ["review", 5, "src/parser.ts"],
    ],
    ["investigate", "review"],
  ),
  evalScenario(
    "many-anchors",
    15,
    [],
    [
      ["review", 10, "src/many.ts"],
      ["docs", 8],
    ],
    ["review", "docs"],
  ),
  evalScenario(
    "near-end",
    5,
    [],
    [
      ["review", 4],
      ["test", 5],
      ["docs", 3],
    ],
    ["review", "docs"],
  ),
  evalScenario(
    "tiny-window",
    1,
    [],
    [
      ["review", 1],
      ["docs", 2],
    ],
    ["review"],
  ),
  evalScenario(
    "large-window-small-work",
    120,
    [],
    [
      ["triage", 5, "src/todo.ts"],
      ["review", 6],
    ],
    ["triage", "review"],
  ),
  evalScenario(
    "outside-workspace",
    10,
    [],
    [
      ["review", 5, "../escape.ts"],
      ["docs", 4],
    ],
    ["docs"],
  ),
  evalScenario(
    "sensitive-file",
    10,
    [],
    [
      ["triage", 5, ".env"],
      ["review", 4],
    ],
    ["review"],
  ),
  evalScenario(
    "no-estimate",
    10,
    [],
    [
      ["review", undefined, "src/unknown.ts"],
      ["docs", 6],
    ],
    ["review", "docs"],
  ),
  evalScenario(
    "medium-size",
    20,
    [],
    [
      ["review", 14, "src/medium.ts"],
      ["triage", 5],
    ],
    ["review", "triage"],
  ),
  evalScenario(
    "read-only-and-edit",
    15,
    ["src/shared.ts"],
    [
      ["review", 6, "src/shared.ts", "read_only"],
      ["triage", 5, "src/shared.ts"],
    ],
    ["review"],
  ),
  evalScenario(
    "long-pool",
    30,
    [],
    [
      ["review", 8],
      ["test", 12],
      ["docs", 10],
      ["triage", 5],
      ["investigate", 9],
    ],
    ["review", "test", "docs", "triage", "investigate"],
  ),
  evalScenario(
    "short-pool",
    6,
    [],
    [
      ["review", 5],
      ["investigate", 5],
      ["docs", 5],
    ],
    ["review", "investigate", "docs"],
  ),
  evalScenario(
    "preference-review",
    12,
    [],
    [
      ["test", 8],
      ["review", 8],
    ],
    ["review"],
    {
      preferences: { preferredQuestTypes: ["review"] },
    },
  ),
  evalScenario(
    "preference-docs",
    12,
    [],
    [
      ["docs", 8],
      ["review", 8],
    ],
    ["docs"],
    {
      preferences: { preferredQuestTypes: ["docs"] },
    },
  ),
  evalScenario("empty-after-filter", 5, ["src/only.ts"], [["triage", 4, "src/only.ts"]], "empty"),
];
