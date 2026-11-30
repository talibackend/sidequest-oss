import type { OpenVisioHealth } from "../shared/schema.js";

/**
 * Intelligence boundary. sideQuest only ever receives normalized intelligence
 * through this port; it never walks the filesystem as a fallback.
 */
export interface IntelligencePort {
  probe(): Promise<OpenVisioHealth>;
}

export const DISABLED_OPENVISIO: OpenVisioHealth = {
  status: "unavailable",
  error: {
    code: "INTELLIGENCE_UNAVAILABLE",
    message: "OpenVisio is not configured. Add an openvisio entry to ~/.sidequest/config.json.",
  },
};
