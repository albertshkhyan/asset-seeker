import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { analyzeFile, ANALYZER_KINDS } from "../analyze/index.js";
import { DOWNLOADS_DIR } from "../config.js";
import type { AnalysisResult } from "../types.js";
import { respond, responseFormat } from "./respond.js";

function value(input: unknown): string {
  if (Array.isArray(input)) {
    if (input.every(item => typeof item !== "object" || item === null)) return input.join(", ") || "none";
    return input.map(item => JSON.stringify(item)).join("; ");
  }
  if (typeof input === "object" && input !== null) return JSON.stringify(input);
  return String(input);
}

function toMarkdown(result: AnalysisResult, linked: string | undefined): string {
  const lines = [`# ${result.kind} analysis: ${result.file}`];
  if (linked) lines.push(`Linked to download ${linked}; research_assets will use these facts.`);
  lines.push("", "## Key facts");
  for (const [key, fact] of Object.entries(result.facts)) {
    if (fact !== undefined) lines.push(`- ${key.replace(/_/g, " ")}: ${value(fact)}`);
  }
  lines.push("", "## Details");
  for (const [key, detail] of Object.entries(result.details)) {
    if (detail !== undefined) lines.push(`- ${key.replace(/_/g, " ")}: ${value(detail)}`);
  }
  if (result.warnings.length) {
    lines.push("", "## Warnings");
    for (const warning of result.warnings) lines.push(`- ${warning}`);
  }
  return lines.join("\n");
}

export function registerAnalyzeTool(server: McpServer): void {
  server.registerTool(
    "analyze_asset_file",
    {
      title: "Analyze a downloaded asset file",
      description: `Inspect a local asset file and report what it actually contains.

- 3D glTF/GLB: mesh objects, triangles, materials, skins (rig), animation clips with durations, textures, bounds.
- 3D .blend: objects by type, separate mesh objects, materials, armatures, actions, scene fps, frame range, resolution, transparent film, missing images. Runs Blender headless with the file's own scripts disabled.
- Video (mp4, mov, webm, mkv): resolution, duration, frame rate, codec, pixel format, alpha channel, audio streams (ffprobe).
- Audio (mp3, wav, ogg, flac, m4a, aiff): duration, channels, sample rate, codec, bit rate (ffprobe).
- Images (jpg, png, webp, tiff): size, orientation, alpha channel (ffprobe).
- Lottie JSON: dimensions, frame rate, duration, layers, external image dependencies.

When the file came from download_asset or sits in the local library folder, the result is linked to that asset and research_assets uses it to settle "unknown" requirements. Relative paths resolve against ${DOWNLOADS_DIR}.`,
      inputSchema: z.strictObject({
        path: z.string().min(1).max(4000).describe("File path, absolute or relative to the downloads folder"),
        kind: z.enum(ANALYZER_KINDS).default("auto").describe("Analyzer to use; 'auto' picks from the file extension"),
        response_format: responseFormat
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ path, kind, response_format }, ctx) => {
      const { result, link } = await analyzeFile(path, kind, ctx.mcpReq.signal);
      const linked = link.source && link.asset_id ? `${link.source}/${link.asset_id} (${link.variant})` : undefined;
      return respond(response_format, { ...result, linked_asset: link }, () => toMarkdown(result, linked));
    }
  );
}
