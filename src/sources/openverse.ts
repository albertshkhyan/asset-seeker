import { CATALOG_TTL_MS } from "../config.js";
import { getCachedResponse, putCachedResponse, type CatalogHit } from "../db.js";
import { HttpError, httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, MediaType, Variant } from "../types.js";
import { orientationOf } from "../types.js";
import { creativeCommons } from "./licenses.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "openverse";
const SOURCE_NAME = "Openverse";
const API_BASE = (process.env.OPENVERSE_API_BASE ?? "https://api.openverse.org/v1").replace(/\/$/, "");

/** Openverse's aspect_ratio filter values for each orientation. */
const ASPECT = { portrait: "tall", landscape: "wide", square: "square" } as const;
const KINDS = { image: "images", audio: "audio" } as const;
type Kind = keyof typeof KINDS;

interface OpenverseItem {
  id: string;
  title?: string;
  foreign_landing_url?: string;
  url?: string;
  creator?: string;
  creator_url?: string;
  license: string;
  license_version?: string;
  license_url?: string;
  provider?: string;
  source?: string;
  filetype?: string | null;
  filesize?: number | null;
  tags?: { name: string }[];
  attribution?: string;
  width?: number;
  height?: number;
  thumbnail?: string | null;
  /** Audio only, in milliseconds. */
  duration?: number;
  alt_files?: { url: string; filetype?: string; filesize?: number }[] | null;
}

let quota: { sustained?: string; limit?: string } | undefined;

/** Anonymous requests: Openverse's key needs an OAuth client ID too, and anonymous access allows 100 a minute, 1,000 a day. */
async function api<T>(pathAndQuery: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await httpGet(`${API_BASE}${pathAndQuery}`, { signal, accept: "application/json" });
  } catch (error) {
    if (error instanceof HttpError && error.status === 429) {
      throw new Error("Openverse throttled anonymous requests (100 a minute, 1,000 a day). Wait, then try again.");
    }
    throw error;
  }
  const sustained = response.headers.get("x-ratelimit-available-anon_sustained");
  if (sustained) quota = { sustained, limit: response.headers.get("x-ratelimit-limit-anon_sustained") ?? undefined };
  return (await response.json()) as T;
}

function extensionOf(item: OpenverseItem): string {
  if (item.filetype) return item.filetype.toLowerCase();
  const match = item.url?.match(/\.([a-z0-9]{2,4})(?:$|\?)/i);
  return match ? match[1].toLowerCase() : "bin";
}

function toSummary(kind: Kind, item: OpenverseItem): AssetSummary {
  const sourceName = item.source ?? item.provider ?? "the source";
  const license = creativeCommons(
    item.license,
    item.license_version,
    item.license_url,
    `Openverse reports this license from ${sourceName}. Openverse indexes, it does not verify: confirm it on the source page.`
  );
  const stats: AssetSummary["stats"] = { indexed_from: sourceName };
  if (item.width && item.height) {
    stats.width = item.width;
    stats.height = item.height;
    stats.orientation = orientationOf(item.width, item.height);
  }
  if (item.duration) stats.duration_s = Math.round(item.duration / 10) / 100;
  if (item.filetype) stats.file_type = item.filetype;
  const tags = [...new Set((item.tags ?? []).map(tag => tag.name))];
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: `${kind}-${item.id}`,
    title: item.title || `Untitled ${kind}`,
    media_type: kind,
    page_url: item.foreign_landing_url ?? `https://openverse.org/${kind}/${item.id}`,
    preview_url: item.thumbnail ?? (kind === "image" ? item.url : undefined),
    media_url: item.url,
    tags,
    categories: [sourceName],
    creators: item.creator ? [{ name: item.creator, url: item.creator_url }] : [],
    price: { free: true },
    license,
    attribution_text: item.attribution,
    stats
  };
}

function toVariants(item: OpenverseItem): Variant[] {
  const variants: Variant[] = [];
  if (item.url) {
    const ext = extensionOf(item);
    const resolution = item.width && item.height ? `${item.width}x${item.height}` : "original";
    variants.push({
      id: `file/${resolution}/${ext}`,
      group: "file",
      resolution,
      file_format: ext,
      main: { path: `openverse-${item.id}.${ext}`, url: item.url, size: item.filesize ?? undefined },
      includes: [],
      total_size: item.filesize ?? 0
    });
  }
  // Alternate files that need a login at the source (e.g. Freesound originals) are left out
  for (const [index, alt] of (item.alt_files ?? []).entries()) {
    if (/\/apiv2\/.*\/download\/?$/.test(alt.url)) continue;
    const ext = (alt.filetype ?? "bin").toLowerCase();
    variants.push({
      id: `alt${index + 1}/original/${ext}`,
      group: `alt${index + 1}`,
      resolution: "original",
      file_format: ext,
      main: { path: `openverse-${item.id}-alt${index + 1}.${ext}`, url: alt.url, size: alt.filesize },
      includes: [],
      total_size: alt.filesize ?? 0
    });
  }
  return variants;
}

function parseId(assetId: string): { kind: Kind; id: string } {
  const match = assetId.match(/^(image|audio)-([0-9a-f-]{36})$/i);
  if (!match) throw new Error(`"${assetId}" is not a valid Openverse asset ID. IDs look like "image-<uuid>" or "audio-<uuid>".`);
  return { kind: match[1].toLowerCase() as Kind, id: match[2].toLowerCase() };
}

export const openverse: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://openverse.org",
  mediaTypes: ["image", "audio"],
  queryStyle: "phrase",

  unavailableReason: () => null,

  status: () => (quota ? `${quota.sustained} of ${quota.limit ?? "1000/day"} anonymous Openverse requests left today` : undefined),

  creditLine: detail => detail.attribution_text ?? `"${detail.title}", found through Openverse (${detail.page_url}).`,

  assetIdFromUrl(url) {
    if (!/(^|\.)openverse\.org$/.test(url.hostname)) return null;
    const match = url.pathname.match(/\/(image|audio)\/([0-9a-f-]{36})\/?$/i);
    return match ? `${match[1].toLowerCase()}-${match[2].toLowerCase()}` : null;
  },

  async search(plan, mediaTypes, limit, filters, signal) {
    if (!plan.phrase) return null;
    const kinds = (Object.keys(KINDS) as Kind[]).filter(kind => mediaTypes.includes(kind as MediaType));
    if (kinds.length === 0) return null;
    const hits: CatalogHit[] = [];
    for (const kind of kinds) {
      const params = new URLSearchParams({ q: plan.phrase, page_size: String(Math.min(Math.max(limit, 1), 20)) });
      if (filters.commercialOnly) params.set("license_type", "commercial");
      if (kind === "image" && filters.orientation) params.set("aspect_ratio", ASPECT[filters.orientation]);
      const key = `search:${kind}:${params.toString()}`;
      const cached = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
      let results: OpenverseItem[];
      if (cached) {
        results = JSON.parse(cached) as OpenverseItem[];
      } else {
        results = (await api<{ results?: OpenverseItem[] }>(`/${KINDS[kind]}/?${params.toString()}`, signal)).results ?? [];
        putCachedResponse(SOURCE_ID, key, JSON.stringify(results));
        for (const item of results) putCachedResponse(SOURCE_ID, `${kind}:${item.id}`, JSON.stringify(item));
      }
      hits.push(...results.map((item, index): CatalogHit => ({ asset: toSummary(kind, item), score: index })));
    }
    return hits;
  },

  async inspect(assetId, signal) {
    const { kind, id } = parseId(assetId);
    const cached = getCachedResponse(SOURCE_ID, `${kind}:${id}`, CATALOG_TTL_MS);
    const item = cached ? (JSON.parse(cached) as OpenverseItem) : await api<OpenverseItem>(`/${KINDS[kind]}/${id}/`, signal);
    if (!cached) putCachedResponse(SOURCE_ID, `${kind}:${id}`, JSON.stringify(item));
    const variants = toVariants(item);
    const detail: AssetDetail = { ...toSummary(kind, item), formats: [...new Set(variants.map(v => v.file_format))], variants };
    return detail;
  }
};
