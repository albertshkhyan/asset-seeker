import { CATALOG_TTL_MS } from "../config.js";
import { getCachedResponse, putCachedResponse, type CatalogHit } from "../db.js";
import { HttpError, httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, LicenseInfo, Variant } from "../types.js";
import { orientationOf } from "../types.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "pexels";
const SOURCE_NAME = "Pexels";
/** Override for tests and proxies. Pexels documents the /v1/videos paths; the older /videos paths are being retired. */
const API_BASE = (process.env.PEXELS_API_BASE ?? "https://api.pexels.com/v1").replace(/\/$/, "");
const KEY_HELP = "Set PEXELS_API_KEY to your Pexels API key. Any Pexels account can request one at https://www.pexels.com/api/.";

const LICENSE: LicenseInfo = {
  id: "Pexels-License",
  name: "Pexels License",
  url: "https://www.pexels.com/license/",
  commercial_use: true,
  attribution_required: false,
  evidence: "The Pexels License allows free commercial use and modification, without attribution. Source: https://www.pexels.com/license/",
  restrictions: [
    "Selling unaltered copies, e.g. as a poster or print",
    "Implying that people or brands shown endorse your product",
    "Showing identifiable people in a bad or offensive light",
    "Redistributing on other stock or wallpaper platforms",
    "Using it in a trademark, business name or service mark"
  ]
};

interface PexelsVideoFile {
  id: number;
  quality: string | null;
  file_type: string | null;
  width: number | null;
  height: number | null;
  fps?: number | null;
  link: string;
}

interface PexelsVideo {
  id: number;
  width: number;
  height: number;
  url: string;
  image?: string;
  duration: number;
  user?: { id: number; name: string; url: string };
  video_files?: PexelsVideoFile[];
  /** Present in responses but not documented; used only when it holds strings. */
  tags?: unknown[];
}

interface PexelsSearchResponse {
  total_results?: number;
  videos?: PexelsVideo[];
}

/** Pexels' size filter sets a minimum: small is HD, medium is Full HD, large is 4K. */
const SIZE_FILTER = { hd: "small", full_hd: "medium", "4k": "large" } as const;

let quota: { remaining: number; limit?: number } | undefined;

function apiKey(): string | undefined {
  const key = process.env.PEXELS_API_KEY?.trim();
  return key ? key : undefined;
}

async function api<T>(pathAndQuery: string, signal?: AbortSignal): Promise<T> {
  const key = apiKey();
  if (!key) throw new Error(`Pexels is not active. ${KEY_HELP}`);
  let response: Response;
  try {
    // Pexels takes the raw key in Authorization, without a "Bearer" prefix
    response = await httpGet(`${API_BASE}${pathAndQuery}`, { signal, accept: "application/json", headers: { Authorization: key } });
  } catch (error) {
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      throw new Error(`Pexels rejected the API key (HTTP ${error.status}). ${KEY_HELP}`);
    }
    if (error instanceof HttpError && error.status === 429) {
      throw new Error("Pexels rate limit reached (by default 200 requests an hour, 20,000 a month). Wait, then try again. Cached searches still work.");
    }
    throw error;
  }
  const remaining = Number(response.headers.get("x-ratelimit-remaining"));
  const limit = Number(response.headers.get("x-ratelimit-limit"));
  if (response.headers.has("x-ratelimit-remaining") && Number.isFinite(remaining)) {
    quota = { remaining, limit: Number.isFinite(limit) && limit > 0 ? limit : undefined };
  }
  return (await response.json()) as T;
}

/** Pexels videos have no title field; the page URL slug carries the description, e.g. /video/gold-coins-falling-1001/. */
function titleFromUrl(url: string, id: number): string {
  let slug = "";
  try {
    slug = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
  } catch {
    // Fall through to the generic title
  }
  const words = slug.replace(new RegExp(`-?${id}$`), "").split("-").filter(Boolean);
  if (words.length === 0) return `Pexels video ${id}`;
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function maxFps(video: PexelsVideo): number | undefined {
  const rates = (video.video_files ?? []).map(file => file.fps ?? 0).filter(rate => rate > 0);
  return rates.length ? Math.round(Math.max(...rates) * 1000) / 1000 : undefined;
}

function toSummary(video: PexelsVideo): AssetSummary {
  const stats: AssetSummary["stats"] = {
    width: video.width,
    height: video.height,
    orientation: orientationOf(video.width, video.height),
    duration_s: video.duration
  };
  const fps = maxFps(video);
  if (fps) stats.fps = fps;
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: String(video.id),
    title: titleFromUrl(video.url, video.id),
    media_type: "video",
    page_url: video.url,
    preview_url: video.image,
    tags: (video.tags ?? []).filter((tag): tag is string => typeof tag === "string"),
    categories: [],
    creators: video.user ? [{ name: video.user.name, role: "videographer", url: video.user.url }] : [],
    price: { free: true },
    license: LICENSE,
    stats
  };
}

/** One variant per rendition, largest first. HLS playlists are skipped: they are streams, not files. */
function toVariants(video: PexelsVideo): Variant[] {
  const files = (video.video_files ?? [])
    .filter(file => file.link && file.width && file.height && file.quality !== "hls" && (file.file_type ?? "").startsWith("video/"))
    .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0));
  const used = new Set<string>();
  return files.map(file => {
    const ext = (file.file_type ?? "video/mp4").split("/")[1] ?? "mp4";
    const quality = file.quality ?? "file";
    let resolution = `${file.width}x${file.height}`;
    if (used.has(`${quality}/${resolution}/${ext}`)) resolution = `${resolution}-${file.id}`;
    const id = `${quality}/${resolution}/${ext}`;
    used.add(id);
    const fps = file.fps ? `-${Math.round(file.fps)}fps` : "";
    return {
      id,
      group: quality,
      resolution,
      file_format: ext,
      main: { path: `pexels-${video.id}-${file.width}x${file.height}${fps}.${ext}`, url: file.link },
      includes: [],
      total_size: 0
    };
  });
}

function cacheVideo(video: PexelsVideo): void {
  putCachedResponse(SOURCE_ID, `video:${video.id}`, JSON.stringify(video));
}

export const pexels: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://www.pexels.com",
  mediaTypes: ["video"],
  queryStyle: "phrase",
  attributionNotice: "Videos provided by Pexels (https://www.pexels.com)",

  unavailableReason: () => (apiKey() ? null : KEY_HELP),

  status: () => (quota ? `${quota.remaining}${quota.limit ? ` of ${quota.limit}` : ""} Pexels API requests left this month` : undefined),

  creditLine: detail => {
    const creator = detail.creators[0]?.name ?? "unknown videographer";
    return `Video by ${creator} on Pexels (${detail.page_url}). License: Pexels License (${LICENSE.url}). Attribution is not required but appreciated.`;
  },

  assetIdFromUrl(url) {
    if (!/(^|\.)pexels\.com$/.test(url.hostname)) return null;
    const match = url.pathname.match(/\/video\/(?:[^/]*-)?(\d+)\/?$/);
    return match ? match[1] : null;
  },

  async search(plan, mediaTypes, limit, filters, signal) {
    if (!mediaTypes.includes("video") || !plan.phrase) return null;
    const params = new URLSearchParams({ query: plan.phrase, per_page: String(Math.min(Math.max(limit, 1), 40)) });
    if (filters.orientation) params.set("orientation", filters.orientation);
    if (filters.minResolution) params.set("size", SIZE_FILTER[filters.minResolution]);
    const key = `search:${params.toString()}`;
    const cached = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
    let data: PexelsSearchResponse;
    if (cached) {
      data = JSON.parse(cached) as PexelsSearchResponse;
    } else {
      data = await api<PexelsSearchResponse>(`/videos/search?${params.toString()}`, signal);
      putCachedResponse(SOURCE_ID, key, JSON.stringify(data));
      for (const video of data.videos ?? []) cacheVideo(video);
    }
    // Pexels returns results in relevance order; keep that order as the score (lower is better)
    return (data.videos ?? []).map((video, index): CatalogHit => ({ asset: toSummary(video), score: index }));
  },

  async inspect(assetId, signal) {
    if (!/^\d+$/.test(assetId)) {
      throw new Error(`"${assetId}" is not a valid Pexels video ID. IDs are numbers, the last part of the page URL.`);
    }
    const cached = getCachedResponse(SOURCE_ID, `video:${assetId}`, CATALOG_TTL_MS);
    const video = cached ? (JSON.parse(cached) as PexelsVideo) : await api<PexelsVideo>(`/videos/videos/${assetId}`, signal);
    if (!cached) cacheVideo(video);
    const variants = toVariants(video);
    const detail: AssetDetail = {
      ...toSummary(video),
      formats: [...new Set(variants.map(variant => variant.file_format))],
      variants
    };
    return detail;
  }
};
