import fs from "node:fs/promises";
import type { AnalysisResult } from "../types.js";

interface LottieAsset {
  id?: string;
  p?: string;
  u?: string;
  e?: number;
  layers?: unknown[];
}

interface Lottie {
  v?: string;
  w?: number;
  h?: number;
  fr?: number;
  ip?: number;
  op?: number;
  nm?: string;
  layers?: unknown[];
  assets?: LottieAsset[];
  fonts?: { list?: unknown[] };
  markers?: unknown[];
}

export async function analyzeLottie(file: string): Promise<AnalysisResult> {
  if (file.toLowerCase().endsWith(".lottie")) {
    throw new Error("This is a dotLottie archive. Unzip it and pass the JSON file inside animations/ instead.");
  }
  let data: Lottie;
  try {
    data = JSON.parse(await fs.readFile(file, "utf8")) as Lottie;
  } catch {
    throw new Error("The file is not valid JSON, so it cannot be a Lottie animation.");
  }
  if (typeof data.w !== "number" || typeof data.fr !== "number" || !Array.isArray(data.layers)) {
    throw new Error("The JSON has no w, fr and layers fields, so it is not a Lottie animation.");
  }
  const assets = data.assets ?? [];
  const images = assets.filter(asset => asset.p !== undefined);
  // e = 1 means the image is embedded as a data URI; anything else points at a file next to the JSON
  const external = images.filter(asset => asset.e !== 1 && !String(asset.p).startsWith("data:"));
  const frames = (data.op ?? 0) - (data.ip ?? 0);
  const warnings = external.length
    ? [`${external.length} image(s) load from external files: ${external.slice(0, 5).map(asset => `${asset.u ?? ""}${asset.p}`).join(", ")}`]
    : [];
  return {
    kind: "lottie",
    file,
    facts: {
      width: data.w,
      height: data.h,
      fps: data.fr,
      duration_s: Math.round((frames / data.fr) * 1000) / 1000,
      animations: 1,
      missing_dependencies: external.length
    },
    details: {
      name: data.nm,
      bodymovin_version: data.v,
      frames,
      layers: data.layers.length,
      precomps: assets.filter(asset => Array.isArray(asset.layers)).length,
      images: images.length,
      external_images: external.map(asset => `${asset.u ?? ""}${asset.p}`),
      fonts: data.fonts?.list?.length ?? 0,
      markers: data.markers?.length ?? 0
    },
    warnings
  };
}
