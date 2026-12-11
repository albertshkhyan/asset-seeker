#!/usr/bin/env node
/**
 * AssetSeeker MCP server: research creative assets against a brief, verify them,
 * download them with license evidence, and write generation prompts for gaps.
 * Serves stdio; log only to stderr.
 */
import "./env.js"; // first: loads .env.local before any module reads process.env
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { SERVER_NAME, SERVER_VERSION } from "./config.js";
import { registerAnalyzeTool } from "./tools/analyze.js";
import { registerDownloadTool } from "./tools/download.js";
import { registerInspectTool } from "./tools/inspect.js";
import { registerPromptTool } from "./tools/prompt.js";
import { registerResearchTool } from "./tools/research.js";

function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  registerResearchTool(server);
  registerInspectTool(server);
  registerDownloadTool(server);
  registerAnalyzeTool(server);
  registerPromptTool(server);
  return server;
}

serveStdio(createServer);
console.error(`${SERVER_NAME} ${SERVER_VERSION} running on stdio`);
