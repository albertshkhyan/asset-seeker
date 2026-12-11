import { analysesFor, saveResearchRun } from "../db.js";
import { activeSources, SOURCES } from "../sources/index.js";
import type { SearchFilters } from "../sources/types.js";
import type { AssetDetail, AssetSummary, LicenseInfo, MediaType, Orientation, ResolutionTier } from "../types.js";
import { MEDIA_TYPES, ORIENTATIONS, RESOLUTION_TIERS } from "../types.js";
import { checkRequirement, subjectMatch, verdictFor, type RequirementCheck, type Verdict } from "./evaluate.js";
import { planQueries } from "./expand.js";
import { referencesFor, type ReferenceLink } from "../sources/references.js";
import type { ParsedBrief, Requirement } from "./requirements.js";

export interface Candidate {
  source: string;
  asset_id: string;
  title: string;
  media_type: MediaType;
  page_url: string;
  preview_url?: string;
  /** Direct file link from the listing, e.g. Coverr's mp4 URL. */
  media_url?: string;
  stats: AssetSummary["stats"];
  verdict: Verdict;
  relevance: number;
  found_by: string;
  inspected: boolean;
  formats?: string[];
  creators: string[];
  license: Pick<LicenseInfo, "id" | "url"> | null;
  checks: RequirementCheck[];
  unknowns: string[];
  next_step: string;
}

export interface QueryLog {
  source: string;
  query: string;
  label: string;
  hits: number;
}

export interface ResearchResult {
  run_id?: number;
  brief: string;
  subject_terms: string[];
  requirements: Requirement[];
  sources_searched: { id: string; name: string; media_types: MediaType[]; active: boolean; note?: string; attribution?: string }[];
  queries: QueryLog[];
  counts: Record<Verdict, number> & { near_misses: number };
  candidates: Candidate[];
  near_misses: { title: string; page_url: string; relevance: number }[];
  gaps: string[];
  /** Sites AssetSeeker does not fetch (no API, or terms bar automation): ready links to search yourself. */
  search_by_hand: ReferenceLink[];
  missing_requirements: string[];
  suggested_generation: { brief: string; missing: string[] } | null;
}

const VERDICT_ORDER: Record<Verdict, number> = { strong: 0, partial: 1, unverified: 2, alternative: 3 };

/** Media types that never stand in for another type as an "alternative". */
const ISOLATED_TYPES = new Set<MediaType>(["audio", "font", "motion"]);

/** A live source stops trying further phrases once it has returned this many new assets. */
const LIVE_ENOUGH = 10;

/** Candidates whose subject coverage falls below this are listed as near misses, not ranked. */
const MIN_RELEVANCE = 0.5;

export async function runResearch(
  brief: string,
  parsed: ParsedBrief,
  options: { extraTerms: string[]; limit: number; inspectTop: number; sources?: string[]; signal?: AbortSignal }
): Promise<ResearchResult> {
  const wantedTypes = parsed.media_types.length > 0 ? parsed.media_types : [...MEDIA_TYPES];
  // Visual briefs may surface other visual media as alternatives. Sound only answers sound,
  // and fonts and motion data are searched only when the brief asks for them.
  const wantsAudio = wantedTypes.includes("audio");
  const wantsVisual = wantedTypes.some(type => !ISOLATED_TYPES.has(type));
  const searchableTypes = MEDIA_TYPES.filter(type =>
    type === "font" || type === "motion" ? parsed.media_types.includes(type) : type === "audio" ? wantsAudio : wantsVisual
  );
  // Search every type a source offers, so other media types can surface as alternatives
  const queries = planQueries(parsed.subject_terms, options.extraTerms);
  const queryLog: QueryLog[] = [];
  const found = new Map<string, { asset: AssetSummary; score: number; label: string }>();
  const searched: ResearchResult["sources_searched"] = [];
  const active = activeSources();

  // Hard orientation and resolution requirements narrow live searches at the source
  const filters: SearchFilters = {};
  for (const requirement of parsed.requirements) {
    if (!requirement.must) continue;
    if (requirement.kind === "orientation" && (ORIENTATIONS as readonly string[]).includes(requirement.value)) {
      filters.orientation = requirement.value as Orientation;
    }
    if (requirement.kind === "resolution" && (RESOLUTION_TIERS as readonly string[]).includes(requirement.value)) {
      filters.minResolution = requirement.value as ResolutionTier;
    }
    if (requirement.kind === "license" && requirement.value === "commercial_use") filters.commercialOnly = true;
    if (requirement.kind === "structure" && requirement.value === "rigged") filters.rigged = true;
    if (requirement.kind === "structure" && requirement.value === "animated") filters.animated = true;
  }

  const selected = options.sources?.length ? SOURCES.filter(source => options.sources!.includes(source.id)) : SOURCES;
  if (options.sources?.length && selected.length === 0) {
    throw new Error(`None of ${options.sources.join(", ")} is a known source. Known sources: ${SOURCES.map(s => s.id).join(", ")}.`);
  }
  for (const source of selected) {
    const types = source.mediaTypes.filter(type => searchableTypes.includes(type));
    if (types.length === 0) continue;
    const reason = source.unavailableReason();
    const entry: ResearchResult["sources_searched"][number] = {
      id: source.id,
      name: source.name,
      media_types: source.mediaTypes,
      active: reason === null
    };
    searched.push(entry);
    if (reason) {
      entry.note = `Not active. ${reason}`;
      continue;
    }
    if (source.attributionNotice) entry.attribution = source.attributionNotice;
    try {
      // Catalog sources run each query once against the local index. Live sources run one phrase
      // per request, and stop once they have enough results, to save rate-limited quotas.
      let fromSource = 0;
      attempts: for (const query of queries) {
        const runs = source.queryStyle === "fts" ? [query] : query.phrases.map(phrase => ({ ...query, phrase }));
        for (const attempt of runs) {
          if (source.queryStyle === "phrase" && fromSource >= LIVE_ENOUGH) break attempts;
          const hits = await source.search(attempt, types, 50, filters, options.signal);
          if (hits === null) continue;
          const shown = source.queryStyle === "fts" ? attempt.fts : `"${attempt.phrase}"`;
          queryLog.push({ source: source.id, query: shown, label: attempt.label, hits: hits.length });
          for (const hit of hits) {
            // One entry per page: the same sound at Freesound and through Openverse is one asset
            const key = hit.asset.page_url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").toLowerCase();
            if (!found.has(key)) {
              found.set(key, { asset: hit.asset, score: hit.score, label: attempt.label });
              fromSource += 1;
            }
          }
        }
      }
    } catch (error) {
      // One failing source should not sink the whole research run
      entry.note = `Search failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    const status = source.status?.();
    if (status) entry.note = entry.note ? `${entry.note} ${status}.` : `${status}.`;
  }

  const scored = [...found.values()].map(entry => ({ ...entry, subject: subjectMatch(entry.asset, parsed.subject_terms) }));
  // Another media type is only worth showing as an alternative when it matches the whole subject
  const isRelevant = (entry: (typeof scored)[number]) =>
    wantedTypes.includes(entry.asset.media_type) ? entry.subject.coverage >= MIN_RELEVANCE : entry.subject.coverage >= 0.999;
  const relevant = scored.filter(isRelevant);
  const nearMisses = scored
    .filter(entry => !isRelevant(entry))
    .sort((a, b) => b.subject.coverage - a.subject.coverage || a.score - b.score);

  // Wanted media types first, then by subject coverage, then by full-text score
  relevant.sort(
    (a, b) =>
      Number(wantedTypes.includes(b.asset.media_type)) - Number(wantedTypes.includes(a.asset.media_type)) ||
      b.subject.coverage - a.subject.coverage ||
      a.score - b.score
  );

  // Inspect the most promising candidates to verify formats against the real file list
  const details = new Map<string, AssetDetail>();
  await Promise.all(
    relevant.slice(0, options.inspectTop).map(async entry => {
      const source = active.find(s => s.id === entry.asset.source);
      if (!source) return;
      try {
        details.set(`${entry.asset.source}/${entry.asset.asset_id}`, await source.inspect(entry.asset.asset_id, options.signal));
      } catch {
        // Leave it uninspected: its format checks stay "unknown" with an inspect_asset next step
      }
    })
  );

  const candidates: Candidate[] = relevant.map(entry => {
    const key = `${entry.asset.source}/${entry.asset.asset_id}`;
    const detail = details.get(key);
    const analyses = analysesFor(entry.asset.source, entry.asset.asset_id);
    // Inspected details can carry facts the listing lacks, such as NASA's frame size from metadata
    const asset = detail ?? entry.asset;
    const checks = parsed.requirements.map(requirement => checkRequirement(requirement, asset, detail, entry.subject, analyses));
    const verdict = verdictFor(checks);
    const unknowns = checks.filter(check => check.status === "unknown").map(check => check.text);
    const subjectPartial = checks.some(check => check.requirement_id.startsWith("subject:") && check.status === "partial");
    const firstStep =
      checks.find(check => check.status === "unknown" && check.next_step)?.next_step ??
      checks.find(check => check.status === "unmet" && check.next_step)?.next_step ??
      (subjectPartial ? "Open the preview: only part of the subject matched." : undefined);
    return {
      source: entry.asset.source,
      asset_id: entry.asset.asset_id,
      title: entry.asset.title,
      media_type: entry.asset.media_type,
      page_url: entry.asset.page_url,
      preview_url: entry.asset.preview_url,
      media_url: asset.media_url,
      stats: asset.stats,
      verdict,
      relevance: Math.round(entry.subject.coverage * 100) / 100,
      found_by: entry.label,
      inspected: Boolean(detail),
      formats: detail?.formats,
      creators: entry.asset.creators.map(creator => creator.name),
      license: entry.asset.license ? { id: entry.asset.license.id, url: entry.asset.license.url } : null,
      checks,
      unknowns,
      next_step:
        verdict === "strong"
          ? `download_asset ${entry.asset.source}/${entry.asset.asset_id}`
          : (firstStep ?? (verdict === "alternative" ? "Use only if a different media type is acceptable." : "Review the unmet requirements."))
    };
  });

  candidates.sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || b.relevance - a.relevance);
  const shown = candidates.slice(0, options.limit);

  const counts = { strong: 0, partial: 0, unverified: 0, alternative: 0, near_misses: nearMisses.length };
  for (const candidate of candidates) counts[candidate.verdict] += 1;

  const gaps: string[] = [];
  for (const type of parsed.media_types) {
    const label = type.replace("_", " ");
    if (active.some(source => selected.includes(source) && source.mediaTypes.includes(type))) continue;
    const inactive = selected.filter(source => source.mediaTypes.includes(type));
    gaps.push(
      inactive.length
        ? `${inactive.map(source => `${source.name} offers ${label} but is not active. ${source.unavailableReason()}`).join(" ")}`
        : `No searchable source offers ${label} assets yet.`
    );
  }
  for (const entry of searched) {
    if (entry.active && entry.note?.startsWith("Search failed")) gaps.push(`${entry.name}: ${entry.note}`);
  }
  if (candidates.length === 0) {
    const searchedNames = searched.filter(entry => entry.active).map(entry => entry.name);
    gaps.push(`No asset in ${searchedNames.join(", ") || "any active source"} matched "${parsed.subject_terms.join(" ")}" or its related terms.`);
  }

  // What generation would have to cover: the best same-type candidate's shortfalls, or the whole brief.
  // Price and license drop out, because a generated asset is the user's own.
  const best = candidates.find(candidate => candidate.verdict !== "alternative");
  const generatable = (id: string) => !id.startsWith("price:") && !id.startsWith("license:");
  const missing =
    counts.strong > 0
      ? []
      : best
        ? best.checks.filter(check => check.must && check.status !== "met" && generatable(check.requirement_id)).map(check => check.text)
        : parsed.requirements.filter(requirement => generatable(requirement.id)).map(requirement => requirement.text);

  const result: ResearchResult = {
    brief,
    subject_terms: parsed.subject_terms,
    requirements: parsed.requirements,
    sources_searched: searched,
    queries: queryLog,
    counts,
    candidates: shown,
    near_misses: nearMisses.slice(0, 5).map(entry => ({
      title: entry.asset.title,
      page_url: entry.asset.page_url,
      relevance: Math.round(entry.subject.coverage * 100) / 100
    })),
    gaps,
    search_by_hand: options.sources?.length ? [] : referencesFor(searchableTypes, parsed.subject_terms),
    missing_requirements: missing,
    suggested_generation: counts.strong === 0 ? { brief, missing } : null
  };
  result.run_id = saveResearchRun(brief, result);
  return result;
}
