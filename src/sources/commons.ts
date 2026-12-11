import { CATALOG_TTL_MS } from "../config.js";
import { getCachedResponse, putCachedResponse, type CatalogHit } from "../db.js";
import { HttpError, httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, LicenseInfo, MediaType, Variant } from "../types.js";
import { orientationOf } from "../types.js";
import { creativeCommonsFromUrl } from "./licenses.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "commons";
const SOURCE_NAME = "Wikimedia Commons";
const API_URL = process.env.COMMONS_API_URL ?? "https://commons.wikimedia.org/w/api.php";

/** Commons search keywords that narrow a search to one kind of file. */
const FILETYPE: Partial<Record<MediaType, string>> = { image: "bitmap|drawing", video: "video", audio: "audio" };
const KINDS = Object.keys(FILETYPE) as MediaType[];
const META_FIELDS = [
  "ObjectName",
  "ImageDescription",
  "Categories",
  "Artist",
  "Credit",
  "License",
  "LicenseShortName",
  "LicenseUrl",
  "UsageTerms",
  "AttributionRequired",
  "Restrictions",
  "Copyrighted"
];

const RESTRICTION_TEXT: Record<string, string> = {
  trademarked: "Shows a trademark: trademark law limits some uses, whatever the copyright license says",
  personality: "Shows identifiable people: personality rights can limit commercial use without their consent",
  insignia: "Shows an official insignia whose use may be restricted by law",
  "currency": "Shows currency: some countries restrict reproducing it",
  nazi: "Shows symbols that are restricted by law in some countries",
  "2257": "Subject to record-keeping rules in the United States"
};

interface CommonsImageInfo {
  url?: string;
  descriptionurl?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number;
  mime?: string;
  mediatype?: string;
  thumburl?: string;
  thumbwidth?: number;
  extmetadata?: Record<string, { value?: unknown }>;
}

interface CommonsPage {
  pageid?: number;
  title: string;
  index?: number;
  missing?: boolean;
  imageinfo?: CommonsImageInfo[];
}

/** Commons metadata values are HTML fragments. */
function plain(value: unknown): string {
  return String(value ?? "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** The API appends tracking parameters to file links; they are not part of the file's address. */
function clean(url: string): string {
  return url.replace(/\?utm_[^#]*$/, "");
}

function mediaTypeOf(info: CommonsImageInfo): MediaType | null {
  switch (info.mediatype) {
    case "BITMAP":
    case "DRAWING":
      return "image";
    case "VIDEO":
      return "video";
    case "AUDIO":
      return "audio";
    default:
      return null;
  }
}

function licenseOf(meta: (name: string) => string, pageUrl: string): LicenseInfo | null {
  const shortName = meta("LicenseShortName");
  const licenseUrl = meta("LicenseUrl");
  const code = meta("License").toLowerCase();
  if (!shortName && !licenseUrl && !code) return null;
  const evidence = `The file's Commons page lists "${shortName || code}"${meta("UsageTerms") && meta("UsageTerms") !== shortName ? ` (${meta("UsageTerms")})` : ""}. Commons licenses are entered by uploaders. Source: ${pageUrl}`;
  let license: LicenseInfo;
  if (/creativecommons\.org/i.test(licenseUrl)) {
    license = creativeCommonsFromUrl(licenseUrl.replace(/^http:/, "https:"), evidence);
  } else if (code === "cc0") {
    license = creativeCommonsFromUrl("https://creativecommons.org/publicdomain/zero/1.0/", evidence);
  } else if (code.startsWith("pd") || /public domain/i.test(shortName)) {
    license = {
      id: "Public-Domain",
      name: shortName || "Public domain",
      url: pageUrl,
      commercial_use: true,
      attribution_required: false,
      evidence,
      review: "Public domain status can differ by country. The file page says where and why it applies."
    };
  } else {
    // Commons only accepts licenses that allow commercial use and changes; the conditions still differ
    license = {
      id: (shortName || code).replace(/\s+/g, "-"),
      name: shortName || code,
      url: licenseUrl || pageUrl,
      commercial_use: true,
      attribution_required: meta("AttributionRequired") !== "false",
      evidence: `${evidence} Commons accepts only licenses that allow commercial use: https://commons.wikimedia.org/wiki/Commons:Licensing`,
      review: "Read this license's conditions (credit, share-alike) on the file page."
    };
  }
  const restrictions = meta("Restrictions")
    .split("|")
    .map(flag => flag.trim().toLowerCase())
    .filter(Boolean)
    .map(flag => RESTRICTION_TEXT[flag] ?? `Commons flags a non-copyright restriction: ${flag}`);
  if (restrictions.length > 0) license = { ...license, restrictions: [...(license.restrictions ?? []), ...restrictions] };
  return license;
}

function toSummary(page: CommonsPage): AssetSummary | null {
  const info = page.imageinfo?.[0];
  if (!info?.url || !page.pageid) return null;
  const mediaType = mediaTypeOf(info);
  if (!mediaType) return null;
  const meta = (name: string) => plain(info.extmetadata?.[name]?.value);
  const pageUrl = info.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`;
  const fileName = page.title.replace(/^File:/, "");
  const title = meta("ObjectName") || fileName.replace(/\.[A-Za-z0-9]+$/, "");
  const artist = meta("Artist");
  const license = licenseOf(meta, pageUrl);
  const stats: AssetSummary["stats"] = {};
  if (info.width && info.height && mediaType !== "audio") {
    stats.width = info.width;
    stats.height = info.height;
    stats.orientation = orientationOf(info.width, info.height);
  }
  if (info.duration) stats.duration_s = Math.round(info.duration * 100) / 100;
  if (info.mime) stats.file_type = info.mime;
  if (info.size) stats.size_mb = Math.round((info.size / (1024 * 1024)) * 100) / 100;
  const credit = meta("Credit");
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: String(page.pageid),
    title,
    media_type: mediaType,
    page_url: pageUrl,
    preview_url: info.thumburl ? clean(info.thumburl) : undefined,
    media_url: clean(info.url),
    description: meta("ImageDescription").slice(0, 400) || undefined,
    // Maintenance categories ("Featured pictures", "PD US expired") say nothing about the subject
    tags: meta("Categories")
      .split("|")
      .map(category => category.trim())
      .filter(category => category && !/^(PD|CC|Featured|Quality|Valued|Items with|Files|Media|All |Self-published|Uploaded|License|Pages|Photographs by|Images by)/i.test(category) && !/User:/.test(category))
      .slice(0, 20),
    categories: [],
    creators: artist ? [{ name: artist.slice(0, 120) }] : [],
    price: { free: true },
    license,
    attribution_text: `"${title}"${artist ? ` by ${artist.slice(0, 120)}` : ""}${credit && credit !== artist ? ` (${credit.slice(0, 120)})` : ""}, from Wikimedia Commons (${pageUrl}). License: ${license ? `${license.name}${license.url !== pageUrl ? ` (${license.url})` : ""}` : "not listed"}.`,
    stats
  };
}

function toVariants(page: CommonsPage): Variant[] {
  const info = page.imageinfo?.[0];
  if (!info?.url) return [];
  const fileName = page.title.replace(/^File:/, "").replace(/[^A-Za-z0-9_.()+-]+/g, "_");
  const ext = (fileName.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? "bin").toLowerCase();
  const variants: Variant[] = [
    {
      id: `file/original/${ext}`,
      group: "file",
      resolution: info.width && info.height && info.mediatype !== "AUDIO" ? `${info.width}x${info.height}` : "original",
      file_format: ext,
      main: { path: fileName, url: clean(info.url), size: info.size },
      includes: [],
      total_size: info.size ?? 0
    }
  ];
  // Originals can be very large scans; Commons renders a standard 1280 px copy of every image
  if (mediaTypeOf(info) === "image" && info.thumburl && info.thumbwidth && info.width && info.thumbwidth < info.width) {
    const thumbUrl = clean(info.thumburl);
    const thumbExt = (thumbUrl.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? "jpg").toLowerCase();
    variants.push({
      id: `scaled/${info.thumbwidth}/${thumbExt}`,
      group: "scaled",
      resolution: `${info.thumbwidth}px wide`,
      file_format: thumbExt,
      main: { path: `${fileName.replace(/\.[A-Za-z0-9]+$/, "")}-${info.thumbwidth}px.${thumbExt}`, url: thumbUrl },
      includes: [],
      total_size: 0
    });
  }
  return variants;
}

async function query(params: Record<string, string>, signal?: AbortSignal): Promise<CommonsPage[]> {
  const search = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    prop: "imageinfo",
    iiprop: "url|size|mime|mediatype|extmetadata",
    iiurlwidth: "1280",
    iiextmetadatafilter: META_FIELDS.join("|"),
    ...params
  });
  try {
    const response = await httpGet(`${API_URL}?${search.toString()}`, { signal, accept: "application/json" });
    const body = (await response.json()) as { query?: { pages?: CommonsPage[] }; error?: { info?: string } };
    if (body.error) throw new Error(`Wikimedia Commons rejected the request: ${body.error.info ?? "unknown error"}.`);
    return body.query?.pages ?? [];
  } catch (error) {
    if (error instanceof HttpError && error.status === 429) {
      throw new Error("Wikimedia Commons is rate limiting requests. Wait a minute, then try again. Setting ASSET_SEEKER_CONTACT helps: Wikimedia prefers clients that name a contact.");
    }
    throw error;
  }
}

async function loadPage(assetId: string, signal?: AbortSignal): Promise<CommonsPage> {
  const byTitle = assetId.match(/^title:(File:.+)$/i);
  if (!byTitle && !/^\d+$/.test(assetId)) {
    throw new Error(`"${assetId}" is not a valid Wikimedia Commons ID. Use the numeric page ID from research_assets, or pass the file page's URL.`);
  }
  const key = `page:${assetId}`;
  const cached = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
  if (cached) return JSON.parse(cached) as CommonsPage;
  const pages = await query(byTitle ? { titles: byTitle[1] } : { pageids: assetId }, signal);
  const page = pages[0];
  if (!page || page.missing || !page.imageinfo?.length) {
    throw new Error(`Wikimedia Commons has no file "${assetId}". Check the ID; research_assets returns valid IDs.`);
  }
  putCachedResponse(SOURCE_ID, key, JSON.stringify(page));
  return page;
}

export const commons: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://commons.wikimedia.org",
  mediaTypes: KINDS,
  queryStyle: "phrase",

  unavailableReason: () => null,

  creditLine: detail => detail.attribution_text ?? `"${detail.title}", from Wikimedia Commons (${detail.page_url}).`,

  assetIdFromUrl(url) {
    if (url.hostname !== "commons.wikimedia.org" && url.hostname !== "commons.m.wikimedia.org") return null;
    const curid = url.searchParams.get("curid");
    if (curid && /^\d+$/.test(curid)) return curid;
    const redirect = url.pathname.match(/\/wiki\/Special:Redirect\/page\/(\d+)$/);
    if (redirect) return redirect[1];
    const match = url.pathname.match(/\/wiki\/(File:.+)$/i);
    return match ? `title:${decodeURIComponent(match[1]).replace(/_/g, " ")}` : null;
  },

  async search(plan, mediaTypes, limit, _filters, signal) {
    if (!plan.phrase) return null;
    const kinds = KINDS.filter(kind => mediaTypes.includes(kind));
    if (kinds.length === 0) return null;
    const hits: CatalogHit[] = [];
    for (const kind of kinds) {
      const params = { generator: "search", gsrnamespace: "6", gsrlimit: String(Math.min(Math.max(limit, 1), 20)), gsrsearch: `${plan.phrase} filetype:${FILETYPE[kind]}` };
      const key = `search:${params.gsrsearch}:${params.gsrlimit}`;
      const cached = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
      let pages: CommonsPage[];
      if (cached) {
        pages = JSON.parse(cached) as CommonsPage[];
      } else {
        pages = (await query(params, signal)).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        putCachedResponse(SOURCE_ID, key, JSON.stringify(pages));
        for (const page of pages) if (page.pageid) putCachedResponse(SOURCE_ID, `page:${page.pageid}`, JSON.stringify(page));
      }
      for (const [index, page] of pages.entries()) {
        const asset = toSummary(page);
        if (asset) hits.push({ asset, score: index });
      }
    }
    return hits;
  },

  async inspect(assetId, signal) {
    const page = await loadPage(assetId, signal);
    const summary = toSummary(page);
    if (!summary) throw new Error(`Wikimedia Commons file "${assetId}" is not an image, video or audio file.`);
    const variants = toVariants(page);
    const detail: AssetDetail = { ...summary, formats: [...new Set(variants.map(variant => variant.file_format))], variants };
    return detail;
  }
};
