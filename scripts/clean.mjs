import { promises as fs } from "node:fs";

await fs.rm(new URL("../dist/", import.meta.url), { recursive: true, force: true });
