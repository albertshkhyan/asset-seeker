import type { StoredAnalysis } from "../db.js";
import type { AnalysisFacts, AssetDetail, AssetSummary } from "../types.js";
import { orientationOf } from "../types.js";
import type { Requirement } from "./requirements.js";
import { synonymsFor } from "./expand.js";

export type CheckStatus = "met" | "partial" | "unmet" | "unknown";
export type Verdict = "strong" | "partial" | "alternative" | "unverified";

export interface RequirementCheck {
  requirement_id: string;
  text: string;
  must: boolean;
  status: CheckStatus;
  evidence: string;
  evidence_url?: string;
  next_step?: string;
}

export interface SubjectMatch {
  coverage: number;
  matched: string[];
  via_related: string[];
}

function stem(word: string): string {
  const lower = word.toLowerCase();
  if (lower.endsWith("ies") && lower.length > 4) return `${lower.slice(0, -3)}y`;
  if (lower.endsWith("s") && !lower.endsWith("ss") && lower.length > 3) return lower.slice(0, -1);
  return lower;
}

function assetTokens(asset: AssetSummary): Set<string> {
  const text = [asset.title, asset.asset_id, ...asset.tags, ...asset.categories].join(" ");
  return new Set((text.match(/[A-Za-z0-9]+/g) ?? []).map(stem));
}

/** Share of subject terms found in the asset's name, tags or categories. A related term counts half. */
export function subjectMatch(asset: AssetSummary, subjectTerms: string[]): SubjectMatch {
  if (subjectTerms.length === 0) return { coverage: 1, matched: [], via_related: [] };
  const tokens = assetTokens(asset);
  const matched: string[] = [];
  const viaRelated: string[] = [];
  for (const term of subjectTerms) {
    if (tokens.has(stem(term))) matched.push(term);
    else {
      const related = synonymsFor(term).find(synonym => tokens.has(stem(synonym)));
      if (related) viaRelated.push(`${term}≈${related}`);
    }
  }
  return {
    coverage: (matched.length + 0.5 * viaRelated.length) / subjectTerms.length,
    matched,
    via_related: viaRelated
  };
}

/** Merges facts from every analyzed file of this asset; later analyses fill gaps only. */
function mergeFacts(analyses: StoredAnalysis[]): { facts: AnalysisFacts; files: string[] } {
  const facts: AnalysisFacts = {};
  const files: string[] = [];
  for (const { result } of analyses) {
    files.push(result.file);
    for (const [key, value] of Object.entries(result.facts) as [keyof AnalysisFacts, never][]) {
      if (facts[key] === undefined) facts[key] = value;
    }
  }
  return { facts, files };
}

function pixels(resolution: string): number {
  const match = resolution.match(/^(\d+)x(\d+)/);
  return match ? Number(match[1]) * Number(match[2]) : 0;
}

/** Prefers a small editable variant; otherwise the smallest one, so a suggested download stays cheap. */
function preferredVariant(detail: AssetDetail | undefined): string {
  const variants = detail?.variants ?? [];
  const byId = (id: string) => variants.find(variant => variant.id === id)?.id;
  const smallest = [...variants].sort((a, b) => a.total_size - b.total_size || pixels(a.resolution) - pixels(b.resolution))[0]?.id;
  // A single .glb is read directly by analyze_asset_file; zipped variants are not
  return byId("blend/1k/blend") ?? byId("gltf/1k/gltf") ?? byId("glb/original/glb") ?? smallest ?? "blend/1k/blend";
}

/** Media types that have no objects, rigs or clips to inspect. */
const FLAT_MEDIA = new Set(["texture", "hdri", "image", "font"]);

/** Minimum short side per tier for footage and images; minimum long side for textures and HDRIs. */
const SHORT_SIDE = { hd: 720, full_hd: 1080, "4k": 2160 } as const;
const LONG_SIDE = { hd: 1280, full_hd: 1920, "4k": 3840 } as const;

function numberStat(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Width and height from the listing, or from an analyzed file when the listing has none. */
function frameSize(asset: AssetSummary, facts: AnalysisFacts): { width: number; height: number; from: string } | undefined {
  const width = numberStat(asset.stats.width);
  const height = numberStat(asset.stats.height);
  if (width && height) return { width, height, from: `${asset.source_name} lists` };
  if (facts.width && facts.height) return { width: facts.width, height: facts.height, from: "The analyzed file is" };
  return undefined;
}

export function checkRequirement(
  requirement: Requirement,
  asset: AssetSummary,
  detail: AssetDetail | undefined,
  subject: SubjectMatch,
  analyses: StoredAnalysis[]
): RequirementCheck {
  const base = { requirement_id: requirement.id, text: requirement.text, must: requirement.must };
  const analyzeStep = `download_asset with variant "${preferredVariant(detail)}", then analyze_asset_file on the main file`;
  const { facts, files } = mergeFacts(analyses);
  const fromFile = files.length > 0 ? `Analysis of ${files[0]}` : "";

  switch (requirement.kind) {
    case "media_type":
      return asset.media_type === requirement.value
        ? { ...base, status: "met", evidence: `${asset.source_name} lists it as ${asset.media_type}.` }
        : { ...base, status: "unmet", evidence: `${asset.source_name} lists it as ${asset.media_type}, not ${requirement.value}.` };

    case "subject": {
      const parts: string[] = [];
      if (subject.matched.length) parts.push(`name/tags contain ${subject.matched.join(", ")}`);
      if (subject.via_related.length) parts.push(`related tags ${subject.via_related.join(", ")}`);
      const evidence = `${parts.join("; ")}. Check the preview to judge the look.`;
      return subject.coverage >= 0.999
        ? { ...base, status: "met", evidence, evidence_url: asset.preview_url }
        : { ...base, status: "partial", evidence, evidence_url: asset.preview_url };
    }

    case "price":
      return asset.price.free
        ? { ...base, status: "met", evidence: `${asset.source_name} offers it as a free download.`, evidence_url: asset.page_url }
        : { ...base, status: "unknown", evidence: "Price not listed.", next_step: "inspect_asset" };

    case "license": {
      const license = asset.license;
      if (!license) {
        return { ...base, status: "unknown", evidence: "No license details found.", next_step: "Open the asset page and find the license." };
      }
      if (license.commercial_use === null) {
        return {
          ...base,
          status: "unknown",
          evidence: `${license.name}. ${license.evidence}`,
          evidence_url: license.url,
          next_step: license.review ?? "Read the license before commercial use."
        };
      }
      const count = license.restrictions?.length ?? 0;
      const limits = count ? ` It sets ${count} ${count === 1 ? "condition" : "conditions"}; inspect_asset lists them.` : "";
      return license.commercial_use
        ? { ...base, status: "met", evidence: `${license.name}. ${license.evidence}${limits}`, evidence_url: license.url }
        : { ...base, status: "unmet", evidence: `${license.name} does not permit commercial use.`, evidence_url: license.url };
    }

    case "format": {
      if (!detail) {
        return { ...base, status: "unknown", evidence: "File list not inspected yet.", next_step: `inspect_asset for ${asset.source}/${asset.asset_id}` };
      }
      const formats = detail.formats;
      if (requirement.value === "editable") {
        if (formats.includes("blend")) return { ...base, status: "met", evidence: "A .blend file is offered.", evidence_url: asset.page_url };
        const mesh = formats.filter(format => ["gltf", "glb", "fbx", "usd", "usdz", "obj"].includes(format));
        if (mesh.length) {
          return { ...base, status: "partial", evidence: `No .blend, but ${mesh.join(", ")} imports into Blender. Materials may need rework.` };
        }
        const mocap = formats.filter(format => ["bvh", "amc", "c3d"].includes(format));
        return mocap.length
          ? {
              ...base,
              status: "partial",
              evidence: `Motion data as ${mocap.join(", ")}. BVH imports into Blender directly; ASF/AMC and C3D need an importer add-on or conversion, then retargeting to your rig.`
            }
          : { ...base, status: "unmet", evidence: `Only ${formats.join(", ")} offered.` };
      }
      const wanted = requirement.value === "gltf" ? ["gltf", "glb"] : [requirement.value];
      return formats.some(format => wanted.includes(format))
        ? { ...base, status: "met", evidence: `${requirement.value} is offered.`, evidence_url: asset.page_url }
        : { ...base, status: "unmet", evidence: `Offered formats: ${formats.join(", ") || "none"}.` };
    }

    case "orientation": {
      if (asset.media_type === "audio") return { ...base, status: "unmet", evidence: "Audio has no frame." };
      if (asset.media_type === "3d_model") {
        return { ...base, status: "met", evidence: "A 3D model is framed by your own camera, in any orientation." };
      }
      const size = frameSize(asset, facts);
      if (!size) return { ...base, status: "unknown", evidence: "Frame size not listed.", next_step: analyzeStep };
      const actual = orientationOf(size.width, size.height);
      return {
        ...base,
        status: actual === requirement.value ? "met" : "unmet",
        evidence: `${size.from} ${size.width} × ${size.height} (${actual}).`,
        next_step: actual === requirement.value ? undefined : "Cropping to the other orientation loses most of the frame."
      };
    }

    case "resolution": {
      const tier = requirement.value as keyof typeof SHORT_SIDE;
      if (!(tier in SHORT_SIDE)) return { ...base, status: "unknown", evidence: `Unknown resolution tier "${requirement.value}".` };
      if (asset.media_type === "3d_model") {
        return { ...base, status: "met", evidence: "A 3D model renders at any resolution." };
      }
      if (asset.media_type === "audio") return { ...base, status: "unmet", evidence: "Audio has no frame." };
      if (asset.media_type === "texture" || asset.media_type === "hdri") {
        const max = asset.stats.max_resolution;
        const long = Array.isArray(max) ? Math.max(...max) : undefined;
        if (!long) return { ...base, status: "unknown", evidence: "Maximum resolution not listed." };
        return { ...base, status: long >= LONG_SIDE[tier] ? "met" : "unmet", evidence: `Available up to ${long} px on the long side.` };
      }
      const size = frameSize(asset, facts);
      if (!size) return { ...base, status: "unknown", evidence: "Frame size not listed.", next_step: analyzeStep };
      const short = Math.min(size.width, size.height);
      return {
        ...base,
        status: short >= SHORT_SIDE[tier] ? "met" : "unmet",
        evidence: `${size.from} ${size.width} × ${size.height}; the short side is ${short} px.`
      };
    }

    case "structure":
      if ((FLAT_MEDIA.has(asset.media_type) || asset.media_type === "audio") && requirement.value !== "transparent_background") {
        return { ...base, status: "unmet", evidence: `A ${asset.media_type} has no objects, rig or animation.` };
      }
      if (asset.media_type === "video" && requirement.value !== "transparent_background") {
        return requirement.value === "animated"
          ? { ...base, status: "met", evidence: "Video footage carries its motion." }
          : { ...base, status: "unmet", evidence: "Video has no separate objects or rig: the motion is baked into the frames." };
      }
      if (asset.media_type === "motion" && requirement.value === "animated") {
        return { ...base, status: "met", evidence: "Motion data is animation." };
      }
      // Some listings report these facts themselves (Sketchfab's animation count and rigged filter)
      if (requirement.value === "animated" && facts.animations === undefined && typeof asset.stats.animations === "number") {
        const count = asset.stats.animations;
        return { ...base, status: count > 0 ? "met" : "unmet", evidence: `${asset.source_name} lists ${count} animation clip(s).`, evidence_url: asset.page_url };
      }
      if (requirement.value === "rigged" && facts.rigged === undefined && typeof asset.stats.rigged === "string") {
        return { ...base, status: "met", evidence: `${asset.source_name}: ${asset.stats.rigged}.`, evidence_url: asset.page_url };
      }
      switch (requirement.value) {
        case "separate_objects":
          if (facts.mesh_objects === undefined) {
            return { ...base, status: "unknown", evidence: "Object count is only visible in the file.", next_step: analyzeStep };
          }
          return facts.mesh_objects > 1
            ? { ...base, status: "met", evidence: `${fromFile} found ${facts.mesh_objects} separate mesh objects.` }
            : {
                ...base,
                status: "unmet",
                evidence: `${fromFile} found a single mesh object.`,
                next_step: "Split it in Blender: Edit Mode, select all, P > By Loose Parts, then set origins to geometry."
              };
        case "rigged":
          if (facts.rigged === undefined) return { ...base, status: "unknown", evidence: "Rig is only visible in the file.", next_step: analyzeStep };
          return { ...base, status: facts.rigged ? "met" : "unmet", evidence: `${fromFile}: ${facts.rigged ? "rig found" : "no rig"}.` };
        case "animated":
          if (facts.animations === undefined) {
            return { ...base, status: "unknown", evidence: "Animation clips are only visible in the file.", next_step: analyzeStep };
          }
          return {
            ...base,
            status: facts.animations > 0 ? "met" : "unmet",
            evidence: `${fromFile} found ${facts.animations} animation clip(s).`
          };
        case "transparent_background":
          if (asset.media_type === "3d_model") {
            return { ...base, status: "met", evidence: "A 3D model renders over a transparent background when Film > Transparent is on." };
          }
          if (facts.has_alpha === undefined) {
            const hint = asset.media_type === "video" ? " Stock MP4 footage rarely has one." : "";
            return { ...base, status: "unknown", evidence: `Alpha channel is only visible in the file.${hint}`, next_step: analyzeStep };
          }
          return { ...base, status: facts.has_alpha ? "met" : "unmet", evidence: `${fromFile}: ${facts.has_alpha ? "alpha channel present" : "no alpha channel"}.` };
      }
  }
  return { ...base, status: "unknown", evidence: `AssetSeeker cannot check "${requirement.value}" yet.` };
}

export function verdictFor(checks: RequirementCheck[]): Verdict {
  const must = checks.filter(check => check.must);
  if (must.some(check => check.requirement_id.startsWith("media_type:") && check.status === "unmet")) return "alternative";
  if (must.some(check => check.status === "unmet" || check.status === "partial")) return "partial";
  if (must.some(check => check.status === "unknown")) return "unverified";
  return "strong";
}
