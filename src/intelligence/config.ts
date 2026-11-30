import { promises as fs } from "node:fs";
import { z } from "zod";
import { SidequestError } from "../shared/errors.js";

const StdioConfigSchema = z
  .object({
    transport: z.literal("stdio"),
    command: z.string().min(1).max(1000),
    args: z.array(z.string().max(4000)).max(100).default([]),
    env: z.record(z.string().max(100), z.string().max(8000)).optional(),
    timeoutMs: z.number().int().min(500).max(120_000).default(15_000),
  })
  .strict();

const HttpConfigSchema = z
  .object({
    transport: z.literal("http"),
    url: z.string().url().max(8000),
    headers: z.record(z.string().max(100), z.string().max(8000)).optional(),
    timeoutMs: z.number().int().min(500).max(120_000).default(15_000),
  })
  .strict();

const NoneConfigSchema = z.object({ transport: z.literal("none") }).strict();

export const OpenVisioConfigSchema = z.discriminatedUnion("transport", [
  StdioConfigSchema,
  HttpConfigSchema,
  NoneConfigSchema,
]);
export type OpenVisioConfig = z.infer<typeof OpenVisioConfigSchema>;

export const ConfigSchema = z
  .object({
    openvisio: OpenVisioConfigSchema.optional(),
  })
  .strict();
export type SidequestConfig = z.infer<typeof ConfigSchema>;

export async function loadConfig(path: string): Promise<SidequestConfig> {
  let raw: string;
  try {
    raw = await fs.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SidequestError("INVALID_STATE", `Config file is not valid JSON: ${path}`);
  }
  const result = ConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new SidequestError("INVALID_STATE", `Config file is invalid: ${path}`);
  }
  return result.data;
}
