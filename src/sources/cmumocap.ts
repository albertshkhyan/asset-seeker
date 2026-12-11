import { getCachedResponse, putCachedResponse, type CatalogHit } from "../db.js";
import { httpGet } from "../http.js";
import type { AssetDetail, AssetSummary, LicenseInfo, Variant } from "../types.js";
import type { SourceAdapter } from "./types.js";

const SOURCE_ID = "cmumocap";
const SOURCE_NAME = "CMU Motion Capture Database";
const SITE = (process.env.CMU_MOCAP_BASE ?? "https://mocap.cs.cmu.edu").replace(/\/$/, "");
/** The database is finished and its FAQ asks not to crawl it: search results are kept for 30 days. */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ACKNOWLEDGMENT =
  "The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.";

const LICENSE: LicenseInfo = {
  id: "CMU-Mocap",
  name: "CMU Graphics Lab Motion Capture Database terms",
  url: "https://mocap.cs.cmu.edu/",
  commercial_use: true,
  attribution_required: false,
  evidence:
    'The database home page says: "This data is free for use in research projects. You may include this data in commercially-sold products, but you may not resell this data directly, even in converted form." Its FAQ says the data "may be copied, modified, or redistributed without permission". The lab asks for an acknowledgment in published work. Sources: https://mocap.cs.cmu.edu/ and https://mocap.cs.cmu.edu/faqs.php',
  restrictions: ["Reselling the motion data itself, even in a converted format"]
};

interface Trial {
  subject: number;
  subject_description: string;
  trial: number;
  description: string;
  frame_rate?: number;
  /** Site paths by file type: asf, amc, c3d, mpg, avi. */
  files: Record<string, string>;
}

const trialId = (trial: Trial) => (trial.files.amc ?? trial.files.c3d ?? "").match(/(\d+_\d+)\.\w+$/)?.[1] ?? `${String(trial.subject).padStart(2, "0")}_${String(trial.trial).padStart(2, "0")}`;

/** Reads the site's result table: a header row per subject, then one row per trial. */
export function parseTrials(html: string): Trial[] {
  const trials: Trial[] = [];
  const sections = html.split(/Subject #(?=\d+ \()/).slice(1);
  for (const section of sections) {
    const header = section.match(/^(\d+) \(([^)]*)\)/);
    if (!header) continue;
    const asf = section.match(/HREF="(\/subjects\/[^"]+\.asf)"/i)?.[1];
    for (const row of section.matchAll(/<TR BGCOLOR=#[0-9A-Fa-f]+><TD><\/TD><TD>(\d+)<\/TD><TD>([^<]*)<\/TD>(.*?)<\/TR>/gis)) {
      const files: Record<string, string> = {};
      if (asf) files.asf = asf;
      for (const link of row[3].matchAll(/HREF="(\/subjects\/[^"]+\.(amc|c3d|mpg|avi))"/gi)) files[link[2].toLowerCase()] = link[1];
      if (!files.amc && !files.c3d) continue;
      const rate = row[3].match(/<TD>(\d+)<\/TD>/i)?.[1];
      trials.push({
        subject: Number(header[1]),
        subject_description: header[2].trim(),
        trial: Number(row[1]),
        description: row[2].replace(/\s+/g, " ").trim(),
        frame_rate: rate ? Number(rate) : undefined,
        files
      });
    }
  }
  return trials;
}

function toSummary(trial: Trial): AssetSummary {
  const stats: AssetSummary["stats"] = { subject: trial.subject, trial: trial.trial };
  if (trial.frame_rate) stats.frame_rate = trial.frame_rate;
  if (trial.files.asf) stats.rigged = "comes with an ASF skeleton (no character mesh)";
  stats.formats = Object.keys(trial.files).join(", ");
  const preview = trial.files.mpg ?? trial.files.avi;
  return {
    source: SOURCE_ID,
    source_name: SOURCE_NAME,
    asset_id: trialId(trial),
    title: `${trial.description || "Untitled motion"} (subject ${trial.subject}, trial ${trial.trial})`,
    media_type: "motion",
    page_url: `https://mocap.cs.cmu.edu/search.php?subjectnumber=${trial.subject}&trinum=${trial.trial}`,
    media_url: preview ? `${SITE}${preview}` : undefined,
    description: `Motion capture of a human performer: ${trial.description}. Subject group: ${trial.subject_description}.`,
    tags: trial.subject_description.split(/[,;/]+/).map(tag => tag.trim()).filter(Boolean),
    categories: ["motion capture"],
    creators: [{ name: "Carnegie Mellon University Graphics Lab", url: "https://mocap.cs.cmu.edu/" }],
    price: { free: true },
    license: LICENSE,
    attribution_text: ACKNOWLEDGMENT,
    stats
  };
}

function toVariants(trial: Trial): Variant[] {
  const id = trialId(trial);
  const rate = trial.frame_rate ? `${trial.frame_rate}fps` : "original";
  const entry = (sitePath: string) => ({ path: sitePath.split("/").pop()!, url: `${SITE}${sitePath}` });
  const variants: Variant[] = [];
  if (trial.files.amc) {
    variants.push({
      id: `amc/${rate}/amc`,
      group: "amc",
      resolution: rate,
      file_format: "amc",
      main: entry(trial.files.amc),
      // An AMC file is joint angles only: it needs the subject's ASF skeleton to play
      includes: trial.files.asf ? [entry(trial.files.asf)] : [],
      total_size: 0
    });
  }
  if (trial.files.c3d) {
    variants.push({ id: `c3d/${rate}/c3d`, group: "c3d", resolution: rate, file_format: "c3d", main: entry(trial.files.c3d), includes: [], total_size: 0 });
  }
  for (const type of ["mpg", "avi"] as const) {
    if (trial.files[type]) {
      variants.push({ id: `preview/original/${type}`, group: "preview", resolution: "original", file_format: type, main: entry(trial.files[type]), includes: [], total_size: 0 });
    }
  }
  if (variants.length === 0) throw new Error(`CMU lists no downloadable file for ${id}.`);
  return variants;
}

async function fetchTrials(query: string, signal?: AbortSignal): Promise<Trial[]> {
  const response = await httpGet(`${SITE}/search.php?${query}`, { signal, accept: "text/html" });
  // The site serves Latin-1; trial descriptions are plain ASCII
  return parseTrials(new TextDecoder("latin1").decode(await response.arrayBuffer()));
}

function remember(trials: Trial[]): void {
  for (const trial of trials) putCachedResponse(SOURCE_ID, `trial:${trialId(trial)}`, JSON.stringify(trial));
}

export const cmuMocap: SourceAdapter = {
  id: SOURCE_ID,
  name: SOURCE_NAME,
  homepage: "https://mocap.cs.cmu.edu",
  mediaTypes: ["motion"],
  queryStyle: "phrase",

  unavailableReason: () => null,

  creditLine: detail => `"${detail.title}", CMU Graphics Lab Motion Capture Database (${detail.page_url}). Acknowledgment the lab asks for in published work: ${ACKNOWLEDGMENT}`,

  assetIdFromUrl(url) {
    if (url.hostname !== "mocap.cs.cmu.edu") return null;
    const file = url.pathname.match(/\/subjects\/\d+\/(\d+_\d+)\.\w+$/);
    if (file) return file[1];
    const subject = url.searchParams.get("subjectnumber");
    const trial = url.searchParams.get("trinum");
    return subject && trial && /^\d+$/.test(subject) && /^\d+$/.test(trial) ? `${subject.padStart(2, "0")}_${trial.padStart(2, "0")}` : null;
  },

  async search(plan, mediaTypes, limit, _filters, signal) {
    if (!mediaTypes.includes("motion") || !plan.phrase) return null;
    const phrase = plan.phrase.toLowerCase().replace(/[^a-z0-9 -]+/g, " ").trim();
    if (!phrase) return null;
    const key = `search:${phrase}`;
    const cached = getCachedResponse(SOURCE_ID, key, TTL_MS);
    let trials: Trial[];
    if (cached) {
      trials = JSON.parse(cached) as Trial[];
    } else {
      // One request per phrase, through the site's own search form
      trials = await fetchTrials(new URLSearchParams({ subjectnumber: "%", motion: phrase }).toString(), signal);
      putCachedResponse(SOURCE_ID, key, JSON.stringify(trials));
      remember(trials);
    }
    // Short descriptions are the pure clips ("walk"); long ones mix several actions
    return [...trials]
      .sort((a, b) => a.description.length - b.description.length)
      .slice(0, limit)
      .map((trial, index): CatalogHit => ({ asset: toSummary(trial), score: index }));
  },

  async inspect(assetId, signal) {
    const match = assetId.match(/^(\d{1,3})_(\d{1,3})$/);
    if (!match) throw new Error(`"${assetId}" is not a valid CMU mocap ID. IDs look like 02_01: subject number, then trial number.`);
    const cached = getCachedResponse(SOURCE_ID, `trial:${assetId}`, TTL_MS);
    let trial = cached ? (JSON.parse(cached) as Trial) : undefined;
    if (!trial) {
      const trials = await fetchTrials(new URLSearchParams({ subjectnumber: String(Number(match[1])), trinum: String(Number(match[2])) }).toString(), signal);
      remember(trials);
      trial = trials.find(candidate => candidate.subject === Number(match[1]) && candidate.trial === Number(match[2]));
      if (!trial) throw new Error(`CMU's database has no subject ${Number(match[1])}, trial ${Number(match[2])}. Check the ID; research_assets returns valid IDs.`);
    }
    const variants = toVariants(trial);
    const detail: AssetDetail = { ...toSummary(trial), formats: [...new Set(variants.map(variant => variant.file_format))], variants };
    return detail;
  }
};
