import type { CatalogHit } from "../db.js";
import type { QueryPlan } from "../research/expand.js";
import type { AssetDetail, MediaType, Orientation, ResolutionTier, Variant } from "../types.js";

/** Hard requirements a source can apply server-side to narrow its results. */
export interface SearchFilters {
  orientation?: Orientation;
  minResolution?: ResolutionTier;
  /** True when the brief requires commercial use, for sources that can filter by license. */
  commercialOnly?: boolean;
  /** True when the brief requires a rig or animation clips, for sources that can filter on them. */
  rigged?: boolean;
  animated?: boolean;
}

/**
 * One asset collection. Each adapter decides how it reaches its source: an official API,
 * or a permitted HTML parser. Callers use the same interface for both.
 */
export interface SourceAdapter {
  id: string;
  name: string;
  homepage: string;
  mediaTypes: MediaType[];
  /** "fts" sources search a local full-text index; "phrase" sources send plain-language queries to a live API. */
  queryStyle: "fts" | "phrase";
  /** Null when the source is usable; otherwise what the user must do to turn it on. */
  unavailableReason(): string | null;
  /** Shown wherever this source's results appear, when its terms require a visible credit. */
  attributionNotice?: string;
  /** Short live status, such as remaining API quota. */
  status?(): string | undefined;
  /** Credit line for manifests, in the form the source asks for. */
  creditLine?(detail: AssetDetail): string;
  /** Returns the asset ID when the URL is an asset page of this source, otherwise null. */
  assetIdFromUrl(url: URL): string | null;
  /** Runs one search attempt. Returns null when this source skips that kind of attempt. */
  search(
    plan: QueryPlan,
    mediaTypes: MediaType[],
    limit: number,
    filters: SearchFilters,
    signal?: AbortSignal
  ): Promise<CatalogHit[] | null>;
  /** Reads one asset's full details: creators, license, previews and downloadable variants. */
  inspect(assetId: string, signal?: AbortSignal): Promise<AssetDetail>;
  /** Fills in file links right before a download, for sources whose links are short-lived. Never cached. */
  resolveFiles?(detail: AssetDetail, variant: Variant, signal?: AbortSignal): Promise<Variant>;
  /** Runs after a download, for sources whose terms ask to be told (e.g. download tracking). Returns a note. */
  afterDownload?(detail: AssetDetail, variantId: string, signal?: AbortSignal): Promise<string | undefined>;
}
