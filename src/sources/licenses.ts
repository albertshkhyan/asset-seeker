import type { LicenseInfo } from "../types.js";

const NAMES: Record<string, string> = {
  cc0: "CC0 1.0 (public domain dedication)",
  pdm: "Public Domain Mark",
  "sampling+": "Sampling+",
  "nc-sampling+": "NonCommercial Sampling+"
};

/** Creative Commons license from a code such as "by-nc" plus version, as Openverse and Freesound report them. */
export function creativeCommons(rawCode: string, version: string | undefined, url: string | undefined, evidence: string): LicenseInfo {
  const code = rawCode.toLowerCase();
  const isPublicDomain = code === "cc0" || code === "pdm";
  const isSampling = code.includes("sampling");
  const restrictions: string[] = [];
  if (code.includes("nc")) restrictions.push("Commercial use is not allowed");
  if (code.includes("nd")) restrictions.push("Sharing modified versions is not allowed");
  if (code.includes("sa")) restrictions.push("Adaptations you share must use the same license");
  if (!isPublicDomain) restrictions.push("Credit the creator, link the license, and say if you changed it");
  return {
    id: isPublicDomain ? code.toUpperCase() : `CC-${code.toUpperCase()}${version ? `-${version}` : ""}`,
    name: NAMES[code] ?? `CC ${code.toUpperCase()}${version ? ` ${version}` : ""}`,
    url: url ?? "https://creativecommons.org/licenses/",
    commercial_use: isSampling && !code.startsWith("nc") ? null : !code.includes("nc"),
    attribution_required: !isPublicDomain,
    evidence,
    restrictions,
    review: isSampling ? "Sampling+ allows commercial use of samples in a new work but not of the whole recording. Check the license text." : undefined
  };
}

/** Reads a Creative Commons license URL, e.g. http://creativecommons.org/licenses/by-nc/4.0/. */
export function creativeCommonsFromUrl(url: string, evidence: string): LicenseInfo {
  if (/publicdomain\/zero/i.test(url)) return creativeCommons("cc0", "1.0", url, evidence);
  if (/publicdomain\/mark/i.test(url)) return creativeCommons("pdm", "1.0", url, evidence);
  const sampling = url.match(/licenses\/(nc-)?sampling\+/i);
  if (sampling) return creativeCommons(`${sampling[1] ? "nc-" : ""}sampling+`, "1.0", url, evidence);
  const match = url.match(/licenses\/([a-z-]+)\/(\d+(?:\.\d+)?)/i);
  if (match) return creativeCommons(match[1], match[2], url, evidence);
  return {
    id: "unknown",
    name: `Unrecognized license (${url})`,
    url,
    commercial_use: null,
    attribution_required: null,
    evidence,
    review: "Open the license link and read it."
  };
}
