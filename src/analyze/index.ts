import fs from "node:fs/promises";
import path from "node:path";
import { DOWNLOADS_DIR, LIBRARY_DIR } from "../config.js";
import { saveAnalysis } from "../db.js";
import type { AnalysisResult } from "../types.js";
import { analyzeBlend } from "./blend.js";
import { analyzeGltf } from "./gltf.js";
import { analyzeLottie } from "./lottie.js";
import { analyzeAudio, analyzeImage, analyzeVideo } from "./video.js";

export const ANALYZER_KINDS = ["auto", "gltf", "blend", "video", "audio", "image", "lottie"] as const;
export type AnalyzerKind = (typeof ANALYZER_KINDS)[number];

const BY_EXTENSION: Record<string, Exclude<AnalyzerKind, "auto">> = {
  ".glb": "gltf",
  ".gltf": "gltf",
  ".blend": "blend",
  ".mp4": "video",
  ".mov": "video",
  ".webm": "video",
  ".mkv": "video",
  ".m4v": "video",
  ".avi": "video",
  ".ogv": "video",
  ".mpg": "video",
  ".oga": "audio",
  ".opus": "audio",
  ".gif": "image",
  ".mp3": "audio",
  ".wav": "audio",
  ".ogg": "audio",
  ".flac": "audio",
  ".m4a": "audio",
  ".aac": "audio",
  ".aif": "audio",
  ".aiff": "audio",
  ".jpg": "image",
  ".jpeg": "image",
  ".png": "image",
  ".webp": "image",
  ".tif": "image",
  ".tiff": "image",
  ".json": "lottie",
  ".lottie": "lottie"
};

export interface ManifestLink {
  source?: string;
  asset_id?: string;
  variant?: string;
  manifest_path?: string;
}

/** Finds the download manifest for a file, so analysis results feed back into research_assets. */
async function findManifest(file: string): Promise<ManifestLink> {
  // Library files are used in place and have no manifest beside them: their ID is their path in the library
  const inLibrary = path.relative(LIBRARY_DIR, file);
  if (inLibrary && !inLibrary.startsWith("..") && !path.isAbsolute(inLibrary)) {
    return { source: "local", asset_id: inLibrary.split(path.sep).join("/"), variant: `file/original/${path.extname(file).slice(1).toLowerCase()}` };
  }
  let dir = path.dirname(file);
  for (let depth = 0; depth < 4; depth += 1) {
    const candidate = path.join(dir, "manifest.json");
    try {
      const manifest = JSON.parse(await fs.readFile(candidate, "utf8")) as { source?: string; asset_id?: string; variant?: string };
      return { source: manifest.source, asset_id: manifest.asset_id, variant: manifest.variant, manifest_path: candidate };
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return {};
}

export async function analyzeFile(
  rawPath: string,
  kind: AnalyzerKind,
  signal?: AbortSignal
): Promise<{ result: AnalysisResult; link: ManifestLink }> {
  const file = path.isAbsolute(rawPath) ? rawPath : path.resolve(DOWNLOADS_DIR, rawPath);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) {
    throw new Error(`No file at ${file}. Pass an absolute path, or a path relative to ${DOWNLOADS_DIR}.`);
  }
  const resolvedKind = kind === "auto" ? BY_EXTENSION[path.extname(file).toLowerCase()] : kind;
  if (!resolvedKind) {
    throw new Error(
      `Cannot tell how to analyze "${path.extname(file)}" files. Set kind to one of gltf, blend, video, audio, image or lottie.`
    );
  }
  const result =
    resolvedKind === "gltf"
      ? await analyzeGltf(file)
      : resolvedKind === "blend"
        ? await analyzeBlend(file, signal)
        : resolvedKind === "video"
          ? await analyzeVideo(file, signal)
          : resolvedKind === "audio"
            ? await analyzeAudio(file, signal)
            : resolvedKind === "image"
              ? await analyzeImage(file, signal)
              : await analyzeLottie(file);
  const link = await findManifest(file);
  saveAnalysis(file, link, result);
  return { result, link };
}
