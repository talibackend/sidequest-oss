import { promises as fs } from "node:fs";

const source = new URL("../src/web/assets/", import.meta.url);
const target = new URL("../dist/web/assets/", import.meta.url);
await fs.mkdir(target, { recursive: true });
await fs.cp(source, target, { recursive: true });
