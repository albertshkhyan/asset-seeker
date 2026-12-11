import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { getSource, SOURCES, sourceForUrl } from "../sources/index.js";
import type { SourceAdapter } from "../sources/types.js";
import type { AssetDetail } from "../types.js";
import { megabytes, respond, responseFormat } from "./respond.js";

function toMarkdown(detail: AssetDetail, source: SourceAdapter): string {
  const lines = [
    `# ${detail.title} (${detail.source}/${detail.asset_id})`,
    `- Page: ${detail.page_url}`,
    `- Type: ${detail.media_type.replace("_", " ")}`,
    `- Creators: ${detail.creators.map(creator => `${creator.name}${creator.role ? ` (${creator.role})` : ""}${creator.url ? `, ${creator.url}` : ""}`).join("; ") || "not listed"}`,
    `- Price: ${detail.price.free ? "free" : (detail.price.note ?? "not listed")}`,
    `- License: ${detail.license ? `${detail.license.name}, ${detail.license.url}. Commercial use: ${detail.license.commercial_use === null ? "unknown" : detail.license.commercial_use ? "yes" : "no"}. Attribution required: ${detail.license.attribution_required === null ? "unknown" : detail.license.attribution_required ? "yes" : "no"}.` : "not found"}`
  ];
  if (detail.license?.restrictions?.length) lines.push(`- License forbids: ${detail.license.restrictions.join("; ")}`);
  if (detail.preview_url) lines.push(`- Preview: ${detail.preview_url}`);
  if (detail.tags.length) lines.push(`- Tags: ${detail.tags.join(", ")}`);
  for (const [key, value] of Object.entries(detail.stats)) {
    lines.push(`- ${key.replace(/_/g, " ")}: ${Array.isArray(value) ? value.join(" × ") : value}`);
  }
  if (detail.description) lines.push("", detail.description);

  lines.push("", "## Download options", "Pass the variant ID to download_asset. Sizes include required files.");
  const groups = new Map<string, string[]>();
  for (const variant of detail.variants) {
    const size = variant.total_size > 0 ? ` ${megabytes(variant.total_size)}` : "";
    const label = `\`${variant.id}\`${size}${variant.includes.length ? `, ${variant.includes.length} extra files` : ""}`;
    groups.set(variant.group, [...(groups.get(variant.group) ?? []), label]);
  }
  for (const [group, labels] of groups) lines.push(`- ${group}: ${labels.join(" · ")}`);
  if (detail.variants.some(variant => variant.total_size === 0)) {
    lines.push("", `${source.name} does not publish file sizes, so sizes are not shown.`);
  }
  if (source.attributionNotice) lines.push("", source.attributionNotice);
  return lines.join("\n");
}

export function registerInspectTool(server: McpServer): void {
  server.registerTool(
    "inspect_asset",
    {
      title: "Inspect an asset page",
      description: `Read one asset's public details: title, creators, preview, price, license with its link, tags, stats, and every downloadable variant with sizes and required files.

Pass either a page URL (e.g. https://polyhaven.com/a/ArmChair_01, https://sketchfab.com/3d-models/<slug>-<id>, https://commons.wikimedia.org/wiki/File:<name> or https://fonts.google.com/specimen/<Family>) or source plus asset_id from research_assets. Variant IDs it returns (e.g. "gltf/1k/gltf", "hd/1080x1920/mp4") go to download_asset.

Supported sources: ${SOURCES.map(source => `${source.name} (${source.id})`).join(", ")}.`,
      inputSchema: z.strictObject({
        url: z.string().max(2000).optional().describe("Asset page URL. Use instead of source and asset_id"),
        source: z.string().optional().describe("Source ID from research_assets, e.g. 'polyhaven'"),
        asset_id: z.string().max(600).optional().describe("Asset ID within the source, e.g. 'ArmChair_01'"),
        include_files: z.boolean().default(false).describe("JSON only: list every required file per variant"),
        response_format: responseFormat
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    async ({ url, source, asset_id, include_files, response_format }, ctx) => {
      let adapter;
      let assetId: string;
      if (url) {
        ({ source: adapter, assetId } = sourceForUrl(url));
      } else if (source && asset_id) {
        adapter = getSource(source);
        assetId = asset_id;
      } else {
        throw new Error("Pass either url, or both source and asset_id.");
      }
      const detail = await adapter.inspect(assetId, ctx.mcpReq.signal);
      const data = include_files
        ? detail
        : { ...detail, variants: detail.variants.map(({ includes, ...rest }) => ({ ...rest, include_count: includes.length })) };
      return respond(response_format, data, () => toMarkdown(detail, adapter));
    }
  );
}
