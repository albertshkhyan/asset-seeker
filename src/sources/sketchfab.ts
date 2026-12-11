import { CATALOG_TTL_MS } from "../config.js";
import { getCachedResponse, putCachedResponse, type CatalogHit } from "../db.js";
import { HttpError, httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, LicenseInfo, Variant } from "../types.js";
import { creativeCommons } from "./licenses.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "sketchfab";
const SOURCE_NAME = "Sketchfab";
const API_BASE = (process.env.SKETCHFAB_API_BASE ?? "https://api.sketchfab.com/v3").replace(/\/$/, "");
const KEY_HELP =
  "Set SKETCHFAB_API_KEY (in the environment or this project's .env.local) to your API token from https://sketchfab.com/settings/password.";

/** Sketchfab search results carry only the license label; these are its Creative Commons codes. */
const CC_BY_LABEL: Record<string, string> = {
  "CC Attribution": "by",
  "CC Attribution-ShareAlike": "by-sa",
  "CC Attribution-NoDerivs": "by-nd",
  "CC Attribution-NonCommercial": "by-nc",
  "CC Attribution-NonCommercial-ShareAlike": "by-nc-sa",
  "CC Attribution-NonCommercial-NoDerivs": "by-nc-nd",
  "CC0 Public Domain": "cc0"
};

interface SketchfabArchive {
  size?: number | null;
  faceCount?: number | null;
  textureMaxResolution?: number | null;
}

interface SketchfabModel {
  uid: string;
  name: string;
  description?: string;
  viewerUrl: string;
  isDownloadable?: boolean;
  isAgeRestricted?: boolean;
  animationCount?: number;
  faceCount?: number;
  vertexCount?: number;
  likeCount?: number;
  tags?: { name?: string; slug?: string }[];
  categories?: { name?: string }[];
  thumbnails?: { images?: { url: string; width: number }[] };
  user?: { username?: string; displayName?: string; profileUrl?: string };
  license?: { label?: string; slug?: string; url?: string } | null;
  archives?: Record<string, SketchfabArchive | null>;
  /** Set by AssetSeeker when the model came from a search that used Sketchfab's rigged filter. */
  _rigged?: boolean;
}

interface SketchfabDownload {
  [format: string]: { url?: string; size?: number; expires?: number } | undefined;
}

function apiKey(): string | undefined {
  const key = process.env.SKETCHFAB_API_KEY?.trim();
  return key ? key : undefined;
}

function licenseOf(model: SketchfabModel): LicenseInfo | null {
  const label = model.license?.label;
  if (!label) return null;
  const code = model.license?.slug && model.license.slug in { by: 1, "by-sa": 1, "by-nd": 1, "by-nc": 1, "by-nc-sa": 1, "by-nc-nd": 1, cc0: 1 } ? model.license.slug : CC_BY_LABEL[label];
  let license: LicenseInfo;
  if (code) {
    const url = code === "cc0" ? "https://creativecommons.org/publicdomain/zero/1.0/" : `https://creativecommons.org/licenses/${code}/4.0/`;
    license = creativeCommons(code, code === "cc0" ? "1.0" : "4.0", url, `Sketchfab lists this model as "${label}". Source: https://sketchfab.com/models/${model.uid}`);
  } else {
    license = {
      id: `Sketchfab-${label.replace(/\s+/g, "-")}`,
      name: `Sketchfab ${label} license`,
      url: "https://sketchfab.com/licenses",
      commercial_use: null,
      attribution_required: null,
      evidence: `Sketchfab lists this model as "${label}". Its terms were not read. Source: https://sketchfab.com/licenses`,
      review: "Read Sketchfab's license page for this license type."
    };
  }
  if ((model.tags ?? []).some(tag => (tag.slug ?? tag.name ?? "").toLowerCase() === "noai")) {
    license = { ...license, restrictions: [...(license.restrictions ?? []), "The creator tagged this model NoAI: not for AI training or generative use"] };
  }
  return license;
}

function toSummary(model: SketchfabModel): AssetSummary {
  const stats: AssetSummary["stats"] = {};
  if (model.faceCount) stats.faces = model.faceCount;
  if (model.vertexCount) stats.vertices = model.vertexCount;
  if (model.animationCount !== undefined) stats.animations = model.animationCount;
  if (model._rigged) stats.rigged = "matched Sketchfab's rigged filter";
  if (model.likeCount) stats.likes = model.likeCount;
  const images = [...(model.thumbnails?.images ?? [])].sort((a, b) => a.width - b.width);
  const author = model.user?.displayName || model.user?.username || "unknown author";
  const license = licenseOf(model);
  // Search results carry a placeholder slug ("none-<uid>"); the short form always resolves
  const pageUrl = !model.viewerUrl || /\/none-[0-9a-f]{32}$/i.test(model.viewerUrl) ? `https://sketchfab.com/models/${model.uid}` : model.viewerUrl;
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: model.uid,
    title: model.name,
    media_type: "3d_model",
    page_url: pageUrl,
    preview_url: (images.find(image => image.width >= 640) ?? images[images.length - 1])?.url,
    description: model.description?.slice(0, 400),
    tags: (model.tags ?? []).map(tag => tag.name ?? tag.slug ?? "").filter(Boolean),
    categories: (model.categories ?? []).map(category => category.name ?? "").filter(Boolean),
    creators: [{ name: author, url: model.user?.profileUrl }],
    price: { free: true },
    license,
    attribution_text: `"${model.name}" (${pageUrl}) by ${author}${model.user?.profileUrl ? ` (${model.user.profileUrl})` : ""}, from Sketchfab. License: ${license ? `${license.name} (${license.url})` : "not listed"}.`,
    stats
  };
}

/** GLB first: it is one file that analyze_asset_file reads. glTF and source arrive as ZIP archives. */
const FORMATS = [
  { key: "glb", ext: "glb", format: "glb" },
  { key: "usdz", ext: "usdz", format: "usdz" },
  { key: "gltf", ext: "zip", format: "gltf" },
  { key: "source", ext: "zip", format: "source" }
] as const;

function toVariants(model: SketchfabModel): Variant[] {
  if (model.isDownloadable === false) return [];
  return FORMATS.filter(entry => !model.archives || model.archives[entry.key]).map(entry => {
    const size = model.archives?.[entry.key]?.size ?? 0;
    return {
      id: `${entry.key}/original/${entry.ext}`,
      group: entry.key,
      resolution: "original",
      file_format: entry.format,
      // The link is fetched at download time: Sketchfab's links last 5 minutes and must not be cached
      main: { path: `sketchfab-${model.uid}${entry.key === "glb" || entry.key === "usdz" ? "" : `-${entry.key}`}.${entry.ext}`, url: "", size: size || undefined },
      includes: [],
      total_size: size
    };
  });
}

async function api<T>(pathAndQuery: string, withKey: boolean, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (withKey) {
    const key = apiKey();
    if (!key) throw new Error(`Sketchfab downloads need an API token. ${KEY_HELP}`);
    headers.Authorization = `Token ${key}`;
  }
  try {
    const response = await httpGet(`${API_BASE}${pathAndQuery}`, { signal, accept: "application/json", headers });
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      throw new Error(
        withKey
          ? `Sketchfab refused the download (HTTP ${error.status}). The token may be wrong, or the model is not downloadable. ${KEY_HELP}`
          : `Sketchfab refused the request (HTTP ${error.status}).`
      );
    }
    if (error instanceof HttpError && error.status === 429) {
      throw new Error("Sketchfab is rate limiting requests. Wait a few minutes, then try again. Cached searches still work.");
    }
    throw error;
  }
}

export const sketchfab: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://sketchfab.com",
  mediaTypes: ["3d_model"],
  queryStyle: "phrase",
  attributionNotice: "3D models provided by Sketchfab (https://sketchfab.com). Credit each author and show the model's license.",

  // Search and inspect are public; only downloads need the token
  unavailableReason: () => null,

  status: () => (apiKey() ? undefined : "Search works without a key; downloads need SKETCHFAB_API_KEY"),

  creditLine: detail => `${detail.attribution_text ?? detail.title} The license and credit must travel with the model wherever it is used.`,

  assetIdFromUrl(url) {
    if (!/(^|\.)sketchfab\.com$/.test(url.hostname) || url.hostname.startsWith("api.")) return null;
    const match = url.pathname.match(/\/(?:3d-models|models)\/(?:[^/]*-)?([0-9a-f]{32})(?:\/|$)/i);
    return match ? match[1].toLowerCase() : null;
  },

  async search(plan, mediaTypes, limit, filters, signal) {
    if (!mediaTypes.includes("3d_model") || !plan.phrase) return null;
    const params = new URLSearchParams({ type: "models", q: plan.phrase, downloadable: "true", count: String(Math.min(Math.max(limit, 1), 24)) });
    if (filters.animated) params.set("animated", "true");
    if (filters.rigged) params.set("rigged", "true");
    const key = `search:${params.toString()}`;
    const cached = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
    let models: SketchfabModel[];
    if (cached) {
      models = JSON.parse(cached) as SketchfabModel[];
    } else {
      models = (await api<{ results?: SketchfabModel[] }>(`/search?${params.toString()}`, false, signal)).results ?? [];
      if (filters.rigged) for (const model of models) model._rigged = true;
      putCachedResponse(SOURCE_ID, key, JSON.stringify(models));
      for (const model of models) putCachedResponse(SOURCE_ID, `model:${model.uid}`, JSON.stringify(model));
    }
    return models
      .filter(model => model.isDownloadable !== false && !model.isAgeRestricted)
      // Store and editorial licenses are not free downloads
      .filter(model => !["Standard", "Editorial"].includes(model.license?.label ?? ""))
      .map((model, index): CatalogHit => ({ asset: toSummary(model), score: index }));
  },

  async inspect(assetId, signal) {
    if (!/^[0-9a-f]{32}$/i.test(assetId)) {
      throw new Error(`"${assetId}" is not a valid Sketchfab model ID. IDs are the 32 characters at the end of the model's URL.`);
    }
    const cached = getCachedResponse(SOURCE_ID, `model:${assetId}`, CATALOG_TTL_MS);
    const model = cached ? (JSON.parse(cached) as SketchfabModel) : await api<SketchfabModel>(`/models/${assetId}`, false, signal);
    if (!cached) putCachedResponse(SOURCE_ID, `model:${assetId}`, JSON.stringify(model));
    const variants = toVariants(model);
    const detail: AssetDetail = { ...toSummary(model), formats: variants.map(variant => variant.file_format), variants };
    return detail;
  },

  /** One authenticated request per download; the short-lived links it returns are used once and never stored. */
  async resolveFiles(detail, variant, signal) {
    const links = await api<SketchfabDownload>(`/models/${detail.asset_id}/download`, true, signal);
    const link = links[variant.group];
    if (!link?.url) {
      const offered = Object.keys(links).filter(format => links[format]?.url);
      throw new Error(`Sketchfab offers no "${variant.group}" file for this model. Available: ${offered.join(", ") || "none"}.`);
    }
    return { ...variant, main: { ...variant.main, url: link.url, size: link.size }, total_size: link.size ?? variant.total_size };
  }
};
