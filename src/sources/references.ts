/**
 * Sites AssetSeeker does not fetch: they have no public API, need a login, or their terms bar
 * automated access. This file is data only. Research shows a ready search link for each site,
 * and files you download by hand become searchable through the local library folder.
 */
import type { LicenseInfo, MediaType } from "../types.js";

export interface ReferenceSite {
  id: string;
  name: string;
  mediaTypes: MediaType[];
  /** Why AssetSeeker links out instead of searching the site itself. */
  why: string;
  /** Builds a search link for the subject words; returns a fixed page when the site has no search. */
  searchUrl(mediaType: MediaType, terms: string[]): string;
  license: LicenseInfo;
  /** Folder name under the library directory whose files get this license and origin. */
  libraryFolder: string;
}

export interface ReferenceLink {
  site: string;
  url: string;
  media_types: MediaType[];
  why: string;
  license: string;
  license_url: string;
  license_verified: boolean;
  library_folder: string;
}

const slug = (terms: string[]) => terms.join("-").toLowerCase().replace(/[^a-z0-9-]+/g, "");
const query = (terms: string[]) => encodeURIComponent(terms.join(" "));

export const REFERENCE_SITES: ReferenceSite[] = [
  {
    id: "mixkit",
    name: "Mixkit",
    mediaTypes: ["video", "audio"],
    why: "No API, and Mixkit's terms bar scripts or bots for downloading.",
    searchUrl: (mediaType, terms) =>
      terms.length === 0
        ? "https://mixkit.co/"
        : mediaType === "audio"
          ? `https://mixkit.co/free-sound-effects/${slug(terms)}/`
          : `https://mixkit.co/free-stock-video/${slug(terms)}/`,
    license: {
      id: "Mixkit-License",
      name: "Mixkit licenses (one per item type)",
      url: "https://mixkit.co/license/",
      commercial_use: null,
      attribution_required: null,
      evidence:
        "Mixkit has separate licenses for stock video (Free and Restricted), music, sound effects and templates. Their per-license terms were not read. Source: https://mixkit.co/license/",
      restrictions: ["Making items available to others as stock", "Selling unaltered copies"],
      review: "Open the item's page and read which Mixkit license it carries. \"Restricted\" video has tighter rules."
    },
    libraryFolder: "mixkit"
  },
  {
    id: "lottiefiles",
    name: "LottieFiles",
    mediaTypes: ["lottie"],
    why: "LottieFiles' terms bar robots and data mining, and its API is undocumented.",
    searchUrl: (_mediaType, terms) =>
      terms.length === 0 ? "https://lottiefiles.com/featured-free-animations" : `https://lottiefiles.com/search?q=${query(terms)}&category=animations`,
    license: {
      id: "Lottie-Simple-License",
      name: "Lottie Simple License",
      url: "https://lottiefiles.com/page/license",
      commercial_use: null,
      attribution_required: false,
      evidence:
        "The Lottie Simple License allows commercial use of public free animations without attribution. LottieFiles' Terms of Use (Nov 10, 2026) also say the Free and Individual plans are for non-commercial use only. Sources: https://lottiefiles.com/page/license and https://lottiefiles.com/page/terms-and-conditions",
      restrictions: ["Collecting files to build a similar or competing service", "Premium animations need a paid plan"],
      review: "The license and the Terms disagree on commercial use under a Free plan. Confirm with LottieFiles before shipping."
    },
    libraryFolder: "lottiefiles"
  },
  {
    id: "mixamo",
    name: "Mixamo",
    mediaTypes: ["motion", "3d_model"],
    why: "Needs an Adobe login and has no API.",
    searchUrl: (_mediaType, terms) =>
      terms.length === 0 ? "https://www.mixamo.com/#/" : `https://www.mixamo.com/#/?page=1&query=${query(terms)}&type=Motion%2CMotionPack`,
    license: {
      id: "Mixamo-Terms",
      name: "Adobe Mixamo terms",
      url: "https://helpx.adobe.com/creative-cloud/faq/mixamo-faq.html",
      commercial_use: null,
      attribution_required: null,
      evidence: "Adobe's Mixamo FAQ could not be read by AssetSeeker's research (the page refused the request), so nothing here is verified.",
      review: "Read Adobe's Mixamo FAQ for commercial use and redistribution of raw files before relying on it."
    },
    libraryFolder: "mixamo"
  },
  {
    id: "kaykit",
    name: "KayKit Character Animations (itch.io)",
    mediaTypes: ["motion"],
    why: "Downloads go through itch.io's purchase page. It is one pack, so download it once and search it locally.",
    searchUrl: () => "https://kaylousberg.itch.io/kaykit-character-animations",
    license: {
      id: "CC0",
      name: "CC0 1.0 (public domain dedication)",
      url: "https://creativecommons.org/publicdomain/zero/1.0/",
      commercial_use: true,
      attribution_required: false,
      evidence:
        "The pack's itch.io page lists \"Creative Commons Zero v1.0 Universal\" and says it is free for personal and commercial use, no attribution required. Source: https://kaylousberg.itch.io/kaykit-character-animations",
      restrictions: ["The author asks not to resell unmodified copies or claim them as your own"]
    },
    libraryFolder: "kaykit-character-animations"
  }
];

/** Search links for the sites that match the brief's media types. */
export function referencesFor(mediaTypes: readonly MediaType[], subjectTerms: string[]): ReferenceLink[] {
  const links: ReferenceLink[] = [];
  for (const site of REFERENCE_SITES) {
    const matching = site.mediaTypes.filter(type => mediaTypes.includes(type));
    if (matching.length === 0) continue;
    links.push({
      site: site.name,
      url: site.searchUrl(matching[0], subjectTerms),
      media_types: matching,
      why: site.why,
      license: `${site.license.name}${site.license.commercial_use === true ? ": commercial use allowed" : `: commercial use not verified. ${site.license.review ?? ""}`}`.trim(),
      license_url: site.license.url,
      license_verified: site.license.commercial_use !== null,
      library_folder: site.libraryFolder
    });
  }
  return links;
}

export function referenceByFolder(folder: string): ReferenceSite | undefined {
  return REFERENCE_SITES.find(site => site.libraryFolder === folder.toLowerCase());
}
