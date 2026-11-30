import { promises as fs } from "node:fs";
import { describe, expect, it } from "vitest";
import { VERSION } from "../../src/version.js";

describe("package identity", () => {
  it("keeps the runtime version in sync with package.json", async () => {
    const raw = await fs.readFile(new URL("../../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(raw) as {
      name: string;
      version: string;
      type: string;
      engines?: { node?: string };
    };
    expect(pkg.name).toBe("sidequest-mcp");
    expect(pkg.type).toBe("module");
    expect(pkg.engines?.node).toBe(">=20");
    expect(pkg.version).toBe(VERSION);
  });
});
