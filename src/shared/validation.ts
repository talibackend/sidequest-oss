import { resolve, isAbsolute } from "node:path";

export function validateWorkspace(input: string): string {
  if (!isAbsolute(input)) {
    throw new Error("workspace must be an absolute path");
  }
  return resolve(input);
}

export function isSafeHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
