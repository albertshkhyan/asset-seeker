/**
 * Loads API keys from the project's .env.local and .env before anything else reads process.env.
 * Values already set in the environment win, except empty ones (e.g. from "${VAR:-}" in .mcp.json).
 * ASSET_SEEKER_ENV_FILE=none turns this off; any other value names the one file to load.
 * Keys are never logged.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const setting = process.env.ASSET_SEEKER_ENV_FILE;
const files =
  setting === "none" ? [] : setting ? [path.resolve(setting)] : [path.join(ROOT, ".env.local"), path.join(ROOT, ".env")];

for (const file of files) {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    continue;
  }
  for (const [name, value] of Object.entries(parseEnv(text))) {
    if (!process.env[name]?.trim() && value !== undefined) process.env[name] = value;
  }
}
