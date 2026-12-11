import { CATALOG_TTL_MS } from "../config.js";
import { getCachedResponse, putCachedResponse, type CatalogHit } from "../db.js";
import { fetchJson } from "../http.js";
import type { AssetDetail, AssetSummary, LicenseInfo, MediaType, Variant } from "../types.js";
import { orientationOf } from "../types.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "nasa";
const SOURCE_NAME = "NASA Image and Video Library";
/** Keyless: the library does not use api.nasa.gov keys. */
const API_BASE = (process.env.NASA_IMAGES_API_BASE ?? "https://images-api.nasa.gov").replace(/\/$/, "");
const NASA_TYPES: MediaType[] = ["image", "video", "audio"];

const LICENSE: LicenseInfo = {
  id: "NASA-Media-Guidelines",
  name: "NASA media usage guidelines",
  url: "https://www.nasa.gov/nasa-brand-center/images-and-media/",
  commercial_use: null,
  attribution_required: true,
  evidence:
    "NASA media is generally not subject to US copyright, and NASA asks to be acknowledged as the source. Commercial use is allowed only if it does not imply NASA endorsement. Source: https://www.nasa.gov/nasa-brand-center/images-and-media/",
  restrictions: [
    "Implying NASA endorsement of a product or service",
    "Using the NASA insignia or logotype: they are not in the public domain",
    "Commercial use of identifiable people, including current NASA staff, without permission",
    "Third-party material in the library: it is marked with its rights holder, who must be asked",
    "NFTs, cryptocurrency, and attributing AI output to NASA"
  ],
  review: "Check the asset for NASA logos, identifiable people and third-party credits before commercial use."
};

interface NasaData {
  nasa_id: string;
  title?: string;
  description?: string;
  keywords?: string[];
  media_type: string;
  center?: string;
  date_created?: string;
  photographer?: string;
  secondary_creator?: string;
  album?: string[];
}

interface NasaItem {
  href: string;
  data: NasaData[];
  links?: { href: string; rel?: string; render?: string; width?: number; height?: number }[];
}

interface NasaSearch {
  collection?: { items?: NasaItem[] };
}

function https(url: string): string {
  return url.replace(/^http:\/\//, "https://");
}

function rights(meta: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(meta)) {
    if (/copyright|rights|usageterms/i.test(key) && typeof value === "string" && value.trim() && !/public domain|^nasa\b/i.test(value)) {
      return value.trim();
    }
  }
  return undefined;
}

function metaNumber(meta: Record<string, unknown>, pattern: RegExp): number | undefined {
  for (const [key, value] of Object.entries(meta)) {
    if (pattern.test(key)) {
      const number = Number(value);
      if (Number.isFinite(number) && number > 0) return number;
    }
  }
  return undefined;
}

/** NASA metadata durations look like "0:02:03" or "12.5 s". */
function metaDuration(meta: Record<string, unknown>): number | undefined {
  for (const [key, value] of Object.entries(meta)) {
    if (!/:Duration$/.test(key) || typeof value !== "string") continue;
    const clock = value.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
    if (clock) return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    const seconds = value.match(/^([\d.]+)\s*s/);
    if (seconds && Number(seconds[1]) > 0) return Number(seconds[1]);
  }
  return undefined;
}

function toSummary(item: NasaItem, meta?: Record<string, unknown>): AssetSummary {
  const data = item.data[0];
  const mediaType = (NASA_TYPES as string[]).includes(data.media_type) ? (data.media_type as MediaType) : "image";
  const creators = [data.photographer, data.secondary_creator].filter((name): name is string => Boolean(name)).map(name => ({ name }));
  if (data.center) creators.push({ name: `NASA ${data.center}` });
  const stats: AssetSummary["stats"] = {};
  if (data.date_created) stats.created = data.date_created.slice(0, 10);
  let license = LICENSE;
  if (meta) {
    const width = metaNumber(meta, /ImageWidth$/);
    const height = metaNumber(meta, /ImageHeight$/);
    if (width && height) {
      stats.width = width;
      stats.height = height;
      stats.orientation = orientationOf(width, height);
    }
    const fps = metaNumber(meta, /VideoFrameRate$/);
    if (fps) stats.fps = fps;
    const duration = metaDuration(meta);
    if (duration) stats.duration_s = duration;
    const holder = rights(meta);
    if (holder) {
      stats.rights_holder = holder;
      license = { ...LICENSE, commercial_use: false, evidence: `${LICENSE.evidence} This asset's metadata names a rights holder: "${holder}". Ask them before any use beyond NASA's own.` };
    }
  }
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: data.nasa_id,
    title: data.title ?? data.nasa_id,
    media_type: mediaType,
    page_url: `https://images.nasa.gov/details/${encodeURIComponent(data.nasa_id)}`,
    preview_url: item.links?.find(link => link.render === "image")?.href,
    description: data.description?.slice(0, 400),
    tags: data.keywords ?? [],
    categories: [data.center, ...(data.album ?? [])].filter((value): value is string => Boolean(value)),
    creators,
    price: { free: true },
    license,
    attribution_text: `"${data.title ?? data.nasa_id}". Credit: NASA${data.center ? ` (${data.center})` : ""}${data.secondary_creator ? `, ${data.secondary_creator}` : ""}. Source: ${`https://images.nasa.gov/details/${encodeURIComponent(data.nasa_id)}`}`,
    stats
  };
}

/** One variant per rendition in the asset manifest (~orig, ~large, ~mobile...). Captions, metadata and stills of videos are left out. */
function toVariants(files: string[], mediaType: MediaType, nasaId: string): Variant[] {
  const variants: Variant[] = [];
  for (const raw of files) {
    const url = https(raw);
    const name = decodeURIComponent(url.split("/").pop() ?? "");
    const match = name.match(/~([a-z]+)\.([a-z0-9]+)$/i);
    if (!match) continue;
    const [, label, ext] = match;
    const lower = ext.toLowerCase();
    if (mediaType === "video" && !["mp4", "mov", "m4v"].includes(lower)) continue;
    if (mediaType === "audio" && !["mp3", "wav", "m4a", "aac", "flac"].includes(lower)) continue;
    if (mediaType === "image" && !["jpg", "jpeg", "png", "tif", "tiff"].includes(lower)) continue;
    const id = `${mediaType}/${label}/${lower}`;
    if (variants.some(variant => variant.id === id)) continue;
    variants.push({
      id,
      group: mediaType,
      resolution: label,
      file_format: lower,
      main: { path: `nasa-${nasaId.replace(/[^A-Za-z0-9_.-]/g, "_")}~${label}.${lower}`, url },
      includes: [],
      total_size: 0
    });
  }
  const rank = ["orig", "large", "medium", "small", "mobile", "preview", "thumb"];
  const position = (label: string) => (rank.includes(label) ? rank.indexOf(label) : rank.length);
  return variants.sort((a, b) => position(a.resolution) - position(b.resolution));
}

async function cachedJson<T>(key: string, url: string, signal?: AbortSignal): Promise<T> {
  const cached = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
  if (cached) return JSON.parse(cached) as T;
  const data = await fetchJson<T>(url, signal);
  putCachedResponse(SOURCE_ID, key, JSON.stringify(data));
  return data;
}

export const nasa: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://images.nasa.gov",
  mediaTypes: NASA_TYPES,
  queryStyle: "phrase",

  unavailableReason: () => null,

  creditLine: detail => `${detail.attribution_text ?? detail.title}. Follow NASA's media guidelines: ${LICENSE.url}`,

  assetIdFromUrl(url) {
    if (!/(^|\.)images\.nasa\.gov$/.test(url.hostname)) return null;
    const match = url.pathname.match(/\/details[/-]([^/]+)\/?$/);
    return match ? decodeURIComponent(match[1]) : null;
  },

  async search(plan, mediaTypes, limit, _filters, signal) {
    if (!plan.phrase) return null;
    const types = NASA_TYPES.filter(type => mediaTypes.includes(type));
    if (types.length === 0) return null;
    const params = new URLSearchParams({ q: plan.phrase, media_type: types.join(","), page_size: String(Math.min(Math.max(limit, 1), 50)) });
    const data = await cachedJson<NasaSearch>(`search:${params.toString()}`, `${API_BASE}/search?${params.toString()}`, signal);
    const items = (data.collection?.items ?? []).filter(item => item.data?.[0]?.nasa_id);
    for (const item of items) putCachedResponse(SOURCE_ID, `item:${item.data[0].nasa_id}`, JSON.stringify(item));
    return items.map((item, index): CatalogHit => ({ asset: toSummary(item), score: index }));
  },

  async inspect(assetId, signal) {
    if (assetId.length > 200 || /[/?#]/.test(assetId)) throw new Error(`"${assetId}" is not a valid NASA ID.`);
    const id = encodeURIComponent(assetId);
    const cachedItem = getCachedResponse(SOURCE_ID, `item:${assetId}`, CATALOG_TTL_MS);
    const item = cachedItem
      ? (JSON.parse(cachedItem) as NasaItem)
      : (await cachedJson<NasaSearch>(`byid:${assetId}`, `${API_BASE}/search?nasa_id=${id}`, signal)).collection?.items?.[0];
    if (!item) throw new Error(`NASA has no asset with ID "${assetId}". research_assets returns valid IDs.`);
    const manifest = await cachedJson<NasaSearch>(`asset:${assetId}`, `${API_BASE}/asset/${id}`, signal);
    const files = (manifest.collection?.items ?? []).map(entry => entry.href);
    const metaUrl = files.find(file => file.endsWith("/metadata.json"));
    let meta: Record<string, unknown> | undefined;
    if (metaUrl) {
      try {
        meta = await cachedJson<Record<string, unknown>>(`meta:${assetId}`, https(metaUrl), signal);
      } catch {
        // Metadata is optional: size and duration then stay unknown until the file is analyzed
      }
    }
    const summary = toSummary(item, meta);
    const variants = toVariants(files, summary.media_type, assetId);
    const detail: AssetDetail = { ...summary, formats: [...new Set(variants.map(v => v.file_format))], variants };
    return detail;
  }
};
