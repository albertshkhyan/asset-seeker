import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { parseBrief, REQUIREMENT_KINDS, requirementText, type Requirement } from "../research/requirements.js";
import { runResearch, type Candidate, type ResearchResult } from "../research/run.js";
import { SOURCES } from "../sources/index.js";
import { aspectRatio, MEDIA_TYPES } from "../types.js";
import { fits, respond, responseFormat } from "./respond.js";

const MARK = { met: "✓", partial: "~", unmet: "✗", unknown: "?" } as const;
const HEADINGS = {
  strong: "Strong matches",
  partial: "Partial matches",
  unverified: "Unverified",
  alternative: "Alternatives (different media type)"
} as const;

/** Duration, aspect ratio, size and frame rate for footage, images and sound: what a person picks a clip by. */
function mediaFacts(candidate: Candidate): string | undefined {
  const stats = candidate.stats;
  const parts: string[] = [];
  if (typeof stats.duration_s === "number") parts.push(`${stats.duration_s} s`);
  const width = typeof stats.width === "number" ? stats.width : undefined;
  const height = typeof stats.height === "number" ? stats.height : undefined;
  const aspect = typeof stats.aspect_ratio === "string" ? stats.aspect_ratio : width && height ? aspectRatio(width, height) : undefined;
  if (aspect) parts.push(`aspect ${aspect}`);
  if (width && height) parts.push(`${width} × ${height}`);
  if (typeof stats.fps === "number") parts.push(`${stats.fps} fps`);
  if (typeof stats.channels === "number") parts.push(stats.channels === 1 ? "mono" : `${stats.channels} channels`);
  if (typeof stats.ai_generated === "string") parts.push(`AI-generated (${stats.ai_generated.replace(/^yes: /, "")})`);
  return parts.length ? parts.join(" · ") : undefined;
}

function candidateMarkdown(candidate: Candidate, index: number): string {
  const lines = [
    `### ${index}. ${candidate.title} (${candidate.source}/${candidate.asset_id})`,
    `${candidate.page_url} · ${candidate.media_type.replace("_", " ")} · relevance ${Math.round(candidate.relevance * 100)}%`
  ];
  const facts = mediaFacts(candidate);
  if (facts) lines.push(facts);
  if (candidate.media_url) lines.push(`File: ${candidate.media_url}`);
  if (candidate.preview_url) lines.push(`Preview: ${candidate.preview_url}`);
  for (const check of candidate.checks) {
    const tag = check.must ? "" : " (nice to have)";
    lines.push(`- ${MARK[check.status]} ${check.text}${tag}: ${check.evidence}${check.next_step ? ` Next: ${check.next_step}.` : ""}`);
  }
  if (candidate.formats) lines.push(`- Formats offered: ${candidate.formats.join(", ")}`);
  if (candidate.creators.length) lines.push(`- Creators: ${candidate.creators.join(", ")}`);
  lines.push(`- Next step: ${candidate.next_step}`);
  return lines.join("\n");
}

function toMarkdown(result: ResearchResult): string {
  const lines = [`# Research: ${result.subject_terms.join(" ") || result.brief}`, "", "## Requirements"];
  for (const requirement of result.requirements) {
    lines.push(`- ${requirement.text}${requirement.must ? "" : " (nice to have)"} [${requirement.id}]`);
  }
  lines.push("", "## Searched");
  for (const source of result.sources_searched) {
    if (!source.active) {
      lines.push(`- ${source.name}: ${source.note}`);
      continue;
    }
    const queries = result.queries.filter(query => query.source === source.id);
    const searchedText =
      queries.map(query => `${query.query} → ${query.hits} ${query.hits === 1 ? "hit" : "hits"}`).join("; ") || "no usable search terms";
    lines.push(`- ${source.name}: ${searchedText}${source.note ? `. ${source.note}` : ""}`);
  }
  const c = result.counts;
  lines.push("", `Found ${c.strong} strong, ${c.partial} partial, ${c.unverified} unverified, ${c.alternative} alternative, ${c.near_misses} near misses.`);

  let index = 1;
  for (const verdict of ["strong", "partial", "unverified", "alternative"] as const) {
    const group = result.candidates.filter(candidate => candidate.verdict === verdict);
    if (group.length === 0) continue;
    lines.push("", `## ${HEADINGS[verdict]}`);
    for (const candidate of group) lines.push("", candidateMarkdown(candidate, index++));
  }
  if (result.near_misses.length) {
    lines.push("", "## Near misses (matched only part of the subject)");
    for (const miss of result.near_misses) lines.push(`- ${miss.title}: ${miss.page_url}`);
  }
  if (result.gaps.length) {
    lines.push("", "## Gaps");
    for (const gap of result.gaps) lines.push(`- ${gap}`);
  }
  if (result.search_by_hand.length) {
    lines.push(
      "",
      "## Search by hand",
      "AssetSeeker does not fetch these sites. Open the link, download what fits, and put the files in the library folder named below. The next research run finds them under the local source."
    );
    for (const link of result.search_by_hand) {
      lines.push(
        `- ${link.site} (${link.media_types.join(", ").replace(/_/g, " ")}): ${link.url}`,
        `  - Why by hand: ${link.why}`,
        `  - License: ${link.license} ${link.license_url}`,
        `  - Library folder: ${link.library_folder}/`
      );
    }
  }
  if (result.suggested_generation) {
    lines.push(
      "",
      "## Fallback",
      "No strong match. To create it instead, call build_generation_prompt with this brief and these missing requirements:"
    );
    for (const item of result.suggested_generation.missing) lines.push(`- ${item}`);
  }
  // Sources whose API terms require a visible credit whenever their results are shown
  const notices = result.sources_searched
    .filter(source => source.attribution && result.candidates.some(candidate => candidate.source === source.id))
    .map(source => source.attribution as string);
  if (notices.length) lines.push("", ...notices);
  if (result.run_id) lines.push("", `Saved as research run ${result.run_id}.`);
  return lines.join("\n");
}

export function registerResearchTool(server: McpServer): void {
  server.registerTool(
    "research_assets",
    {
      title: "Research assets for a brief",
      description: `Search every configured asset source for a creative brief and rank what fits.

Tries the literal subject terms, then related terms, removes duplicates, inspects the top candidates' real file lists, and checks each candidate against every requirement. Each requirement is marked met, partial, unmet or unknown, with evidence and a link. Candidates are grouped as strong, partial, unverified (facts only visible inside the file) or alternative (different media type). When nothing is strong, the result lists the missing requirements to pass to build_generation_prompt.

Video, image and sound results show duration, aspect ratio, frame size and the direct file URL, so a person can pick one.

Requirements are read from the brief (free, commercial use, editable, .blend, separate objects, rigged, animated, transparent, portrait/landscape/square, HD/Full HD/4K). Pass "requirements" to set them exactly, and "subject" to name the thing being searched for. Orientation and resolution requirements also filter live searches at the source.

Facts that need the file (object count, rig, animation clips, alpha) stay "unknown" until download_asset and analyze_asset_file have run; a later research run then uses those results.

Fonts and motion capture data are searched only when the brief asks for them (font, typeface; mocap, walk cycle, character animation). Sound is searched only for sound briefs.

Sites without a usable API (Mixkit, LottieFiles, Mixamo, KayKit) are never fetched. They come back under "Search by hand" with a ready search link, a license note and a library folder name. Files placed in that folder are found by the "local" source in later runs.

Sources: ${SOURCES.map(source => `${source.name} (${source.mediaTypes.join(", ").replace(/_/g, " ")})`).join("; ")}. A source that needs an API key is skipped, and named in the gaps, until its key is set. Searching another media type than the one asked for can surface alternatives, such as stock video of a requested 3D object.

Example: brief="Find a free 3D coin stack for a mobile banking splash screen. I need an editable model, separate coins I can animate in Blender, and permission for commercial use.", subject="coin stack"`,
      inputSchema: z.strictObject({
        brief: z.string().min(3).max(4000).describe("The creative brief in plain words"),
        subject: z
          .string()
          .min(2)
          .max(200)
          .optional()
          .describe("The thing to find, e.g. 'coin stack'. Derived from the brief's first clause when omitted"),
        media_type: z.enum(MEDIA_TYPES).optional().describe("Requested media type. Derived from the brief when omitted"),
        requirements: z
          .array(
            z.strictObject({
              kind: z.enum(REQUIREMENT_KINDS).describe("What the requirement is about"),
              value: z
                .string()
                .min(1)
                .describe(
                  "media_type: 3d_model|texture|hdri|video|lottie|image|audio|font|motion; subject: text; price: free; license: commercial_use; format: editable|blend|gltf|fbx|usd|mp4; structure: separate_objects|rigged|animated|transparent_background; orientation: portrait|landscape|square; resolution: hd|full_hd|4k"
                ),
              must: z.boolean().default(true).describe("false for nice-to-have requirements"),
              text: z.string().optional().describe("Readable wording; generated when omitted")
            })
          )
          .max(20)
          .optional()
          .describe("Exact requirements. Replaces the ones read from the brief"),
        sources: z
          .array(z.string().min(2).max(40))
          .max(20)
          .optional()
          .describe(`Only search these sources, e.g. ["coverr"]. Saves rate-limited quotas. Known: ${SOURCES.map(s => s.id).join(", ")}`),
        extra_terms: z
          .array(z.string().min(2).max(40))
          .max(20)
          .default([])
          .describe("More search terms to try, e.g. synonyms or tags the source may use"),
        limit: z.number().int().min(1).max(30).default(10).describe("Maximum candidates to return"),
        inspect_top: z
          .number()
          .int()
          .min(0)
          .max(10)
          .default(5)
          .describe("How many top candidates to inspect for their real file lists"),
        response_format: responseFormat
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async ({ brief, subject, media_type, requirements, sources, extra_terms, limit, inspect_top, response_format }, ctx) => {
      const parsed = parseBrief(brief, subject, media_type);
      if (requirements) {
        parsed.requirements = requirements.map(
          (item): Requirement => ({
            id: `${item.kind}:${item.value}`,
            kind: item.kind,
            value: item.value,
            must: item.must,
            text: item.text ?? requirementText(item.kind, item.value)
          })
        );
        const typeRequirement = requirements.find(item => item.kind === "media_type");
        if (typeRequirement && (MEDIA_TYPES as readonly string[]).includes(typeRequirement.value)) {
          parsed.media_types = [typeRequirement.value as (typeof MEDIA_TYPES)[number]];
        }
      }
      if (parsed.subject_terms.length === 0 && extra_terms.length === 0) {
        throw new Error("Could not tell what to search for. Pass subject, e.g. subject=\"coin stack\".");
      }
      const result = await runResearch(brief, parsed, {
        extraTerms: extra_terms.map(term => term.toLowerCase()),
        limit,
        inspectTop: inspect_top,
        sources,
        signal: ctx.mcpReq.signal
      });

      // Stay under the character limit by returning fewer candidates
      let output = respond(response_format, result, () => toMarkdown(result));
      while (!fits(output) && result.candidates.length > 1) {
        result.candidates = result.candidates.slice(0, Math.ceil(result.candidates.length / 2));
        output = respond(response_format, result, () => toMarkdown(result));
      }
      return output;
    }
  );
}
