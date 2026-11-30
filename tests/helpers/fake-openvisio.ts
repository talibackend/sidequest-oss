import type { IntelligencePort } from "../../src/intelligence/port.js";
import type { OpenVisioHealth } from "../../src/shared/schema.js";

export class FakeOpenVisio implements IntelligencePort {
  calls = 0;

  constructor(
    private result: OpenVisioHealth = {
      status: "ok",
      checkedAt: new Date().toISOString(),
      toolCount: 9,
      tools: ["get_languages", "get_hotspots"],
      verifiedTool: "get_languages",
    },
  ) {}

  setResult(result: OpenVisioHealth): void {
    this.result = result;
  }

  async probe(): Promise<OpenVisioHealth> {
    this.calls += 1;
    return this.result;
  }
}

export function unavailableOpenVisio(message = "OpenVisio is not running."): OpenVisioHealth {
  return {
    status: "unavailable",
    checkedAt: new Date().toISOString(),
    error: { code: "INTELLIGENCE_UNAVAILABLE", message },
  };
}
