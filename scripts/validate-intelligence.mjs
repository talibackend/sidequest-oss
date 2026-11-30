import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import { loadConfig } from "../src/intelligence/config.js";
import { OpenVisioClient } from "../src/intelligence/openvisio-client.js";
import { OpenVisioAdapter } from "../src/intelligence/openvisio-adapter.js";
import { RecommendationService } from "../src/recommend/service.js";
import { DEFAULT_PREFERENCES } from "../src/shared/schema.js";
import { canonicalWorkspace, sidequestPaths } from "../src/store/paths.js";

const target = process.argv[2];
if (!target) {
  console.error(
    "usage: npm run validate:intelligence -- <workspace> [filesInFlight,comma,separated]",
  );
  process.exit(2);
}

const workspace = await canonicalWorkspace(target);
const paths = sidequestPaths();
const config = await loadConfig(paths.configFile);
if (!config.openvisio || config.openvisio.transport === "none") {
  console.error(`No OpenVisio configuration found at ${paths.configFile}.`);
  process.exit(2);
}

const filesInFlight = (process.argv[3] ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const session = {
  id: "validate-session",
  workspace,
  taskSummary: "Validate sideQuest intelligence against this repository",
  status: "waiting_for_human",
  startedAt: new Date().toISOString(),
  expectedMinutes: 15,
  filesInFlight,
  engagement: "idle",
  lastActivityAt: new Date().toISOString(),
};

const client = new OpenVisioClient(config.openvisio, "0.1.0");
const service = new RecommendationService(new OpenVisioAdapter(client), { limit: 5 });
const started = Date.now();
try {
  const outcome = await service.recommend({
    session,
    preferences: DEFAULT_PREFERENCES,
    now: new Date(),
  });
  const elapsed = Date.now() - started;
  const missingFiles = [];
  for (const quest of outcome.quests) {
    for (const file of quest.files) {
      try {
        await fs.access(resolve(workspace, file));
      } catch {
        missingFiles.push(file);
      }
    }
  }
  console.log(
    JSON.stringify(
      {
        workspace,
        contextKey: outcome.contextKey,
        tools: outcome.tools,
        failures: outcome.failures,
        partial: outcome.partial,
        stale: outcome.stale,
        filteredCount: outcome.filteredCount,
        timingsMs: outcome.timings,
        totalMs: elapsed,
        quests: outcome.quests.map((quest) => ({
          title: quest.title,
          type: quest.type,
          files: quest.files,
          conflict: quest.conflict,
          evidence: quest.evidence,
        })),
        missingFiles,
      },
      null,
      2,
    ),
  );
  if (outcome.quests.length < 3) {
    console.error(`Expected at least 3 candidates, received ${outcome.quests.length}.`);
    process.exitCode = 1;
  }
  if (missingFiles.length > 0) {
    console.error(`Candidate files missing from the workspace: ${missingFiles.join(", ")}`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.close();
}
