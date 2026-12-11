import type { MediaType } from "../types.js";

export const REQUIREMENT_KINDS = ["media_type", "subject", "price", "license", "format", "structure", "orientation", "resolution"] as const;
export type RequirementKind = (typeof REQUIREMENT_KINDS)[number];

/**
 * Values each kind understands:
 * - media_type: 3d_model | texture | hdri | video | lottie | image
 * - subject: free text, e.g. "coin stack"
 * - price: free
 * - license: commercial_use
 * - format: editable | blend | gltf | fbx | usd
 * - structure: separate_objects | rigged | animated | transparent_background
 * - orientation: portrait | landscape | square
 * - resolution: hd | full_hd | 4k (a minimum)
 */
export interface Requirement {
  id: string;
  kind: RequirementKind;
  value: string;
  text: string;
  must: boolean;
}

export interface ParsedBrief {
  subject_terms: string[];
  media_types: MediaType[];
  requirements: Requirement[];
}

const STOPWORDS = new Set(
  (
    "a an the and or of in on at to for from by with without into onto my our your i we you it its is are be " +
    "need needs want wants looking look find get some any can could should would that this these those " +
    "please me us just also very really good nice high quality hd 4k 3d 2d model models asset assets file files " +
    "free cc0 commercial use editable blender blend glb gltf fbx usd separate individual rigged rig animated " +
    "animation animate transparent alpha background video footage clip lottie texture hdri image stock royalty " +
    "commercially ideally preferably usable use using used will must maybe possibly something ready " +
    "as cleared but so if than then has have had not no only " +
    "low poly lowpoly cartoon cartoony stylized stylised realistic photorealistic simple minimal minimalist cute " +
    "spinning rotating falling flying moving vertical horizontal portrait landscape widescreen square " +
    "uhd fhd 720p 1080p 2160p 1080 1920 2160 x " +
    "sound sounds sfx effect effects audio photo photos photograph picture illustration " +
    "font fonts typeface typefaces mocap motion capture bvh cycle loop character characters humanoid"
  ).split(" ")
);

const TEXT: Record<string, string> = {
  "price:free": "Free to download",
  "license:commercial_use": "License permits commercial use",
  "format:editable": "Editable source file (.blend preferred)",
  "format:blend": "Native Blender .blend file",
  "format:gltf": "glTF / GLB file",
  "format:fbx": "FBX file",
  "format:usd": "USD file",
  "structure:separate_objects": "Parts are separate objects that can be animated individually",
  "structure:rigged": "Includes a rig (armature or skin)",
  "structure:animated": "Includes animation clips",
  "structure:transparent_background": "Usable over a transparent background",
  "orientation:portrait": "Portrait orientation",
  "orientation:landscape": "Landscape orientation",
  "orientation:square": "Square format",
  "resolution:hd": "At least HD (720p)",
  "resolution:full_hd": "At least Full HD (1080p)",
  "resolution:4k": "At least 4K (2160p)"
};

export function requirementText(kind: RequirementKind, value: string): string {
  if (kind === "media_type") return `Media type is ${value.replace("_", " ")}`;
  if (kind === "subject") return `Shows ${value}`;
  return TEXT[`${kind}:${value}`] ?? `${kind}: ${value}`;
}

function detectMediaTypes(text: string): MediaType[] {
  const found: MediaType[] = [];
  if (/\b(3d|mesh|glb|gltf|\.blend|fbx|usdz?|low[- ]?poly)\b|\bmodel\b/.test(text)) found.push("3d_model");
  if (/\b(video|footage|clip|mp4|mov|webm|overlay)\b/.test(text)) found.push("video");
  if (/\blottie\b/.test(text)) found.push("lottie");
  if (/\b(texture|pbr|material map)\b/.test(text)) found.push("texture");
  if (/\b(hdri|environment map|skybox)\b/.test(text)) found.push("hdri");
  if (/\b(sound|sounds|sfx|sound effects?|audio|jingle|chime|whoosh|foley|ambience|voiceover)\b/.test(text)) found.push("audio");
  if (/\b(photo|photos|photograph|picture|illustration|stock image|image)\b/.test(text) && !found.includes("hdri")) found.push("image");
  if (/\b(fonts?|typefaces?)\b/.test(text)) found.push("font");
  if (/\b(mocap|motion capture|bvh|(walk|run|idle|jump|dance)\s+(cycle|loop)|idle animation|character animations?|animations? for (a |my |the )?(character|rig|humanoid))\b/.test(text)) {
    found.push("motion");
  }
  return found;
}

/** Takes the thing being searched for from the brief's first clause, minus purpose and requirement words. */
export function deriveSubjectTerms(brief: string): string[] {
  // Frame sizes like 1080x1920 are specs, not subject words
  const firstSentence = (brief.toLowerCase().split(/[.!?\n]/)[0] ?? "")
    .replace(/\d+\s*[x×]\s*\d+/g, " ")
    .replace(/\b(full|ultra)[\s-]?hd\b/g, " ");
  // The subject ends where purpose, conditions or the speaker begin: "a coin stack | for a splash screen"
  const clause =
    firstSentence.split(/,|;|\b(?:for|that|which|with|without|so|i|we|ideally|preferably|to be used|in order)\b/)[0] ?? firstSentence;
  const words = clause.match(/[a-z0-9]+/g) ?? [];
  return [...new Set(words.filter(word => !STOPWORDS.has(word) && word.length > 1))];
}

/** Heuristic reading of a free-text brief. Callers can pass explicit requirements instead. */
export function parseBrief(brief: string, subject?: string, mediaType?: MediaType): ParsedBrief {
  const text = brief.toLowerCase();
  const subjectTerms = deriveSubjectTerms(subject ?? brief);
  const subjectTermsFinal = subject && subjectTerms.length === 0 ? [subject.toLowerCase()] : subjectTerms;
  const mediaTypes = mediaType ? [mediaType] : detectMediaTypes(text);

  const requirements: Requirement[] = [];
  const add = (kind: RequirementKind, value: string, must = true) => {
    requirements.push({ id: `${kind}:${value}`, kind, value, text: requirementText(kind, value), must });
  };

  if (subjectTermsFinal.length > 0) add("subject", subjectTermsFinal.join(" "));
  if (mediaTypes.length === 1) add("media_type", mediaTypes[0]);
  if (/\bfree\b|\bcc0\b|no cost|without paying/.test(text)) add("price", "free");
  if (/commercial/.test(text)) add("license", "commercial_use");
  if (/\.blend\b|blend file/.test(text)) add("format", "blend");
  else if (/\beditable\b|edit (it|the model)/.test(text)) add("format", "editable");
  if (/\b(glb|gltf)\b/.test(text)) add("format", "gltf");
  if (/\bfbx\b/.test(text)) add("format", "fbx");
  if (/\bseparate\b|\bindividual\b|each (coin|piece|part|object)|animate (each|them|individually)/.test(text)) {
    add("structure", "separate_objects");
  }
  if (/\brig(ged)?\b|armature|skinned/.test(text)) add("structure", "rigged");
  if (/\b(animated|with animation|animation clips?)\b/.test(text)) add("structure", "animated");
  if (/\b(transparent|alpha channel|with alpha)\b/.test(text)) add("structure", "transparent_background");

  if (/\b(vertical|portrait|9:16)\b|(?<!\d)(1080|720|2160)\s*[x×]\s*(1920|1280|3840)(?!\d)/.test(text)) add("orientation", "portrait");
  else if (/\b(horizontal|landscape|widescreen|16:9)\b|(?<!\d)(1920|1280|3840)\s*[x×]\s*(1080|720|2160)(?!\d)/.test(text)) add("orientation", "landscape");
  else if (/\bsquare\b|\b1:1\b/.test(text)) add("orientation", "square");

  // Digit-aware edges, so "1080x1920" counts: \b finds no boundary between "0" and "x"
  if (/\b(4k|uhd)\b|(?<!\d)2160p?(?!\d)/.test(text)) add("resolution", "4k");
  else if (/\b(full hd|fhd)\b|(?<!\d)(1080p?|1920)(?!\d)/.test(text)) add("resolution", "full_hd");
  else if (/\bhd\b|(?<!\d)(720p?|1280)(?!\d)/.test(text)) add("resolution", "hd");

  return { subject_terms: subjectTermsFinal, media_types: mediaTypes, requirements };
}
