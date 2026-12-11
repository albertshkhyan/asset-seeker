import type { MediaType } from "../types.js";
import { cmuMocap } from "./cmumocap.js";
import { commons } from "./commons.js";
import { coverr } from "./coverr.js";
import { freesound } from "./freesound.js";
import { googleFonts } from "./googlefonts.js";
import { localLibrary } from "./local.js";
import { nasa } from "./nasa.js";
import { openverse } from "./openverse.js";
import { pexels } from "./pexels.js";
import { polyHaven } from "./polyhaven.js";
import { sketchfab } from "./sketchfab.js";
import type { SourceAdapter } from "./types.js";

/**
 * Every known source. Add new adapters here; tools pick them up automatically.
 * Order matters for duplicates: an asset found at its original source (Freesound) wins over
 * the same asset found through an aggregator (Openverse). The local library comes first:
 * a file already on disk beats one that still has to be downloaded.
 */
export const SOURCES: SourceAdapter[] = [
  localLibrary,
  polyHaven,
  sketchfab,
  coverr,
  pexels,
  nasa,
  commons,
  freesound,
  googleFonts,
  cmuMocap,
  openverse
];

/** Sources that are configured and usable right now, e.g. with their API key set. */
export function activeSources(): SourceAdapter[] {
  return SOURCES.filter(source => source.unavailableReason() === null);
}

function ensureActive(source: SourceAdapter): SourceAdapter {
  const reason = source.unavailableReason();
  if (reason) throw new Error(`${source.name} is not active. ${reason}`);
  return source;
}

export function getSource(id: string): SourceAdapter {
  const source = SOURCES.find(candidate => candidate.id === id);
  if (!source) {
    throw new Error(`Unknown source "${id}". Known sources: ${SOURCES.map(s => s.id).join(", ")}.`);
  }
  return ensureActive(source);
}

export function sourceForUrl(rawUrl: string): { source: SourceAdapter; assetId: string } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`"${rawUrl}" is not a valid URL. Pass a full asset page URL such as https://polyhaven.com/a/ArmChair_01.`);
  }
  for (const source of SOURCES) {
    const assetId = source.assetIdFromUrl(url);
    if (assetId) return { source: ensureActive(source), assetId };
  }
  throw new Error(
    `No source adapter reads ${url.host} yet. Supported: ${SOURCES.map(s => s.homepage).join(", ")}. ` +
      "Add an adapter in src/sources/ to support it."
  );
}

export function sourcesFor(mediaType: MediaType): SourceAdapter[] {
  return SOURCES.filter(source => source.mediaTypes.includes(mediaType));
}
