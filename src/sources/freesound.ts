import { CATALOG_TTL_MS } from "../config.js";
import { getCachedResponse, putCachedResponse, type CatalogHit } from "../db.js";
import { HttpError, httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, Variant } from "../types.js";
import { creativeCommonsFromUrl } from "./licenses.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "freesound";
const SOURCE_NAME = "Freesound";
const API_BASE = (process.env.FREESOUND_API_BASE ?? "https://freesound.org/apiv2").replace(/\/$/, "");
const KEY_HELP =
  "Set FREESOUND_API_KEY or FREESOUNDS_CLIENT_SECRET_API_KEY (the \"Client secret/Api key\" from https://freesound.org/apiv2/apply).";
const FIELDS = "id,name,tags,description,license,username,duration,previews,url,filesize,type,channels,samplerate,images";

interface FreesoundSound {
  id: number;
  name: string;
  url: string;
  tags?: string[];
  description?: string;
  license: string;
  username: string;
  duration?: number;
  type?: string;
  channels?: number;
  samplerate?: number;
  filesize?: number;
  previews?: Record<string, string>;
  images?: Record<string, string>;
}

function apiKey(): string | undefined {
  const key = (process.env.FREESOUND_API_KEY ?? process.env.FREESOUNDS_CLIENT_SECRET_API_KEY)?.trim();
  return key ? key : undefined;
}

async function api<T>(pathAndQuery: string, signal?: AbortSignal): Promise<T> {
  const key = apiKey();
  if (!key) throw new Error(`Freesound is not active. ${KEY_HELP}`);
  try {
    // Token auth in a header, so the key never lands in a URL, a cache key or a log
    const response = await httpGet(`${API_BASE}${pathAndQuery}`, { signal, accept: "application/json", headers: { Authorization: `Token ${key}` } });
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      throw new Error(`Freesound rejected the API key (HTTP ${error.status}). ${KEY_HELP}`);
    }
    if (error instanceof HttpError && error.status === 429) {
      throw new Error("Freesound throttled the request (limits are per user, e.g. 60 a minute, 2,000 a day). Wait, then try again.");
    }
    throw error;
  }
}

function toSummary(sound: FreesoundSound): AssetSummary {
  const stats: AssetSummary["stats"] = {};
  if (sound.duration !== undefined) stats.duration_s = Math.round(sound.duration * 100) / 100;
  if (sound.channels) stats.channels = sound.channels;
  if (sound.samplerate) stats.sample_rate = sound.samplerate;
  if (sound.type) stats.original_format = sound.type;
  if (sound.filesize) stats.original_bytes = sound.filesize;
  const license = creativeCommonsFromUrl(sound.license, `Freesound lists this sound under ${sound.license}.`);
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: String(sound.id),
    title: sound.name,
    media_type: "audio",
    page_url: sound.url,
    preview_url: sound.images?.waveform_m,
    media_url: sound.previews?.["preview-hq-mp3"],
    description: sound.description?.slice(0, 400),
    tags: sound.tags ?? [],
    categories: [],
    creators: [{ name: sound.username, role: "sound creator", url: `https://freesound.org/people/${encodeURIComponent(sound.username)}/` }],
    price: { free: true },
    license,
    attribution_text: `"${sound.name}" by ${sound.username} (${sound.url}), from Freesound. License: ${license.name} (${license.url}).`,
    stats
  };
}

/** Preview renditions only: Freesound serves originals to OAuth2-logged-in users, not to API keys. */
function toVariants(sound: FreesoundSound): Variant[] {
  const order = ["preview-hq-mp3", "preview-hq-ogg", "preview-lq-mp3", "preview-lq-ogg"];
  return order
    .filter(name => sound.previews?.[name])
    .map(name => {
      const [, quality, ext] = name.split("-");
      return {
        id: `preview/${quality}/${ext}`,
        group: "preview",
        resolution: quality,
        file_format: ext,
        main: { path: `freesound-${sound.id}-${quality}.${ext}`, url: sound.previews![name] },
        includes: [],
        total_size: 0
      };
    });
}

function cacheSound(sound: FreesoundSound): void {
  putCachedResponse(SOURCE_ID, `sound:${sound.id}`, JSON.stringify(sound));
}

export const freesound: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://freesound.org",
  mediaTypes: ["audio"],
  queryStyle: "phrase",
  attributionNotice: "Sounds from Freesound (https://freesound.org). Credit creators as each sound's license requires.",

  unavailableReason: () => (apiKey() ? null : KEY_HELP),

  status: () =>
    "Freesound's API terms allow free API use for non-commercial purposes only; commercial use needs an agreement with Freesound. Downloads are MP3/OGG previews: originals need an OAuth2 login",

  creditLine: detail => detail.attribution_text ?? `"${detail.title}" from Freesound (${detail.page_url}).`,

  assetIdFromUrl(url) {
    if (!/(^|\.)freesound\.org$/.test(url.hostname)) return null;
    const match = url.pathname.match(/\/sounds\/(\d+)\/?$/) ?? url.pathname.match(/^\/s\/(\d+)\/?$/);
    return match ? match[1] : null;
  },

  async search(plan, mediaTypes, limit, _filters, signal) {
    if (!mediaTypes.includes("audio") || !plan.phrase) return null;
    const params = new URLSearchParams({ query: plan.phrase, fields: FIELDS, page_size: String(Math.min(Math.max(limit, 1), 50)) });
    const key = `search:${params.toString()}`;
    const cached = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
    let results: FreesoundSound[];
    if (cached) {
      results = JSON.parse(cached) as FreesoundSound[];
    } else {
      results = (await api<{ results?: FreesoundSound[] }>(`/search/?${params.toString()}`, signal)).results ?? [];
      putCachedResponse(SOURCE_ID, key, JSON.stringify(results));
      for (const sound of results) cacheSound(sound);
    }
    return results.map((sound, index): CatalogHit => ({ asset: toSummary(sound), score: index }));
  },

  async inspect(assetId, signal) {
    if (!/^\d+$/.test(assetId)) throw new Error(`"${assetId}" is not a valid Freesound sound ID. IDs are numbers.`);
    const cached = getCachedResponse(SOURCE_ID, `sound:${assetId}`, CATALOG_TTL_MS);
    const sound = cached ? (JSON.parse(cached) as FreesoundSound) : await api<FreesoundSound>(`/sounds/${assetId}/?fields=${FIELDS}`, signal);
    if (!cached) cacheSound(sound);
    const variants = toVariants(sound);
    const detail: AssetDetail = { ...toSummary(sound), formats: [...new Set(variants.map(v => v.file_format))], variants };
    return detail;
  }
};
