import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { DOWNLOADS_DIR } from "../config.js";
import { downloadAsset } from "../download.js";
import { megabytes, respond, responseFormat } from "./respond.js";

export function registerDownloadTool(server: McpServer): void {
  server.registerTool(
    "download_asset",
    {
      title: "Download an asset variant",
      description: `Download one variant of an asset with every file it needs, verify checksums where the source publishes them, and save a manifest.json beside it.

The manifest records the source URL, creators, license with its link, attribution text, and each file's URL, size and MD5, so the asset can be traced later. Sources without published checksums (Pexels) record the MD5 of what arrived, marked verified: null. Files go to ${DOWNLOADS_DIR}/<source>/<asset_id>/<variant>/.

Sketchfab downloads need SKETCHFAB_API_KEY; its short-lived links are requested at download time and not kept. Files from the local library are not copied: the manifest records them where they are.

Get variant IDs from inspect_asset (e.g. "blend/1k/blend", "hd/1080x1920/mp4"). Downloading the same variant again returns the existing manifest unless overwrite is true. Run analyze_asset_file on main_file afterwards to check object count, rig and animation.`,
      inputSchema: z.strictObject({
        source: z.string().describe("Source ID, e.g. 'polyhaven'"),
        asset_id: z.string().min(1).max(600).describe("Asset ID, e.g. 'ArmChair_01'"),
        variant: z.string().min(3).max(100).describe("Variant ID from inspect_asset, e.g. 'gltf/1k/gltf'"),
        overwrite: z.boolean().default(false).describe("Download again even if this variant is already on disk"),
        max_total_mb: z
          .number()
          .min(1)
          .max(5000)
          .default(500)
          .describe("Refuse variants larger than this. Enforced while streaming when the source publishes no sizes"),
        response_format: responseFormat
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    async ({ source, asset_id, variant, overwrite, max_total_mb, response_format }, ctx) => {
      const { manifest, reused, manifest_path, source_note } = await downloadAsset(source, asset_id, variant, {
        overwrite,
        maxTotalMb: max_total_mb,
        signal: ctx.mcpReq.signal
      });
      const total = manifest.files.reduce((sum, file) => sum + file.size, 0);
      const verified = manifest.files.filter(file => file.verified).length;
      return respond(response_format, { ...manifest, reused, manifest_path, source_note }, () =>
        [
          `# ${reused ? "Already downloaded" : "Downloaded"}: ${manifest.title} (${manifest.variant})`,
          `- Main file: ${manifest.main_file}`,
          `- Folder: ${manifest.folder}`,
          `- Files: ${manifest.files.length}, ${megabytes(total)}, ${verified ? `${verified} verified by MD5` : "no published checksums to verify against"}`,
          `- License: ${manifest.license ? `${manifest.license.id}, ${manifest.license.url}` : "not verified"}`,
          `- Attribution: ${manifest.attribution}`,
          `- Manifest: ${manifest_path}`,
          ...(source_note ? [`- ${source_note}`] : []),
          "",
          "Next: analyze_asset_file with the main file path."
        ].join("\n")
      );
    }
  );
}
