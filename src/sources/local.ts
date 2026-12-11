import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LIBRARY_DIR } from "../config.js";
import { getCachedResponse, putCachedResponse, replaceCatalog, searchCatalog } from "../db.js";
import type { AssetDetail, AssetSummary, LicenseInfo, MediaType } from "../types.js";
import { MEDIA_TYPES } from "../types.js";
import { referenceByFolder } from "./references.js";
import type { SourceAdapter } from "./types.js";

/**
 * Files the user downloaded by hand, from sites AssetSeeker does not fetch (KayKit, Mixamo, Mixkit, LottieFiles)
 * or anywhere else. Layout: <library>/<pack>/any/sub/folders/file.ext, with an optional <library>/<pack>/pack.json.
 */
const SOURCE_ID = "local";
const SOURCE_NAME = "Local library";
const MAX_FILES = 20_000;
/** Largest JSON file opened to see whether it is a Lottie animation. */
const MAX_LOTTIE_SNIFF = 3 * 1024 * 1024;
const LOOSE = "(loose files)";

const BY_EXTENSION: Record<string, MediaType> = {
  glb: "3d_model", gltf: "3d_model", fbx: "3d_model", obj: "3d_model", blend: "3d_model", usdz: "3d_model", dae: "3d_model", stl: "3d_model",
  bvh: "motion", amc: "motion", c3d: "motion",
  mp4: "video", mov: "video", webm: "video", mkv: "video", ogv: "video", avi: "video", mpg: "video", m4v: "video",
  mp3: "audio", wav: "audio", ogg: "audio", oga: "audio", flac: "audio", m4a: "audio", aiff: "audio", aif: "audio", opus: "audio",
  png: "image", jpg: "image", jpeg: "image", webp: "image", svg: "image", gif: "image", tif: "image", tiff: "image",
  exr: "hdri", hdr: "hdri",
  ttf: "font", otf: "font", woff: "font", woff2: "font",
  lottie: "lottie", json: "lottie"
};
const MODEL_EXTENSIONS = new Set(["glb", "gltf", "fbx", "obj", "blend", "usdz", "dae", "stl"]);
const TEXTURE_FOLDER = /^(textures?|tex|maps|materials?)$/i;
const SKIPPED_JSON = new Set(["pack.json", "manifest.json", "package.json", "package-lock.json", "tsconfig.json"]);

interface PackInfo {
  folder: string;
  title: string;
  origin?: string;
  license: LicenseInfo;
  creators: string[];
  tags: string[];
  /** True when the pack's 3D files are animation clips, not models. */
  motion: boolean;
  note?: string;
}

interface Scan {
  signature: string;
  files: { relative: string; size: number }[];
  packFiles: Map<string, number>;
}

let lastScan: { at: number; scan: Scan } | undefined;
let lastStatus: string | undefined;

const posix = (relative: string) => relative.split(path.sep).join("/");
const words = (value: string) =>
  value
    .replace(/\.[A-Za-z0-9]+$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.+()[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function unknownLicense(folder: string): LicenseInfo {
  return {
    id: "unknown",
    name: "License not recorded",
    url: pathToFileURL(path.join(LIBRARY_DIR, folder === LOOSE ? "" : folder)).href,
    commercial_use: null,
    attribution_required: null,
    evidence:
      folder === LOOSE
        ? "The file sits directly in the library folder, outside any pack."
        : `The pack folder "${folder}" has no pack.json and its name matches no site AssetSeeker knows.`,
    review: "Check where the file came from, then record its license in a pack.json next to it."
  };
}

function readPack(folder: string): PackInfo {
  if (folder === LOOSE) return { folder, title: "Loose files", license: unknownLicense(folder), creators: [], tags: [], motion: false };
  const reference = referenceByFolder(folder);
  const info: PackInfo = reference
    ? {
        folder,
        title: reference.name,
        origin: reference.searchUrl(reference.mediaTypes[0], []),
        license: {
          ...reference.license,
          evidence: `Assumed from the folder name "${folder}": its files are treated as downloads from ${reference.name}. ${reference.license.evidence}`
        },
        creators: [],
        tags: [],
        motion: reference.mediaTypes[0] === "motion"
      }
    : { folder, title: words(folder), license: unknownLicense(folder), creators: [], tags: [], motion: false };
  const packFile = path.join(LIBRARY_DIR, folder, "pack.json");
  if (!fs.existsSync(packFile)) return info;
  try {
    const raw = JSON.parse(fs.readFileSync(packFile, "utf8")) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    const list = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
    info.title = text(raw.title) ?? info.title;
    info.origin = text(raw.origin_url) ?? info.origin;
    if (list(raw.creators).length) info.creators = list(raw.creators);
    info.tags = list(raw.tags);
    if (raw.media_type === "motion") info.motion = true;
    if (raw.media_type === "3d_model") info.motion = false;
    const license = raw.license as Record<string, unknown> | undefined;
    if (license && typeof license === "object" && text(license.name)) {
      const flag = (value: unknown) => (typeof value === "boolean" ? value : null);
      info.license = {
        id: text(license.id) ?? text(license.name)!.replace(/\s+/g, "-"),
        name: text(license.name)!,
        url: text(license.url) ?? info.origin ?? pathToFileURL(packFile).href,
        commercial_use: flag(license.commercial_use),
        attribution_required: flag(license.attribution_required),
        evidence: `Recorded by you in ${packFile}. AssetSeeker did not check it against the source.`,
        restrictions: list(license.restrictions).length ? list(license.restrictions) : undefined
      };
    }
  } catch {
    info.note = `${packFile} is not valid JSON, so it was ignored.`;
  }
  return info;
}

/** Walks the library. Cheap enough to run per research call; the index is rebuilt only when the result changes. */
function scanLibrary(): Scan {
  if (lastScan && Date.now() - lastScan.at < 5_000) return lastScan.scan;
  const hash = createHash("sha1");
  const files: Scan["files"] = [];
  const packFiles = new Map<string, number>();
  const walk = (directory: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    const hasModel = entries.some(entry => entry.isFile() && MODEL_EXTENSIONS.has(path.extname(entry.name).slice(1).toLowerCase()));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || files.length >= MAX_FILES) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = fs.statSync(full, { throwIfNoEntry: false });
      if (!stat) continue;
      const relative = posix(path.relative(LIBRARY_DIR, full));
      hash.update(`${relative}\0${stat.size}\0${Math.round(stat.mtimeMs)}\n`);
      const ext = path.extname(entry.name).slice(1).toLowerCase();
      const type = BY_EXTENSION[ext];
      if (!type) continue;
      if (ext === "json" && SKIPPED_JSON.has(entry.name.toLowerCase())) continue;
      // Images next to a model, or in a textures folder, are that model's textures and not assets of their own
      if ((type === "image" || type === "hdri") && (hasModel || TEXTURE_FOLDER.test(path.basename(directory))) && directory !== LIBRARY_DIR) continue;
      files.push({ relative, size: stat.size });
      const pack = relative.includes("/") ? relative.split("/")[0] : LOOSE;
      packFiles.set(pack, (packFiles.get(pack) ?? 0) + 1);
    }
  };
  walk(LIBRARY_DIR);
  const scan = { signature: hash.digest("hex"), files, packFiles };
  lastScan = { at: Date.now(), scan };
  return scan;
}

function isLottie(file: string, size: number): boolean {
  if (size > MAX_LOTTIE_SNIFF) return false;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    return Array.isArray(data.layers) && typeof data.fr === "number";
  } catch {
    return false;
  }
}

function toSummary(relative: string, size: number, pack: PackInfo): AssetSummary | null {
  const ext = path.extname(relative).slice(1).toLowerCase();
  let mediaType = BY_EXTENSION[ext];
  if (!mediaType) return null;
  const absolute = path.join(LIBRARY_DIR, relative);
  if (ext === "json" && !isLottie(absolute, size)) return null;
  if (mediaType === "3d_model" && pack.motion) mediaType = "motion";
  const segments = relative.split("/");
  const title = words(segments[segments.length - 1]) || segments[segments.length - 1];
  const inside = segments.slice(pack.folder === LOOSE ? 0 : 1, -1);
  const fileUrl = pathToFileURL(absolute).href;
  const stats: AssetSummary["stats"] = { pack: pack.title, file_type: ext, size_mb: Math.round((size / (1024 * 1024)) * 100) / 100 };
  if (pack.origin) stats.origin = pack.origin;
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: relative,
    title,
    media_type: mediaType,
    // Each file needs its own address: the pack's web page is shared by every file in it
    page_url: fileUrl,
    media_url: fileUrl,
    description: `${ext.toUpperCase()} file from ${pack.title}${inside.length ? `, in ${inside.join("/")}` : ""}, already on this computer.`,
    tags: [...new Set([...inside.map(words), ...pack.tags, pack.title])].filter(Boolean),
    categories: [pack.title],
    creators: pack.creators.map(name => ({ name })),
    price: { free: true, note: "Already downloaded" },
    license: pack.license,
    attribution_text: `"${title}" from ${pack.title}${pack.creators.length ? ` by ${pack.creators.join(", ")}` : ""}${pack.origin ? ` (${pack.origin})` : ""}. License: ${pack.license.name}${pack.license.commercial_use === null ? ", not verified" : ""}.`,
    stats
  };
}

/** Rebuilds the full-text index when files were added, removed or changed since the last look. */
function ensureIndex(): Scan {
  const scan = scanLibrary();
  if (getCachedResponse(SOURCE_ID, "signature", Number.MAX_SAFE_INTEGER) === scan.signature) return scan;
  const packs = new Map<string, PackInfo>();
  const byType = new Map<MediaType, AssetSummary[]>(MEDIA_TYPES.map(type => [type, []]));
  for (const file of scan.files) {
    const folder = file.relative.includes("/") ? file.relative.split("/")[0] : LOOSE;
    if (!packs.has(folder)) packs.set(folder, readPack(folder));
    const summary = toSummary(file.relative, file.size, packs.get(folder)!);
    if (summary) byType.get(summary.media_type)!.push(summary);
  }
  for (const [type, assets] of byType) replaceCatalog(SOURCE_ID, type, assets);
  const total = [...byType.values()].reduce((sum, assets) => sum + assets.length, 0);
  const notes = [...packs.values()].map(pack => pack.note).filter(Boolean);
  lastStatus = `${total} file(s) indexed from ${packs.size} pack(s) in ${LIBRARY_DIR}${notes.length ? `. ${notes.join(" ")}` : ""}`;
  putCachedResponse(SOURCE_ID, "signature", scan.signature);
  putCachedResponse(SOURCE_ID, "status", lastStatus);
  return scan;
}

/** Resolves an asset ID to a real file inside the library, refusing paths and links that lead outside it. */
function resolveInside(assetId: string): string {
  const absolute = path.resolve(LIBRARY_DIR, assetId);
  let real: string;
  let root: string;
  try {
    real = fs.realpathSync(absolute);
    root = fs.realpathSync(LIBRARY_DIR);
  } catch {
    throw new Error(`The local library has no file "${assetId}". IDs are paths inside ${LIBRARY_DIR}; research_assets returns valid IDs.`);
  }
  if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) {
    throw new Error(`"${assetId}" is not a file inside the library folder ${LIBRARY_DIR}.`);
  }
  return real;
}

export const localLibrary: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: pathToFileURL(LIBRARY_DIR).href,
  mediaTypes: [...MEDIA_TYPES],
  queryStyle: "fts",

  unavailableReason() {
    try {
      if (fs.readdirSync(LIBRARY_DIR).some(name => !name.startsWith("."))) return null;
    } catch {
      // No folder yet: same advice as an empty one
    }
    return `Put files you downloaded by hand in ${LIBRARY_DIR}/<pack-name>/ to make them searchable.`;
  },

  status: () => lastStatus ?? getCachedResponse(SOURCE_ID, "status", Number.MAX_SAFE_INTEGER),

  creditLine: detail => detail.attribution_text ?? `"${detail.title}" from the local library (${detail.page_url}).`,

  assetIdFromUrl(url) {
    if (url.protocol !== "file:") return null;
    const relative = path.relative(LIBRARY_DIR, fileURLToPath(url));
    return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? posix(relative) : null;
  },

  async search(plan, mediaTypes, limit) {
    ensureIndex();
    return searchCatalog(SOURCE_ID, plan.fts, mediaTypes, limit);
  },

  async inspect(assetId) {
    const real = resolveInside(assetId);
    const relative = posix(path.relative(fs.realpathSync(LIBRARY_DIR), real));
    const folder = relative.includes("/") ? relative.split("/")[0] : LOOSE;
    const size = fs.statSync(real).size;
    const summary = toSummary(relative, size, readPack(folder));
    if (!summary) throw new Error(`"${assetId}" is not an asset file type the local library reads.`);
    const ext = path.extname(real).slice(1).toLowerCase();
    const detail: AssetDetail = {
      ...summary,
      formats: [ext],
      variants: [
        {
          id: `file/original/${ext}`,
          group: "file",
          resolution: "original",
          file_format: ext,
          main: { path: path.basename(real), url: pathToFileURL(real).href, size },
          includes: [],
          total_size: size
        }
      ]
    };
    return detail;
  }
};
