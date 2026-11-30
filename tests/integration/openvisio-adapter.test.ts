import { afterEach, describe, expect, it } from "vitest";
import { OpenVisioClient } from "../../src/intelligence/openvisio-client.js";
import { OpenVisioAdapter } from "../../src/intelligence/openvisio-adapter.js";
import { SidequestError } from "../../src/shared/errors.js";
import { mockOpenVisioConfig, type MockOpenVisioMode } from "../kit/mock-openvisio.js";

const workspace = "/tmp/sidequest-intelligence";
const clients: OpenVisioClient[] = [];

afterEach(async () => {
  while (clients.length > 0) {
    await clients.pop()?.close();
  }
});

function adapter(mode: MockOpenVisioMode = "healthy") {
  const client = new OpenVisioClient(mockOpenVisioConfig(mode), "0.1.0");
  clients.push(client);
  return { client, adapter: new OpenVisioAdapter(client) };
}

describe("OpenVisio adapter", () => {
  it("normalizes every required tool result", async () => {
    const { client, adapter: intelligence } = adapter();
    const health = await client.probe();
    expect(health.status).toBe("ok");
    expect(health.missingTools).toBeUndefined();

    const hotspots = await intelligence.hotspots({ workspace, limit: 5 });
    expect(hotspots[0]).toMatchObject({ path: "src/parser.ts", symbol: "parse" });

    const markers = await intelligence.searchMarkers({ workspace });
    expect(markers.map((marker) => marker.marker)).toEqual(["TODO", "FIXME"]);

    const dependents = await intelligence.dependents({ workspace, path: "src/parser.ts" });
    expect(dependents[0]?.to).toBe("src/parser.ts");

    const callers = await intelligence.callers({ workspace, symbol: "parse" });
    expect(callers[0]?.caller).toBe("parseFile");

    const symbol = await intelligence.symbol({ workspace, symbol: "parse" });
    expect(symbol?.path).toBe("src/parser.ts");

    const neighborhood = await intelligence.neighborhood({ workspace, target: "parse" });
    expect(neighborhood.files).toContain("src/lexer.ts");

    const skeleton = await intelligence.skeleton({ workspace });
    expect(skeleton.modules).toContain("src");

    const languages = await intelligence.languages({ workspace });
    expect(languages[0]?.name).toBe("TypeScript");

    const context = await intelligence.context({ workspace, taskSummary: "Refactor the parser" });
    expect(context.symbols).toEqual(["parse"]);
    expect(context.files).toEqual(["src/parser.ts"]);
  }, 20_000);

  it("reports missing tools without failing the handshake", async () => {
    const { client } = adapter("missing_tool");
    const health = await client.probe();
    expect(health.status).toBe("ok");
    expect(health.missingTools).toContain("trace_calls");
  }, 20_000);

  it("turns malformed tool output into a typed failure", async () => {
    const { adapter: intelligence } = adapter("malformed");
    await expect(intelligence.searchMarkers({ workspace })).rejects.toBeInstanceOf(SidequestError);
    await expect(intelligence.searchMarkers({ workspace })).rejects.toMatchObject({
      code: "INTELLIGENCE_UNAVAILABLE",
    });
  }, 20_000);

  it("keeps successful tools when another tool fails", async () => {
    const { adapter: intelligence } = adapter("partial");
    await expect(intelligence.languages({ workspace })).rejects.toMatchObject({
      code: "INTELLIGENCE_UNAVAILABLE",
    });
    const hotspots = await intelligence.hotspots({ workspace });
    expect(hotspots.length).toBeGreaterThan(0);
  }, 20_000);

  it("handles empty results without inventing data", async () => {
    const { adapter: intelligence } = adapter("empty");
    expect(await intelligence.hotspots({ workspace })).toEqual([]);
    expect(await intelligence.searchMarkers({ workspace })).toEqual([]);
    expect(await intelligence.languages({ workspace })).toEqual([]);
  }, 20_000);
});
