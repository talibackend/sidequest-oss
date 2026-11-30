import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

/** Absolute loader path so child processes work from temporary working directories. */
export const TSX_LOADER = require.resolve("tsx");
export const TSX_ARGS = ["--import", TSX_LOADER];
export const CLI_PATH = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
