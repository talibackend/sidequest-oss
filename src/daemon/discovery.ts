import { promises as fs } from "node:fs";
import { z } from "zod";
import { PROTOCOL_VERSION, SCHEMA_VERSION } from "../shared/schema.js";

export const RuntimeFileSchema = z
  .object({
    pid: z.number().int().positive(),
    port: z.number().int().min(1).max(65535),
    token: z.string().min(16),
    startedAt: z.string(),
    version: z.string(),
    protocol: z.number().int(),
    schemaVersion: z.number().int(),
    workspace: z.string(),
    url: z.string(),
  })
  .strict();
export type RuntimeFile = z.infer<typeof RuntimeFileSchema>;

export const CURRENT_PROTOCOL = PROTOCOL_VERSION;
export const CURRENT_SCHEMA = SCHEMA_VERSION;

export async function readRuntimeFile(path: string): Promise<RuntimeFile | null> {
  try {
    const raw = await fs.readFile(path, "utf8");
    const parsed = RuntimeFileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function removeStaleRuntimeFile(path: string): Promise<void> {
  await fs.rm(path, { force: true });
}
