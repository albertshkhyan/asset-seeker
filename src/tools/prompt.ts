import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { buildPrompt, PROMPT_TARGETS } from "../prompt.js";
import { respond, responseFormat } from "./respond.js";

export function registerPromptTool(server: McpServer): void {
  server.registerTool(
    "build_generation_prompt",
    {
      title: "Build a generation prompt for a gap",
      description: `Write a ready-to-paste prompt for creating what research could not find.

Targets:
- blender: a prompt asking for a headless Blender Python script that builds the scene with separate named objects, procedural materials, keyframed motion, and render settings.
- image: a prompt for an image generator with composition, background and exclusions.
- video: a prompt for a video generator with duration, frame rate, camera and a keyable background.

Returns the prompt, the output specs, and checks to run on the result (usually analyze_asset_file). Use research_assets' missing_requirements as "missing". The prompt is a structured starting point: add brief-specific details such as counts, timing and look before using it.

Example: target="blender", missing=["Parts are separate objects that can be animated individually"], specs={width:1080, height:1920, fps:30, duration_s:2, background:"transparent"}`,
      inputSchema: z.strictObject({
        brief: z.string().min(3).max(4000).describe("The original creative brief"),
        missing: z.array(z.string().min(2).max(300)).min(1).max(20).describe("Requirements that research could not satisfy"),
        target: z.enum(PROMPT_TARGETS).describe("Where the prompt will be used"),
        specs: z
          .strictObject({
            width: z.number().int().min(16).max(8192).optional().describe("Output width in px. Default 1080"),
            height: z.number().int().min(16).max(8192).optional().describe("Output height in px. Default 1920"),
            fps: z.number().min(1).max(120).optional().describe("Frame rate. Default 30"),
            duration_s: z.number().min(0.1).max(600).optional().describe("Duration in seconds. Default 2"),
            background: z.enum(["transparent", "solid", "scene"]).optional().describe("Default transparent"),
            style: z.string().max(300).optional().describe("Look and feel, e.g. 'glossy gold, soft studio light'"),
            deliverables: z.array(z.string().max(300)).max(10).optional().describe("Override the default deliverables")
          })
          .default({})
          .describe("Output specs"),
        response_format: responseFormat
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ brief, missing, target, specs, response_format }) => {
      const result = buildPrompt(brief, missing, target, specs);
      return respond(response_format, result, () =>
        [
          `# ${target} prompt`,
          "",
          "```text",
          result.prompt,
          "```",
          "",
          "## Output specs",
          ...Object.entries(result.output_specs).map(([key, spec]) => `- ${key.replace(/_/g, " ")}: ${spec}`),
          "",
          "## Check the result",
          ...result.verification.map(step => `- ${step}`)
        ].join("\n")
      );
    }
  );
}
