import { apiCallsLastHour, getCachedResponse, putCachedResponse, reserveApiCall, type CatalogHit } from "../db.js";
import { HttpError, httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, LicenseInfo, Variant } from "../types.js";
import { orientationOf } from "../types.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "coverr";
const SOURCE_NAME = "Coverr";
const API_BASE = (process.env.COVERR_API_BASE ?? "https://api.coverr.co").replace(/\/$/, "");
const KEY_HELP = "Set COVERR_API_KEY (in the environment or this project's .env.local). Keys come from https://coverr.co/developers.";

/** Demo keys allow 50 requests an hour and Coverr sends no quota headers, so AssetSeeker counts locally. */
function perHour(): number {
  const value = Number(process.env.COVERR_REQUESTS_PER_HOUR);
  return Number.isFinite(value) && value > 0 ? value : 50;
}

const LICENSE: LicenseInfo = {
  id: "Coverr-License",
  name: "Coverr License",
  url: "https://coverr.co/license",
  commercial_use: true,
  attribution_required: false,
  evidence:
    "Coverr's license (updated Nov 4, 2026) allows free commercial and personal use without attribution. Apps using a free Demo API key must show a visible \"Videos by Coverr\" link to coverr.co. Source: https://coverr.co/license",
  restrictions: [
    "Selling or giving away the files as they are, or uploading them to other stock sites",
    "Claiming the footage as your own, including through YouTube Content ID",
    "Relying on logos, trademarks, landmarks or private property shown: they are not licensed",
    "Using recognizable people where privacy or publicity rights need their permission",
    "Building a competing stock library or AI-generation service",
    "Training, fine-tuning or evaluating AI models",
    "Bulk downloading the library"
  ]
};

interface CoverrVideo {
  id: string;
  title: string;
  slug?: string;
  description?: string;
  tags?: string[];
  poster?: string;
  thumbnail?: string;
  is_vertical?: boolean;
  is_premium?: boolean;
  is_ai_generated?: boolean;
  aspect_ratio?: string;
  duration?: string | number;
  max_width?: number;
  max_height?: number;
  fps?: number;
  urls?: { mp4?: string; mp4_preview?: string; mp4_download?: string };
}

interface CoverrSearch {
  hits?: CoverrVideo[];
  total?: number;
}

function apiKey(): string | undefined {
  const key = process.env.COVERR_API_KEY?.trim();
  return key ? key : undefined;
}

/** Coverr's file URLs stay the same until midnight UTC, so cached responses expire then. */
function ageSinceMidnightUtc(): number {
  const now = new Date();
  return now.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

async function api<T>(pathAndQuery: string, signal?: AbortSignal, method = "GET"): Promise<T | undefined> {
  const key = apiKey();
  if (!key) throw new Error(`Coverr is not active. ${KEY_HELP}`);
  reserveApiCall(SOURCE_ID, "Coverr", perHour());
  let response: Response;
  try {
    response = await httpGet(`${API_BASE}${pathAndQuery}`, { signal, method, accept: "application/json", headers: { "x-api-key": key } });
  } catch (error) {
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      throw new Error(`Coverr rejected the API key (HTTP ${error.status}). ${KEY_HELP}`);
    }
    if (error instanceof HttpError && error.status === 429) {
      throw new Error("Coverr rate limit reached (Demo keys allow 50 requests an hour). Wait, then try again. Cached searches still work.");
    }
    throw error;
  }
  if (response.status === 204) return undefined;
  return (await response.json()) as T;
}

function toSummary(video: CoverrVideo): AssetSummary {
  const width = video.max_width ?? 0;
  const height = video.max_height ?? 0;
  const duration = Number(video.duration);
  const stats: AssetSummary["stats"] = {};
  if (width && height) {
    stats.width = width;
    stats.height = height;
    stats.orientation = orientationOf(width, height);
  }
  if (video.aspect_ratio) stats.aspect_ratio = video.aspect_ratio;
  if (Number.isFinite(duration)) stats.duration_s = Math.round(duration * 100) / 100;
  if (video.fps) stats.fps = video.fps;
  if (video.is_ai_generated) stats.ai_generated = "yes: Coverr's AI content terms apply";
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: video.id,
    title: video.title,
    media_type: "video",
    page_url: `https://coverr.co/videos/${video.slug ?? video.id}`,
    preview_url: video.poster ?? video.thumbnail,
    media_url: video.urls?.mp4,
    description: video.description,
    tags: video.tags ?? [],
    categories: [],
    creators: [{ name: "Coverr" }],
    price: { free: true },
    license: LICENSE,
    stats
  };
}

/** The main mp4 and the low-resolution preview. The resolution label comes from the file name, e.g. 1080p.mp4. */
function toVariants(video: CoverrVideo): Variant[] {
  const variants: Variant[] = [];
  const add = (group: string, url: string | undefined, fallback: string) => {
    if (!url) return;
    const resolution = new URL(url).pathname.match(/(\d{3,4}p)\.mp4$/)?.[1] ?? fallback;
    variants.push({
      id: `${group}/${resolution}/mp4`,
      group,
      resolution,
      file_format: "mp4",
      main: { path: `coverr-${video.id}-${resolution}.mp4`, url },
      includes: [],
      total_size: 0
    });
  };
  add("mp4", video.urls?.mp4, video.max_width && video.max_height ? `${video.max_width}x${video.max_height}` : "full");
  add("preview", video.urls?.mp4_preview, "preview");
  return variants;
}

function cacheVideo(video: CoverrVideo): void {
  putCachedResponse(SOURCE_ID, `video:${video.id}`, JSON.stringify(video));
}

export const coverr: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://coverr.co",
  mediaTypes: ["video"],
  queryStyle: "phrase",
  attributionNotice: "Videos by Coverr (https://coverr.co)",

  unavailableReason: () => (apiKey() ? null : KEY_HELP),

  status: () => `${Math.max(0, perHour() - apiCallsLastHour(SOURCE_ID))} of ${perHour()} Coverr requests left this hour (counted locally)`,

  creditLine: detail =>
    `"${detail.title}" from Coverr (${detail.page_url}). License: Coverr License (${LICENSE.url}). ` +
    "Attribution is not required for downloads, but apps using a Demo API key must show a visible \"Videos by Coverr\" link to coverr.co.",

  assetIdFromUrl(url) {
    if (!/(^|\.)coverr\.co$/.test(url.hostname) || url.hostname.startsWith("api.")) return null;
    // Page slugs end with the video ID: /videos/year-end-sale-sign-ge03iaulhv
    const match = url.pathname.match(/\/videos\/(?:[^/]*-)?([A-Za-z0-9]{6,})\/?$/);
    return match ? match[1] : null;
  },

  async search(plan, mediaTypes, limit, filters, signal) {
    if (!mediaTypes.includes("video") || !plan.phrase) return null;
    // Free clips only: Demo keys have no premium access, and premium previews are watermarked
    const filter = ["is_premium:false"];
    if (filters.orientation === "portrait") filter.push("is_vertical:true");
    if (filters.orientation === "landscape") filter.push("is_vertical:false");
    const params = new URLSearchParams({
      query: plan.phrase,
      urls: "true",
      page_size: String(Math.min(Math.max(limit, 1), 30)),
      filter: filter.join(",")
    });
    const key = `search:${params.toString()}`;
    const cached = getCachedResponse(SOURCE_ID, key, ageSinceMidnightUtc());
    let data: CoverrSearch;
    if (cached) {
      data = JSON.parse(cached) as CoverrSearch;
    } else {
      data = (await api<CoverrSearch>(`/videos?${params.toString()}`, signal)) ?? {};
      putCachedResponse(SOURCE_ID, key, JSON.stringify(data));
      for (const video of data.hits ?? []) cacheVideo(video);
    }
    return (data.hits ?? [])
      .filter(video => video.is_premium !== true)
      .map((video, index): CatalogHit => ({ asset: toSummary(video), score: index }));
  },

  async inspect(assetId, signal) {
    if (!/^[A-Za-z0-9]{4,40}$/.test(assetId)) {
      throw new Error(`"${assetId}" is not a valid Coverr video ID. IDs look like "ge03iaulhv", the end of the page URL.`);
    }
    const cached = getCachedResponse(SOURCE_ID, `video:${assetId}`, ageSinceMidnightUtc());
    const video = cached ? (JSON.parse(cached) as CoverrVideo) : await api<CoverrVideo>(`/videos/${assetId}?urls=true`, signal);
    if (!video) throw new Error(`Coverr returned no data for video ${assetId}.`);
    if (!cached) cacheVideo(video);
    if (video.is_premium) {
      throw new Error(`Coverr video ${assetId} is premium. Demo keys only get watermarked previews of premium videos, which are not licensed for use.`);
    }
    const variants = toVariants(video);
    const detail: AssetDetail = { ...toSummary(video), formats: variants.length ? ["mp4"] : [], variants };
    return detail;
  },

  /** Coverr's license makes download tracking a condition of API access. */
  async afterDownload(detail, _variantId, signal) {
    try {
      await api<void>(`/videos/${detail.asset_id}/stats/downloads`, signal, "PATCH");
      return "Download reported to Coverr, as its API terms require.";
    } catch (error) {
      return `Could not report the download to Coverr: ${error instanceof Error ? error.message : String(error)} Report it later with PATCH /videos/${detail.asset_id}/stats/downloads.`;
    }
  }
};
