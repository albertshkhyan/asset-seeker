import { catalogAge, replaceCatalog, searchCatalog } from "../db.js";
import { CATALOG_TTL_MS } from "../config.js";
import { fetchJson } from "../http.js";
import type { AssetDetail, AssetSummary, FileEntry, LicenseInfo, MediaType, Variant } from "../types.js";
import type { SourceAdapter } from "./types.js";

const API = "https://api.polyhaven.com";
const SOURCE_ID = "polyhaven";
const SOURCE_NAME = "Poly Haven";

const API_TYPE: Partial<Record<MediaType, string>> = { "3d_model": "models", texture: "textures", hdri: "hdris" };
const MEDIA_BY_TYPE_NUMBER: Record<number, MediaType> = { 0: "hdri", 1: "texture", 2: "3d_model" };

const LICENSE: LicenseInfo = {
  id: "CC0-1.0",
  name: "CC0 1.0 Universal (public domain dedication)",
  url: "https://polyhaven.com/license",
  commercial_use: true,
  attribution_required: false,
  evidence: "Poly Haven publishes every asset under CC0. Source: https://polyhaven.com/license"
};

interface PolyHavenInfo {
  name: string;
  type: number;
  tags?: string[];
  categories?: string[];
  authors?: Record<string, string>;
  description?: string;
  thumbnail_url?: string;
  polycount?: number;
  dimensions?: number[];
  max_resolution?: number[];
  download_count?: number;
  date_published?: number;
}

interface PolyHavenFile {
  url: string;
  size?: number;
  md5?: string;
  include?: Record<string, { url: string; size?: number; md5?: string }>;
}

const ASSET_ID = /^[A-Za-z0-9_.-]+$/;

function isFile(value: unknown): value is PolyHavenFile {
  return typeof value === "object" && value !== null && typeof (value as { url?: unknown }).url === "string";
}

function toSummary(assetId: string, info: PolyHavenInfo): AssetSummary {
  const stats: AssetSummary["stats"] = {};
  if (info.polycount !== undefined) stats.polycount = info.polycount;
  if (info.dimensions) stats.dimensions_mm = info.dimensions.map(value => Math.round(value));
  if (info.max_resolution) stats.max_resolution = info.max_resolution;
  if (info.download_count !== undefined) stats.downloads = info.download_count;
  if (info.date_published) stats.published = new Date(info.date_published * 1000).toISOString().slice(0, 10);
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: assetId,
    title: info.name,
    media_type: MEDIA_BY_TYPE_NUMBER[info.type] ?? "3d_model",
    page_url: `https://polyhaven.com/a/${assetId}`,
    preview_url: info.thumbnail_url,
    description: info.description,
    tags: info.tags ?? [],
    categories: info.categories ?? [],
    creators: Object.entries(info.authors ?? {}).map(([name, role]) => ({ name, role })),
    price: { free: true },
    license: LICENSE,
    stats
  };
}

function fileEntry(path: string, file: { url: string; size?: number; md5?: string }): FileEntry {
  return { path, url: file.url, size: file.size, md5: file.md5 };
}

function basename(url: string): string {
  return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "file");
}

/** Flattens Poly Haven's nested files tree (group → resolution → format → file) into variants. */
function toVariants(files: Record<string, unknown>): Variant[] {
  const variants: Variant[] = [];
  const add = (group: string, resolution: string, fileFormat: string, file: PolyHavenFile) => {
    const includes = Object.entries(file.include ?? {}).map(([relPath, inc]) => fileEntry(relPath, inc));
    const total = (file.size ?? 0) + includes.reduce((sum, inc) => sum + (inc.size ?? 0), 0);
    variants.push({
      id: `${group}/${resolution}/${fileFormat}`,
      group,
      resolution,
      file_format: fileFormat,
      main: fileEntry(basename(file.url), file),
      includes,
      total_size: total
    });
  };
  for (const [group, byResolution] of Object.entries(files)) {
    if (isFile(byResolution)) {
      add(group, "original", basename(byResolution.url).split(".").pop() ?? "bin", byResolution);
      continue;
    }
    if (typeof byResolution !== "object" || byResolution === null) continue;
    for (const [resolution, byFormat] of Object.entries(byResolution)) {
      if (isFile(byFormat)) {
        add(group, resolution, basename(byFormat.url).split(".").pop() ?? "bin", byFormat);
        continue;
      }
      if (typeof byFormat !== "object" || byFormat === null) continue;
      for (const [fileFormat, file] of Object.entries(byFormat)) {
        if (isFile(file)) add(group, resolution, fileFormat, file);
      }
    }
  }
  return variants;
}

async function ensureCatalog(mediaTypes: MediaType[], signal?: AbortSignal): Promise<void> {
  for (const mediaType of mediaTypes) {
    const apiType = API_TYPE[mediaType];
    if (!apiType) continue;
    const age = catalogAge(SOURCE_ID, mediaType);
    if (age !== undefined && age < CATALOG_TTL_MS) continue;
    const list = await fetchJson<Record<string, PolyHavenInfo>>(`${API}/assets?type=${apiType}`, signal);
    replaceCatalog(
      SOURCE_ID,
      mediaType,
      Object.entries(list).map(([assetId, info]) => toSummary(assetId, info))
    );
  }
}

export const polyHaven: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://polyhaven.com",
  mediaTypes: ["3d_model", "texture", "hdri"],
  queryStyle: "fts",

  unavailableReason: () => null,

  assetIdFromUrl(url) {
    if (!/(^|\.)polyhaven\.com$/.test(url.hostname)) return null;
    const match = url.pathname.match(/\/a\/([A-Za-z0-9_.-]+)/);
    return match ? match[1] : null;
  },

  async search(plan, mediaTypes, limit, _filters, signal) {
    const supported = mediaTypes.filter(type => API_TYPE[type]);
    await ensureCatalog(supported, signal);
    return searchCatalog(SOURCE_ID, plan.fts, supported, limit);
  },

  async inspect(assetId, signal) {
    if (!ASSET_ID.test(assetId)) {
      throw new Error(`"${assetId}" is not a valid Poly Haven asset ID. IDs look like "ArmChair_01".`);
    }
    const [info, files] = await Promise.all([
      fetchJson<PolyHavenInfo>(`${API}/info/${assetId}`, signal),
      fetchJson<Record<string, unknown>>(`${API}/files/${assetId}`, signal)
    ]);
    const variants = toVariants(files);
    const summary = toSummary(assetId, info);
    const formats = [...new Set(variants.map(variant => variant.file_format))].sort();
    const detail: AssetDetail = { ...summary, formats, variants };
    return detail;
  }
};
