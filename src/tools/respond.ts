import * as z from "zod/v4";
import { CHARACTER_LIMIT } from "../config.js";

export const responseFormat = z
  .enum(["markdown", "json"])
  .default("markdown")
  .describe("'markdown' for readable text, 'json' for structured data");

export type ResponseFormat = z.infer<typeof responseFormat>;

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
}

/** JSON mode returns structuredContent plus the same data as text; Markdown mode returns text only. */
export function respond(format: ResponseFormat, data: object, markdown: () => string): ToolResult {
  if (format === "json") {
    return {
      content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      structuredContent: data as Record<string, unknown>
    };
  }
  return { content: [{ type: "text", text: markdown() }] };
}

export function fits(result: ToolResult): boolean {
  return result.content.every(block => block.text.length <= CHARACTER_LIMIT);
}

export function megabytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
