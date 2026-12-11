export const MEDIA_TYPES = ["3d_model", "texture", "hdri", "video", "lottie", "image", "audio", "font", "motion"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export interface Creator {
  name: string;
  role?: string;
  url?: string;
}

export const ORIENTATIONS = ["portrait", "landscape", "square"] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

export const RESOLUTION_TIERS = ["hd", "full_hd", "4k"] as const;
export type ResolutionTier = (typeof RESOLUTION_TIERS)[number];

export function orientationOf(width: number, height: number): Orientation {
  return width > height ? "landscape" : width < height ? "portrait" : "square";
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** "16:9" style ratio from pixel sizes. */
export function aspectRatio(width: number, height: number): string {
  const divisor = gcd(Math.round(width), Math.round(height)) || 1;
  return `${Math.round(width) / divisor}:${Math.round(height) / divisor}`;
}

export interface LicenseInfo {
  id: string;
  name: string;
  url: string;
  commercial_use: boolean | null;
  attribution_required: boolean | null;
  /** Where the license claim comes from, so a reader can check it. */
  evidence: string;
  /** Uses the license forbids, when it lists any. */
  restrictions?: string[];
  /** What a person must check before commercial use, when commercial_use is null. */
  review?: string;
}

export interface AssetSummary {
  source: string;
  source_name: string;
  asset_id: string;
  title: string;
  media_type: MediaType;
  page_url: string;
  preview_url?: string;
  /** Direct link to the playable or downloadable file, when the listing has one. */
  media_url?: string;
  /** Ready-made credit text from the source, when it provides one. */
  attribution_text?: string;
  description?: string;
  tags: string[];
  categories: string[];
  creators: Creator[];
  price: { free: boolean; note?: string };
  license: LicenseInfo | null;
  stats: Record<string, number | number[] | string>;
}

export interface FileEntry {
  /** Path relative to the variant's download folder. */
  path: string;
  /** Where to fetch it. Empty until resolveFiles runs, for sources with short-lived links. A file:// URL is used in place. */
  url: string;
  size?: number;
  md5?: string;
}

export interface Variant {
  /** Stable ID passed to download_asset, e.g. "gltf/1k/gltf". */
  id: string;
  group: string;
  resolution: string;
  file_format: string;
  main: FileEntry;
  includes: FileEntry[];
  total_size: number;
}

export interface AssetDetail extends AssetSummary {
  formats: string[];
  variants: Variant[];
}

/** Normalized facts from analyze_asset_file that research_assets uses to verify requirements. */
export interface AnalysisFacts {
  mesh_objects?: number;
  rigged?: boolean;
  animations?: number;
  has_alpha?: boolean;
  width?: number;
  height?: number;
  duration_s?: number;
  fps?: number;
  channels?: number;
  sample_rate?: number;
  missing_dependencies?: number;
}

export interface AnalysisResult {
  kind: "gltf" | "blend" | "video" | "audio" | "image" | "lottie";
  file: string;
  facts: AnalysisFacts;
  details: Record<string, unknown>;
  warnings: string[];
}
