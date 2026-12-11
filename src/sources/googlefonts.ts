import { CATALOG_TTL_MS } from "../config.js";
import { catalogAge, getCachedResponse, putCachedResponse, replaceCatalog, searchCatalog } from "../db.js";
import { HttpError, httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, FileEntry, LicenseInfo, Variant } from "../types.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "googlefonts";
const SOURCE_NAME = "Google Fonts";
/** Both endpoints are the ones fonts.google.com itself uses. They are keyless and undocumented, so they may change. */
const SITE = (process.env.GOOGLE_FONTS_BASE ?? "https://fonts.google.com").replace(/\/$/, "");
const FAQ = "https://developers.google.com/fonts/faq";

interface FamilyMetadata {
  family: string;
  category?: string;
  stroke?: string | null;
  classifications?: string[];
  subsets?: string[];
  fonts?: Record<string, unknown>;
  axes?: { tag: string; min?: number; max?: number }[];
  designers?: string[];
  popularity?: number;
  lastModified?: string;
  isOpenSource?: boolean;
  colorCapabilities?: string[];
}

interface DownloadList {
  manifest?: {
    files?: { filename: string; contents: string }[];
    fileRefs?: { filename: string; url: string }[];
  };
}

/** Until a family is inspected its exact license is not known: the catalog only says it is open source. */
const CATALOG_LICENSE: LicenseInfo = {
  id: "Google-Fonts-open-source",
  name: "Open-source font license (SIL OFL 1.1, Apache 2.0 or Ubuntu Font Licence)",
  url: FAQ,
  commercial_use: true,
  attribution_required: false,
  evidence: `Google Fonts lists this family as open source. Its FAQ says the catalog's open-source fonts may be used in commercial products. inspect_asset reads the family's own license file. Source: ${FAQ}`,
  restrictions: ["Keep the license file with the font files when you bundle or redistribute them", "The font files may not be sold on their own"]
};

const KNOWN_LICENSES: { file: RegExp; test?: RegExp; license: Omit<LicenseInfo, "evidence"> }[] = [
  {
    file: /^OFL\.txt$/i,
    license: {
      id: "OFL-1.1",
      name: "SIL Open Font License 1.1",
      url: "https://openfontlicense.org",
      commercial_use: true,
      attribution_required: false,
      restrictions: [
        "Keep the copyright notice and license with the font files when you bundle or redistribute them",
        "The font files may not be sold on their own",
        "Modified versions must stay under the OFL and may not use a Reserved Font Name"
      ]
    }
  },
  {
    file: /^LICENSE\.txt$/i,
    test: /Apache License/i,
    license: {
      id: "Apache-2.0",
      name: "Apache License 2.0",
      url: "https://www.apache.org/licenses/LICENSE-2.0",
      commercial_use: true,
      attribution_required: false,
      restrictions: ["Keep the license and any notices with the font files when you redistribute them", "State the changes you make to the files"]
    }
  },
  {
    file: /^UFL\.txt$/i,
    license: {
      id: "UFL-1.0",
      name: "Ubuntu Font Licence 1.0",
      url: "https://ubuntu.com/legal/font-licence",
      commercial_use: true,
      attribution_required: false,
      restrictions: ["Keep the licence with the font files when you redistribute them", "Modified versions must be renamed and stay under the same licence"]
    }
  }
];

const idOf = (family: string) => family.replace(/ /g, "_");
const familyOf = (assetId: string) => assetId.replace(/_/g, " ");
const pageUrl = (family: string) => `https://fonts.google.com/specimen/${family.replace(/ /g, "+")}`;

function toSummary(meta: FamilyMetadata): AssetSummary {
  const styles = Object.keys(meta.fonts ?? {});
  const axes = (meta.axes ?? []).map(axis => axis.tag);
  const subsets = (meta.subsets ?? []).filter(subset => subset !== "menu");
  const stats: AssetSummary["stats"] = { styles: styles.length };
  if (styles.length > 0) stats.weights = [...new Set(styles.map(style => style.replace(/i$/, "")))].join(", ");
  if (styles.some(style => style.endsWith("i"))) stats.italics = "yes";
  if (axes.length > 0) stats.variable_axes = axes.join(", ");
  if (meta.popularity) stats.popularity_rank = meta.popularity;
  if (meta.lastModified) stats.last_modified = meta.lastModified;
  const kind = [...new Set([meta.category, meta.stroke].filter((value): value is string => Boolean(value)))];
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: idOf(meta.family),
    title: meta.family,
    media_type: "font",
    page_url: pageUrl(meta.family),
    description: `${kind.join(", ") || "Font"} family with ${styles.length} style(s)${axes.length ? `, variable (${axes.join(", ")})` : ""}. Scripts: ${subsets.join(", ") || "not listed"}.`,
    tags: [...kind, ...(meta.classifications ?? []), ...(axes.length ? ["variable"] : []), ...(meta.colorCapabilities?.length ? ["color"] : []), ...subsets],
    categories: kind,
    creators: (meta.designers ?? []).map(name => ({ name, role: "designer" })),
    price: { free: true },
    license: CATALOG_LICENSE,
    stats
  };
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await httpGet(url, { signal, accept: "application/json" });
  const text = await response.text();
  // Google prefixes some JSON responses with )]}' to stop them being run as scripts
  const start = text.indexOf("{");
  if (start < 0) throw new Error("Google Fonts returned something other than JSON. Its site endpoints are undocumented and may have changed.");
  return JSON.parse(text.slice(start)) as T;
}

async function ensureCatalog(signal?: AbortSignal): Promise<void> {
  const age = catalogAge(SOURCE_ID, "font");
  if (age !== undefined && age < CATALOG_TTL_MS) return;
  try {
    const data = await getJson<{ familyMetadataList?: FamilyMetadata[] }>(`${SITE}/metadata/fonts`, signal);
    const families = (data.familyMetadataList ?? []).filter(meta => meta.family && meta.isOpenSource !== false);
    if (families.length === 0) throw new Error("Google Fonts returned an empty font list.");
    replaceCatalog(SOURCE_ID, "font", families.map(toSummary));
    putCachedResponse(SOURCE_ID, "catalog", JSON.stringify(Object.fromEntries(families.map(meta => [idOf(meta.family), meta]))));
  } catch (error) {
    // A stale catalog is still useful; only fail when there is none at all
    if (age === undefined) throw error;
  }
}

function familyMeta(assetId: string): FamilyMetadata | undefined {
  const cached = getCachedResponse(SOURCE_ID, "catalog", Number.MAX_SAFE_INTEGER);
  return cached ? (JSON.parse(cached) as Record<string, FamilyMetadata>)[assetId] : undefined;
}

function licenseFrom(files: { filename: string; contents: string }[], page: string): LicenseInfo {
  for (const file of files) {
    const known = KNOWN_LICENSES.find(entry => entry.file.test(file.filename) && (!entry.test || entry.test.test(file.contents.slice(0, 400))));
    if (known) {
      return { ...known.license, evidence: `The family's download from Google Fonts includes ${file.filename} (${known.license.name}). Source: ${page}` };
    }
  }
  return {
    ...CATALOG_LICENSE,
    commercial_use: null,
    evidence: `The family's download lists no license file AssetSeeker recognizes (${files.map(file => file.filename).join(", ") || "no text files"}). Source: ${page}`,
    review: "Open the family's License tab on Google Fonts."
  };
}

/** License and readme text arrives inline, not as a link: a data URL lets the downloader write it like any other file. */
function inlineEntry(file: { filename: string; contents: string }): FileEntry {
  const bytes = Buffer.from(file.contents, "utf8");
  return { path: file.filename, url: `data:text/plain;base64,${bytes.toString("base64")}`, size: bytes.length };
}

function toVariants(list: DownloadList): Variant[] {
  const refs = (list.manifest?.fileRefs ?? []).filter(ref => /^https:\/\//.test(ref.url) && /\.(ttf|otf)$/i.test(ref.filename));
  const texts = (list.manifest?.files ?? []).map(inlineEntry);
  const groups: { id: string; label: string; refs: typeof refs }[] = [];
  const variable = refs.filter(ref => !ref.filename.includes("/"));
  const fixed = refs.filter(ref => ref.filename.startsWith("static/"));
  if (variable.length > 0 && fixed.length > 0) {
    groups.push({ id: "static", label: "static styles", refs: fixed }, { id: "variable", label: "variable font", refs: variable });
  }
  groups.push({ id: "family", label: "every file", refs });
  return groups
    .filter(group => group.refs.length > 0)
    .map(group => {
      const main = group.refs.find(ref => /-Regular\.(ttf|otf)$/i.test(ref.filename)) ?? group.refs[0];
      const entry = (ref: (typeof refs)[number]): FileEntry => ({ path: ref.filename, url: ref.url });
      const ext = main.filename.split(".").pop()!.toLowerCase();
      return {
        id: `${group.id}/${group.refs.length}-files/${ext}`,
        group: group.id,
        resolution: `${group.refs.length} font file(s), ${group.label}`,
        file_format: ext,
        main: entry(main),
        includes: [...group.refs.filter(ref => ref !== main).map(entry), ...texts],
        total_size: 0
      };
    });
}

export const googleFonts: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://fonts.google.com",
  mediaTypes: ["font"],
  queryStyle: "fts",

  unavailableReason: () => null,

  creditLine: detail =>
    `"${detail.title}" font family${detail.creators.length ? ` by ${detail.creators.map(creator => creator.name).join(", ")}` : ""}, from Google Fonts (${detail.page_url}). License: ${detail.license?.name ?? "not verified"}. Ship the license file with the fonts.`,

  assetIdFromUrl(url) {
    if (url.hostname !== "fonts.google.com") return null;
    const match = url.pathname.match(/^\/(?:specimen|noto\/specimen)\/([^/]+)/);
    return match ? idOf(decodeURIComponent(match[1]).replace(/\+/g, " ")) : null;
  },

  async search(plan, mediaTypes, limit, _filters, signal) {
    if (!mediaTypes.includes("font")) return null;
    await ensureCatalog(signal);
    return searchCatalog(SOURCE_ID, plan.fts, ["font"], limit);
  },

  async inspect(assetId, signal) {
    if (!/^[A-Za-z0-9_.'-]+$/.test(assetId)) {
      throw new Error(`"${assetId}" is not a valid Google Fonts ID. IDs are the family name with underscores, such as Roboto_Slab.`);
    }
    await ensureCatalog(signal);
    const family = familyOf(assetId);
    const meta = familyMeta(assetId) ?? { family };
    const key = `download:${assetId}`;
    let raw = getCachedResponse(SOURCE_ID, key, CATALOG_TTL_MS);
    if (!raw) {
      try {
        raw = JSON.stringify(await getJson<DownloadList>(`${SITE}/download/list?family=${encodeURIComponent(family)}`, signal));
      } catch (error) {
        if (error instanceof HttpError && (error.status === 404 || error.status === 400)) {
          throw new Error(`Google Fonts has no family "${family}". Check the ID; research_assets returns valid IDs.`);
        }
        throw error;
      }
      putCachedResponse(SOURCE_ID, key, raw);
    }
    const list = JSON.parse(raw) as DownloadList;
    const variants = toVariants(list);
    const summary = toSummary(meta);
    const detail: AssetDetail = {
      ...summary,
      license: licenseFrom(list.manifest?.files ?? [], summary.page_url),
      formats: [...new Set(variants.map(variant => variant.file_format))],
      variants
    };
    return detail;
  }
};
