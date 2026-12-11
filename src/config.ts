import os from "node:os";
import path from "node:path";

export const SERVER_NAME = "assetseeker-mcp-server";
export const SERVER_VERSION = "0.1.0";

/** Sent to every upstream API. Poly Haven asks integrations to identify themselves. */
const CONTACT = process.env.ASSET_SEEKER_CONTACT?.trim();
/** ASSET_SEEKER_CONTACT (a URL or address you choose to share) is appended for hosts that ask for contact details. */
export const USER_AGENT = `AssetSeeker/${SERVER_VERSION} (local MCP server${CONTACT ? `; ${CONTACT}` : ""})`;

/** Root for the cache database and downloads. Override with ASSET_SEEKER_HOME. */
export const HOME_DIR = path.resolve(process.env.ASSET_SEEKER_HOME ?? path.join(os.homedir(), "AssetSeeker"));
export const DB_PATH = path.join(HOME_DIR, "cache.db");
export const DOWNLOADS_DIR = path.join(HOME_DIR, "downloads");
/** Files you downloaded by hand, one folder per pack. The local library source indexes it. */
export const LIBRARY_DIR = path.join(HOME_DIR, "library");

export const BLENDER_BIN = process.env.BLENDER_PATH ?? "blender";
export const FFPROBE_BIN = process.env.FFPROBE_PATH ?? "ffprobe";

/** Tool responses stay under this many characters by returning fewer items. */
export const CHARACTER_LIMIT = 25_000;

/** How long a source's full catalog stays cached before it is fetched again. */
export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

export const API_TIMEOUT_MS = 30_000;
export const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
