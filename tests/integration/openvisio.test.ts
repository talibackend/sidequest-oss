import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OpenVisioClient } from "../../src/intelligence/openvisio-client.js";
import { loadConfig } from "../../src/intelligence/config.js";
import { createTempWorkspace } from "../helpers/temp-fs.js";

const fakeServer = fileURLToPath(new URL("../fixtures/fake-openvisio-server.mjs", import.meta.url));

describe("OpenVisio MCP client", () => {
  it("completes an MCP handshake and verifies a read-only tool", async () => {
    const client = new OpenVisioClient(
      {
        transport: "stdio",
        command: process.execPath,
        args: [fakeServer],
        timeoutMs: 10_000,
      },
      "0.1.0",
    );
    const health = await client.probe();
    expect(health.status).toBe("ok");
    expect(health.tools).toContain("get_languages");
    expect(health.verifiedTool).toBe("get_languages");
    expect(health.toolCount).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it("returns INTELLIGENCE_UNAVAILABLE on handshake timeout", async () => {
    const client = new OpenVisioClient(
      {
        transport: "stdio",
        command: process.execPath,
        args: ["-e", "setTimeout(() => {}, 60_000)"],
        timeoutMs: 500,
      },
      "0.1.0",
    );
    const started = Date.now();
    const health = await client.probe();
    expect(health.status).toBe("unavailable");
    expect(health.error?.code).toBe("INTELLIGENCE_UNAVAILABLE");
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);

  it("reports a typed unavailable state when disabled", async () => {
    const health = await new OpenVisioClient({ transport: "none" }).probe();
    expect(health.status).toBe("unavailable");
    expect(health.error?.code).toBe("INTELLIGENCE_UNAVAILABLE");
  });

  it("loads config and rejects invalid JSON", async () => {
    const temp = await createTempWorkspace();
    try {
      const config = await loadConfig(temp.home + "/config.json");
      expect(config).toEqual({});

      const configPath = temp.home + "/config.json";
      await import("node:fs").then(({ promises: fs }) =>
        fs.writeFile(configPath, JSON.stringify({ openvisio: { transport: "none" } })),
      );
      const loaded = await loadConfig(configPath);
      expect(loaded.openvisio?.transport).toBe("none");

      await import("node:fs").then(({ promises: fs }) => fs.writeFile(configPath, "{bad"));
      await expect(loadConfig(configPath)).rejects.toMatchObject({ code: "INVALID_STATE" });
    } finally {
      await temp.cleanup();
    }
  });
});
