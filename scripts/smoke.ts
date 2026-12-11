/**
 * Self-check: starts the built server over stdio, calls all five tools, and exits non-zero on any failure.
 * Uses live keyless APIs (Poly Haven, NASA, Openverse, Wikimedia Commons, Google Fonts, CMU mocap), local mocks
 * of Pexels, Coverr and Sketchfab, and Freesound live only when a Freesound key is available. A temporary ASSET_SEEKER_HOME keeps your real cache untouched,
 * and .env.local loading is switched off for the server, so a test never spends your real Coverr quota.
 * Run with: npm run build && npm run smoke
 */
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { parseEnv } from "node:util";
import { COVERR_MOCK_KEY, startCoverrMock } from "./coverr-mock.js";
import { MOCK_KEY, startPexelsMock } from "./pexels-mock.js";
import { COIN_UID, makeCoinGlb, SKETCHFAB_MOCK_KEY, startSketchfabMock } from "./sketchfab-mock.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "assetseeker-smoke-"));
const withBlend = process.argv.includes("--blend");
const mock = await startPexelsMock(home);
const coverrMock = await startCoverrMock(home);
const sketchfabMock = await startSketchfabMock();

// The Coverr key reaches the server through an env file, which also tests .env loading
const envFile = path.join(home, "test.env");
fs.writeFileSync(
  envFile,
  `COVERR_API_KEY=${COVERR_MOCK_KEY}\nCOVERR_API_BASE=${coverrMock.base}\nSKETCHFAB_API_KEY=${SKETCHFAB_MOCK_KEY}\nSKETCHFAB_API_BASE=${sketchfabMock.base}/v3\n`
);

// Freesound runs live when a key exists in the environment or .env.local; it is passed on, never printed
let freesoundKey = process.env.FREESOUND_API_KEY ?? process.env.FREESOUNDS_CLIENT_SECRET_API_KEY;
if (!freesoundKey && fs.existsSync(".env.local")) {
  const local = parseEnv(fs.readFileSync(".env.local", "utf8"));
  freesoundKey = local.FREESOUND_API_KEY ?? local.FREESOUNDS_CLIENT_SECRET_API_KEY;
}

async function connect(env: Record<string, string>): Promise<Client> {
  const connected = new Client({ name: "assetseeker-smoke", version: "1.0.0" });
  await connected.connect(
    new StdioClientTransport({
      command: "node",
      args: ["dist/index.js"],
      env: {
        ...getDefaultEnvironment(),
        ...(process.env.BLENDER_PATH ? { BLENDER_PATH: process.env.BLENDER_PATH } : {}),
        ...(process.env.FFPROBE_PATH ? { FFPROBE_PATH: process.env.FFPROBE_PATH } : {}),
        ...env
      },
      stderr: "ignore"
    })
  );
  return connected;
}

const client = await connect({
  ASSET_SEEKER_HOME: home,
  ASSET_SEEKER_ENV_FILE: envFile,
  PEXELS_API_KEY: MOCK_KEY,
  PEXELS_API_BASE: `${mock.base}/v1`,
  ...(freesoundKey ? { FREESOUND_API_KEY: freesoundKey } : {})
});

type Result = { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: unknown };
async function call(name: string, args: Record<string, unknown>): Promise<Result> {
  const result = (await client.callTool({ name, arguments: args })) as Result;
  assert.ok(!result.isError, `${name} failed: ${result.content.map(block => block.text).join(" ")}`);
  return result;
}
const step = (label: string) => console.error(`✓ ${label}`);

const { tools } = await client.listTools();
assert.deepEqual(
  tools.map(tool => tool.name).sort(),
  ["analyze_asset_file", "build_generation_prompt", "download_asset", "inspect_asset", "research_assets"]
);
step("five tools listed");

// 1. The coin-stack brief: Poly Haven has no coins, so expect no strong match and a generation fallback
const coinBrief =
  "Find a free 3D coin stack for a mobile banking splash screen. I need an editable model, separate coins I can animate in Blender, and permission for commercial use.";
const coin = (await call("research_assets", { brief: coinBrief, sources: ["polyhaven", "pexels"], response_format: "json" })).structuredContent as {
  subject_terms: string[];
  requirements: { id: string }[];
  counts: { strong: number };
  candidates: { source: string; asset_id: string; verdict: string }[];
  suggested_generation: { missing: string[] } | null;
};
assert.deepEqual(coin.subject_terms, ["coin", "stack"]);
const ids = coin.requirements.map(requirement => requirement.id);
for (const id of ["price:free", "license:commercial_use", "format:editable", "structure:separate_objects", "media_type:3d_model"]) {
  assert.ok(ids.includes(id), `coin brief should yield requirement ${id}`);
}
assert.equal(coin.counts.strong, 0, "no strong coin-stack match expected without file analysis");
assert.ok(coin.suggested_generation && coin.suggested_generation.missing.length > 0);
// A stock video of the whole subject surfaces as an alternative to the 3D model
const coinVideo = coin.candidates.find(candidate => candidate.source === "pexels" && candidate.asset_id === "3003");
assert.equal(coinVideo?.verdict, "alternative", "Pexels 'stack of gold coins' should be an alternative");
step(`research_assets coin brief: ${JSON.stringify(coin.counts)}`);

// 2. A brief Poly Haven can serve, to exercise ranking and inspection
const chair = (await call("research_assets", {
  brief: "Free armchair model for a living-room scene, commercial use, glTF",
  sources: ["polyhaven"],
  response_format: "json"
})).structuredContent as { candidates: { asset_id: string; verdict: string; inspected: boolean; checks: { requirement_id: string; status: string }[] }[] };
assert.ok(chair.candidates.length > 0, "expected armchair candidates");
const top = chair.candidates[0];
assert.ok(top.inspected, "top candidate should be inspected");
assert.equal(top.checks.find(check => check.requirement_id === "license:commercial_use")?.status, "met");
step(`research_assets armchair: top ${top.asset_id} (${top.verdict})`);

// 3. Markdown output stays readable
const markdown = await call("research_assets", { brief: "free wooden crate 3d model", sources: ["polyhaven"] });
assert.match(markdown.content[0].text ?? "", /# Research:/);
step("research_assets markdown");

// 4. Inspect by URL
const inspected = (await call("inspect_asset", { url: "https://polyhaven.com/a/ArmChair_01", response_format: "json" }))
  .structuredContent as { title: string; license: { id: string }; variants: { id: string }[] };
assert.equal(inspected.license.id, "CC0-1.0");
assert.ok(inspected.variants.some(variant => variant.id === "gltf/1k/gltf"));
step(`inspect_asset: ${inspected.title}, ${inspected.variants.length} variants`);

// 5. Download a glTF variant and analyze it
const downloaded = (await call("download_asset", {
  source: "polyhaven",
  asset_id: "ArmChair_01",
  variant: "gltf/1k/gltf",
  response_format: "json"
})).structuredContent as { main_file: string; files: { verified: boolean | null }[]; reused: boolean };
assert.ok(fs.existsSync(downloaded.main_file));
assert.ok(downloaded.files.every(file => file.verified !== false));
const again = (await call("download_asset", { source: "polyhaven", asset_id: "ArmChair_01", variant: "gltf/1k/gltf", response_format: "json" }))
  .structuredContent as { reused: boolean };
assert.equal(again.reused, true, "second download should reuse the manifest");
step(`download_asset: ${downloaded.files.length} files, reused on repeat`);

const gltf = (await call("analyze_asset_file", { path: downloaded.main_file, response_format: "json" })).structuredContent as {
  facts: { mesh_objects: number; missing_dependencies: number };
  linked_asset: { asset_id?: string };
};
assert.ok(gltf.facts.mesh_objects >= 1);
assert.equal(gltf.facts.missing_dependencies, 0, "all textures should load");
assert.equal(gltf.linked_asset.asset_id, "ArmChair_01");
step(`analyze_asset_file glTF: ${JSON.stringify(gltf.facts)}`);

// 6. Research again: the analysis now settles separate_objects for ArmChair_01
const after = (await call("research_assets", {
  brief: "armchair",
  subject: "armchair",
  requirements: [
    { kind: "subject", value: "armchair" },
    { kind: "structure", value: "separate_objects" }
  ],
  sources: ["polyhaven"],
  response_format: "json"
})).structuredContent as { candidates: { asset_id: string; checks: { requirement_id: string; status: string }[] }[] };
const armchair = after.candidates.find(candidate => candidate.asset_id === "ArmChair_01");
assert.ok(armchair, "ArmChair_01 should be a candidate");
assert.notEqual(armchair.checks.find(check => check.requirement_id === "structure:separate_objects")?.status, "unknown");
step("research_assets reuses analysis facts");

// 7. Video with alpha, made locally with ffmpeg when available
const video = path.join(home, "alpha.webm");
try {
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red@0.5:s=320x240:d=1:r=25,format=yuva420p", "-c:v", "libvpx-vp9", "-y", video]);
  const probed = (await call("analyze_asset_file", { path: video, response_format: "json" })).structuredContent as {
    facts: { width: number; has_alpha: boolean; fps: number };
  };
  assert.equal(probed.facts.width, 320);
  assert.equal(probed.facts.has_alpha, true);
  step(`analyze_asset_file video: ${JSON.stringify(probed.facts)}`);
} catch (error) {
  if (error instanceof assert.AssertionError) throw error;
  console.error("- skipped video check: ffmpeg not available");
}

// 8. Lottie
const lottie = path.join(home, "anim.json");
fs.writeFileSync(
  lottie,
  JSON.stringify({ v: "5.7.0", w: 512, h: 512, fr: 30, ip: 0, op: 60, layers: [{}], assets: [{ id: "img_0", u: "images/", p: "coin.png", e: 0 }] })
);
const lottieResult = (await call("analyze_asset_file", { path: lottie, response_format: "json" })).structuredContent as {
  facts: { duration_s: number; missing_dependencies: number };
};
assert.equal(lottieResult.facts.duration_s, 2);
assert.equal(lottieResult.facts.missing_dependencies, 1);
step("analyze_asset_file lottie");

// 9. Optional: .blend through headless Blender (slower; run with --blend)
if (withBlend) {
  const blend = (await call("download_asset", { source: "polyhaven", asset_id: "ArmChair_01", variant: "blend/1k/blend", response_format: "json" }))
    .structuredContent as { main_file: string };
  const blendResult = (await call("analyze_asset_file", { path: blend.main_file, response_format: "json" })).structuredContent as {
    facts: { mesh_objects: number; fps: number };
  };
  assert.ok(blendResult.facts.mesh_objects >= 1);
  step(`analyze_asset_file blend: ${JSON.stringify(blendResult.facts)}`);
}

// 10. Pexels video, through the local mock
const videoBrief = "Transparent vertical video of gold coins falling, 1080x1920, free for commercial use";
type VideoCandidate = { source: string; asset_id: string; verdict: string; checks: { requirement_id: string; status: string }[] };
const status = (candidate: VideoCandidate | undefined, id: string) => candidate?.checks.find(check => check.requirement_id === id)?.status;
const videoResearch = (await call("research_assets", { brief: videoBrief, sources: ["pexels"], response_format: "json" })).structuredContent as {
  subject_terms: string[];
  requirements: { id: string }[];
  sources_searched: { id: string; active: boolean; note?: string }[];
  candidates: VideoCandidate[];
};
assert.deepEqual(videoResearch.subject_terms, ["gold", "coins"]);
for (const id of ["media_type:video", "orientation:portrait", "resolution:full_hd", "structure:transparent_background"]) {
  assert.ok(videoResearch.requirements.some(requirement => requirement.id === id), `video brief should yield ${id}`);
}
const search = mock.requests.find(request => request.path === "/v1/videos/search" && request.params.query === "gold coins");
assert.ok(search?.authorized, "Pexels search should send the raw key in Authorization");
assert.equal(search.params.orientation, "portrait");
assert.equal(search.params.size, "medium");
assert.match(videoResearch.sources_searched.find(source => source.id === "pexels")?.note ?? "", /requests left this month/);
const falling = videoResearch.candidates.find(candidate => candidate.source === "pexels" && candidate.asset_id === "1001");
assert.equal(status(falling, "orientation:portrait"), "met");
assert.equal(status(falling, "resolution:full_hd"), "met");
assert.equal(status(falling, "structure:transparent_background"), "unknown");
assert.equal(falling?.verdict, "unverified");
const markdownVideo = await call("research_assets", { brief: videoBrief, sources: ["pexels"] });
assert.match(markdownVideo.content[0].text ?? "", /Videos provided by Pexels/);
step("research_assets Pexels: filters sent, portrait and Full HD verified, alpha unknown");

const pexelsDetail = (await call("inspect_asset", { url: "https://www.pexels.com/video/gold-coins-falling-1001/", response_format: "json" }))
  .structuredContent as { title: string; license: { id: string }; creators: { name: string }[]; variants: { id: string }[] };
assert.equal(pexelsDetail.title, "Gold coins falling");
assert.equal(pexelsDetail.license.id, "Pexels-License");
assert.deepEqual(pexelsDetail.variants.map(variant => variant.id), ["hd/1080x1920/mp4", "sd/360x640/mp4"], "HLS should be skipped");
step("inspect_asset Pexels by URL: title from slug, HLS skipped");

const pexelsDownload = (await call("download_asset", { source: "pexels", asset_id: "1001", variant: "sd/360x640/mp4", response_format: "json" }))
  .structuredContent as { main_file: string; attribution: string; files: { verified: boolean | null; md5: string }[] };
assert.ok(fs.existsSync(pexelsDownload.main_file));
assert.equal(pexelsDownload.files[0].verified, null, "Pexels publishes no checksums");
assert.match(pexelsDownload.attribution, /^Video by Test Videographer on Pexels/);
const tooBig = (await client.callTool({
  name: "download_asset",
  arguments: { source: "pexels", asset_id: "1001", variant: "hd/1080x1920/mp4", max_total_mb: 1 }
})) as Result;
assert.equal(tooBig.isError, true, "a 1.5 MB file must be refused under a 1 MB cap");
assert.match(tooBig.content[0].text ?? "", /larger than max_total_mb/);
const hdFolder = path.join(home, "downloads", "pexels", "1001", "hd_1080x1920_mp4");
const leftovers = fs.existsSync(hdFolder) ? fs.readdirSync(hdFolder) : [];
assert.ok(!leftovers.some(name => name.endsWith(".part")), "a refused download should leave no partial file");
step("download_asset Pexels: credit line, no checksum, size cap enforced while streaming");

const clip = (await call("analyze_asset_file", { path: pexelsDownload.main_file, response_format: "json" })).structuredContent as {
  facts: { has_alpha?: boolean };
  linked_asset: { source?: string; asset_id?: string };
};
assert.equal(clip.linked_asset.source, "pexels");
if (clip.facts.has_alpha !== undefined) {
  assert.equal(clip.facts.has_alpha, false);
  const reranked = (await call("research_assets", { brief: videoBrief, sources: ["pexels"], response_format: "json" })).structuredContent as { candidates: VideoCandidate[] };
  const settled = reranked.candidates.find(candidate => candidate.asset_id === "1001");
  assert.equal(status(settled, "structure:transparent_background"), "unmet");
  assert.equal(settled?.verdict, "partial");
  step("analyze_asset_file Pexels clip: no alpha, research re-ranks it to partial");
} else {
  console.error("- skipped Pexels clip analysis: ffmpeg could not make a test clip");
}

// 11. Coverr, through the local mock: key header, free-only and vertical filters, pick-list fields, download ping
const coverrRun = await call("research_assets", { brief: videoBrief, sources: ["coverr"] });
const coverrText = coverrRun.content[0].text ?? "";
const coverrSearch = coverrMock.requests.find(request => request.path === "/videos");
assert.ok(coverrSearch?.authorized, "Coverr search should send x-api-key");
assert.equal(coverrSearch.params.urls, "true");
assert.match(coverrSearch.params.filter, /is_premium:false/);
assert.match(coverrSearch.params.filter, /is_vertical:true/);
assert.match(coverrText, /Gold coins falling \(coverr\/vgoldcoins1\)/);
assert.match(coverrText, /8\.34 s · aspect 9:16 · 1080 × 1920 · 24 fps/);
assert.match(coverrText, /File: http:\/\/127\.0\.0\.1:\d+\/cdn\/vgoldcoins1\/1080p\.mp4/);
assert.match(coverrText, /Coverr requests left this hour/);
assert.match(coverrText, /Videos by Coverr/);
assert.doesNotMatch(coverrText, /pgoldcoins3/, "premium videos must never be offered");
step("research_assets Coverr: key header, free-only and vertical filters, title/id/duration/aspect/URL shown");

const coverrById = (await call("inspect_asset", { url: "https://coverr.co/videos/gold-coins-falling-vgoldcoins1", response_format: "json" }))
  .structuredContent as { asset_id: string; variants: { id: string }[] };
assert.equal(coverrById.asset_id, "vgoldcoins1");
assert.deepEqual(coverrById.variants.map(variant => variant.id), ["mp4/1080p/mp4", "preview/360p/mp4"]);
const coverrDownload = (await call("download_asset", { source: "coverr", asset_id: "vgoldcoins1", variant: "preview/360p/mp4", response_format: "json" }))
  .structuredContent as { main_file: string; attribution: string; source_note?: string };
assert.ok(fs.existsSync(coverrDownload.main_file));
assert.match(coverrDownload.attribution, /Videos by Coverr/);
assert.match(coverrDownload.source_note ?? "", /reported to Coverr/);
assert.ok(coverrMock.requests.some(request => request.method === "PATCH" && request.path === "/videos/vgoldcoins1/stats/downloads"));
step("inspect_asset and download_asset Coverr: slug URL, preview variant, download ping sent");

// A spent hourly budget stops Coverr calls before they reach the API, and research says why
const budgetClient = await connect({ ASSET_SEEKER_HOME: home, ASSET_SEEKER_ENV_FILE: envFile, COVERR_REQUESTS_PER_HOUR: "1" });
const before = coverrMock.requests.length;
const spent = (await budgetClient.callTool({
  name: "research_assets",
  arguments: { brief: "vertical video of a sunset", sources: ["coverr"], response_format: "json" }
})) as Result;
await budgetClient.close();
assert.ok(!spent.isError);
assert.ok((spent.structuredContent as { gaps: string[] }).gaps.some(gap => /request budget is used up/.test(gap)));
assert.equal(coverrMock.requests.length, before, "no request may reach Coverr once the budget is spent");
step("Coverr hourly budget enforced locally");

// 12. NASA and Openverse, live and keyless
const nasaRun = (await call("research_assets", { brief: "Landscape video of the Earth from orbit", sources: ["nasa"], limit: 3, inspect_top: 2, response_format: "json" }))
  .structuredContent as { candidates: { asset_id: string; checks: { requirement_id: string; status: string }[] }[]; sources_searched: { id: string; active: boolean }[] };
assert.equal(nasaRun.sources_searched[0]?.active, true);
assert.ok(nasaRun.candidates.length > 0, "NASA should return Earth videos");
const nasaDetail = (await call("inspect_asset", { source: "nasa", asset_id: nasaRun.candidates[0].asset_id, response_format: "json" }))
  .structuredContent as { license: { commercial_use: boolean | null; id: string }; variants: { id: string }[] };
assert.equal(nasaDetail.license.id, "NASA-Media-Guidelines");
assert.ok(nasaDetail.variants.some(variant => variant.id.startsWith("video/")), "NASA videos should offer video files");
step(`NASA live: ${nasaRun.candidates.length} candidates, ${nasaDetail.variants.length} variants`);

const openverseRun = (await call("research_assets", { brief: "Photo of gold coins, commercial use", sources: ["openverse"], limit: 3, response_format: "json" }))
  .structuredContent as { candidates: { asset_id: string; verdict: string }[] };
const photo = openverseRun.candidates.find(candidate => candidate.verdict === "strong");
assert.ok(photo, "Openverse should find a commercially licensed gold-coin photo");
const photoDetail = (await call("inspect_asset", { source: "openverse", asset_id: photo.asset_id, response_format: "json" }))
  .structuredContent as { variants: { id: string }[]; license: { commercial_use: boolean } };
assert.equal(photoDetail.license.commercial_use, true);
const photoFile = (await call("download_asset", { source: "openverse", asset_id: photo.asset_id, variant: photoDetail.variants[0].id, max_total_mb: 25, response_format: "json" }))
  .structuredContent as { main_file: string; attribution: string };
assert.ok(photoFile.attribution.length > 10);
const photoFacts = (await call("analyze_asset_file", { path: photoFile.main_file, response_format: "json" })).structuredContent as {
  facts: { width: number; height: number };
};
assert.ok(photoFacts.facts.width > 0 && photoFacts.facts.height > 0);
step(`Openverse live: photo ${photoFacts.facts.width} × ${photoFacts.facts.height}, downloaded with credit line`);

// 13. Freesound, live when a key is available
if (freesoundKey) {
  const soundRun = (await call("research_assets", { brief: "Coin drop sound effect, free for commercial use", sources: ["freesound", "openverse"], limit: 10, response_format: "json" }))
    .structuredContent as { candidates: { source: string; asset_id: string; verdict: string; page_url: string }[] };
  const pages = soundRun.candidates.map(candidate => candidate.page_url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""));
  assert.equal(new Set(pages).size, pages.length, "a sound found at Freesound and through Openverse should appear once");
  const sound = soundRun.candidates.find(candidate => candidate.source === "freesound" && candidate.verdict === "strong");
  assert.ok(sound, "Freesound should find a commercially licensed coin drop");
  const soundFile = (await call("download_asset", { source: "freesound", asset_id: sound.asset_id, variant: "preview/hq/mp3", response_format: "json" }))
    .structuredContent as { main_file: string };
  const soundFacts = (await call("analyze_asset_file", { path: soundFile.main_file, response_format: "json" })).structuredContent as {
    kind: string;
    facts: { duration_s: number };
  };
  assert.equal(soundFacts.kind, "audio");
  assert.ok(soundFacts.facts.duration_s > 0);
  step(`Freesound live: ${sound.asset_id}, preview ${soundFacts.facts.duration_s} s, no duplicates across sources`);
} else {
  console.error("- skipped Freesound: no FREESOUND_API_KEY or FREESOUNDS_CLIENT_SECRET_API_KEY");
}

// 13a. Sketchfab, through the local mock: keyless search, token only on download, signed links never kept
const sketchfabRun = (await call("research_assets", { brief: coinBrief, sources: ["sketchfab"], response_format: "json" })).structuredContent as {
  candidates: { asset_id: string; page_url: string; license: { id: string } | null; checks: { requirement_id: string; status: string }[] }[];
  sources_searched: { attribution?: string }[];
};
const sketchfabSearch = sketchfabMock.requests.find(request => request.path === "/v3/search");
assert.equal(sketchfabSearch?.params.downloadable, "true");
assert.equal(sketchfabSearch?.params.type, "models");
assert.equal(sketchfabSearch?.authorization, undefined, "Sketchfab search must not send the token");
assert.deepEqual(sketchfabRun.candidates.map(candidate => candidate.asset_id), [COIN_UID], "store-licensed and age-restricted models must be left out");
assert.equal(sketchfabRun.candidates[0].license?.id, "CC-BY-4.0");
assert.equal(sketchfabRun.candidates[0].page_url, `https://sketchfab.com/models/${COIN_UID}`);
assert.equal(sketchfabRun.candidates[0].checks.find(check => check.requirement_id === "structure:separate_objects")?.status, "unknown");
assert.match(sketchfabRun.sources_searched[0].attribution ?? "", /provided by Sketchfab/);
const sketchfabDetail = (await call("inspect_asset", { url: `https://sketchfab.com/3d-models/stack-of-gold-coins-${COIN_UID}`, response_format: "json" }))
  .structuredContent as { asset_id: string; variants: { id: string }[] };
assert.equal(sketchfabDetail.asset_id, COIN_UID);
assert.deepEqual(sketchfabDetail.variants.map(variant => variant.id), ["glb/original/glb", "usdz/original/usdz", "gltf/original/zip", "source/original/zip"]);
const sketchfabFile = (await call("download_asset", { source: "sketchfab", asset_id: COIN_UID, variant: "glb/original/glb", response_format: "json" }))
  .structuredContent as { main_file: string; attribution: string; files: { url: string }[] };
const sketchfabLink = sketchfabMock.requests.find(request => request.path === `/v3/models/${COIN_UID}/download`);
assert.equal(sketchfabLink?.authorization, `Token ${SKETCHFAB_MOCK_KEY}`, "Sketchfab download must send the token");
assert.ok(fs.existsSync(sketchfabFile.main_file));
assert.match(sketchfabFile.attribution, /Smoke Artist.*Sketchfab.*CC BY 4\.0/);
assert.ok(!JSON.stringify(sketchfabFile).includes("X-Amz-Signature"), "signed links must not be written to the manifest");
const sketchfabFacts = (await call("analyze_asset_file", { path: sketchfabFile.main_file, response_format: "json" })).structuredContent as {
  facts: { mesh_objects: number };
};
assert.equal(sketchfabFacts.facts.mesh_objects, 3);
const searchesBefore = sketchfabMock.requests.filter(request => request.path === "/v3/search").length;
const sketchfabAfter = (await call("research_assets", { brief: coinBrief, sources: ["sketchfab"], response_format: "json" })).structuredContent as typeof sketchfabRun;
assert.equal(sketchfabAfter.candidates[0].checks.find(check => check.requirement_id === "structure:separate_objects")?.status, "met");
assert.equal(sketchfabMock.requests.filter(request => request.path === "/v3/search").length, searchesBefore, "the second research run should use the cache");
step("Sketchfab: keyless search, token on download only, GLB analyzed, signed link not kept");

// 13b. Wikimedia Commons, live and keyless
const commonsRun = (await call("research_assets", { brief: "Photo of gold coins, commercial use", sources: ["commons"], limit: 5, response_format: "json" }))
  .structuredContent as { candidates: { asset_id: string; verdict: string; media_type: string }[] };
const commonsPhoto = commonsRun.candidates.find(candidate => candidate.verdict === "strong" && candidate.media_type === "image");
assert.ok(commonsPhoto, "Commons should find a freely licensed gold-coin image");
const commonsDetail = (await call("inspect_asset", { source: "commons", asset_id: commonsPhoto.asset_id, response_format: "json" }))
  .structuredContent as { page_url: string; variants: { id: string }[]; license: { commercial_use: boolean | null; evidence: string } };
assert.equal(commonsDetail.license.commercial_use, true);
assert.match(commonsDetail.page_url, /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
const commonsVariant = commonsDetail.variants.find(variant => variant.id.startsWith("scaled/")) ?? commonsDetail.variants[0];
const commonsFile = (await call("download_asset", { source: "commons", asset_id: commonsPhoto.asset_id, variant: commonsVariant.id, max_total_mb: 40, response_format: "json" }))
  .structuredContent as { main_file: string; attribution: string };
assert.match(commonsFile.attribution, /Wikimedia Commons/);
const commonsFacts = (await call("analyze_asset_file", { path: commonsFile.main_file, response_format: "json" })).structuredContent as {
  facts: { width: number; height: number };
};
assert.ok(commonsFacts.facts.width > 0 && commonsFacts.facts.height > 0);
const commonsByUrl = (await call("inspect_asset", { url: commonsDetail.page_url, response_format: "json" })).structuredContent as { asset_id: string };
assert.equal(commonsByUrl.asset_id, commonsPhoto.asset_id);
step(`Wikimedia Commons live: image ${commonsFacts.facts.width} × ${commonsFacts.facts.height}, license read, file page URL resolves`);

// 13c. Google Fonts, live and keyless: catalog search, license read from the family's own file
const fontRun = (await call("research_assets", { brief: "Find a slab serif font for headings, free for commercial use", subject: "slab serif", limit: 5, sources: ["googlefonts"], response_format: "json" }))
  .structuredContent as { requirements: { id: string }[]; candidates: { media_type: string; verdict: string }[] };
assert.ok(fontRun.requirements.some(requirement => requirement.id === "media_type:font"), "a font brief should be read as media type font");
assert.ok(fontRun.candidates.some(candidate => candidate.media_type === "font" && candidate.verdict === "strong"), "Google Fonts should offer slab serif families");
const fontDetail = (await call("inspect_asset", { url: "https://fonts.google.com/specimen/Roboto+Slab", response_format: "json" })).structuredContent as {
  asset_id: string;
  license: { id: string };
  variants: { id: string; group: string }[];
};
assert.equal(fontDetail.asset_id, "Roboto_Slab");
assert.equal(fontDetail.license.id, "Apache-2.0");
const fontVariant = fontDetail.variants.find(variant => variant.group === "variable") ?? fontDetail.variants[0];
const fontFile = (await call("download_asset", { source: "googlefonts", asset_id: "Roboto_Slab", variant: fontVariant.id, response_format: "json" }))
  .structuredContent as { main_file: string; folder: string; files: { path: string; url: string }[] };
assert.match(fontFile.main_file, /\.ttf$/);
assert.ok(fs.statSync(fontFile.main_file).size > 10_000);
assert.match(fs.readFileSync(path.join(fontFile.folder, "LICENSE.txt"), "utf8"), /Apache License/);
assert.ok(fontFile.files.every(file => !file.url.startsWith("data:")), "inline license text should not be stored as a URL");
step(`Google Fonts live: Roboto Slab ${fontVariant.id}, ${fontFile.files.length} files with license`);

// 13d. CMU motion capture, live: one search request, AMC with its skeleton
const mocapRun = (await call("research_assets", { brief: "Find a mocap cartwheel for a humanoid character, commercial use", limit: 3, sources: ["cmumocap"], response_format: "json" }))
  .structuredContent as { requirements: { id: string }[]; candidates: { asset_id: string; verdict: string }[] };
assert.ok(mocapRun.requirements.some(requirement => requirement.id === "media_type:motion"), "a mocap brief should be read as media type motion");
assert.ok(mocapRun.candidates.length > 0, "CMU should list cartwheel trials");
assert.equal(mocapRun.candidates[0].verdict, "strong");
const mocapFile = (await call("download_asset", { source: "cmumocap", asset_id: mocapRun.candidates[0].asset_id, variant: "amc/120fps/amc", response_format: "json" }))
  .structuredContent as { main_file: string; folder: string; attribution: string; files: { path: string }[] };
assert.match(fs.readFileSync(mocapFile.main_file, "utf8").slice(0, 400), /:FULLY-SPECIFIED|:DEGREES/);
assert.ok(mocapFile.files.some(file => file.path.endsWith(".asf")), "the AMC download should bring the subject's ASF skeleton");
assert.match(mocapFile.attribution, /NSF EIA-0196217/);
step(`CMU mocap live: ${mocapRun.candidates[0].asset_id} with skeleton and acknowledgment`);

// 13e. Reference sites and the local library: hand-downloaded packs are found, sites are linked but never fetched
const referenceSource = fs.readFileSync("src/sources/references.ts", "utf8");
assert.doesNotMatch(referenceSource, /http\.js|fetch\(/, "the reference registry must not make requests");
type HandRun = {
  candidates: { source: string; asset_id: string; media_type: string; verdict: string; license: { id: string } | null }[];
  search_by_hand: { site: string; url: string; library_folder: string; license_verified: boolean }[];
  sources_searched: { id: string; active: boolean; note?: string }[];
};
const motionBefore = (await call("research_assets", { brief: "Find a walking animation clip", subject: "walking", media_type: "motion", limit: 3, response_format: "json" }))
  .structuredContent as HandRun;
assert.deepEqual(motionBefore.search_by_hand.map(link => link.site).sort(), ["KayKit Character Animations (itch.io)", "Mixamo"]);
assert.match(motionBefore.search_by_hand.find(link => link.site === "Mixamo")?.url ?? "", /mixamo\.com\/#\/\?page=1&query=walking/);
assert.equal(motionBefore.search_by_hand.find(link => link.site === "Mixamo")?.license_verified, false);
assert.equal(motionBefore.sources_searched.find(source => source.id === "local")?.active, false, "an empty library is reported as not active");

const kaykitDir = path.join(home, "library", "kaykit-character-animations", "Animations", "gltf", "Rig_Medium");
fs.mkdirSync(kaykitDir, { recursive: true });
const kaykitFile = path.join(kaykitDir, "Rig_Medium_MovementBasic_Walking.glb");
fs.writeFileSync(kaykitFile, await makeCoinGlb(true));
const lottieDir = path.join(home, "library", "client-lotties");
fs.mkdirSync(lottieDir, { recursive: true });
fs.writeFileSync(
  path.join(lottieDir, "pack.json"),
  JSON.stringify({ title: "Client Lotties", origin_url: "https://example.com/brand", creators: ["Brand Team"], license: { name: "Client owned", commercial_use: true, attribution_required: false } })
);
fs.writeFileSync(
  path.join(lottieDir, "spinner-loading.json"),
  JSON.stringify({ v: "5.9.0", fr: 30, ip: 0, op: 60, w: 200, h: 200, nm: "spinner", layers: [{ ty: 4, nm: "ring", ip: 0, op: 60, ks: {} }], assets: [] })
);

const motionAfter = (await call("research_assets", { brief: "Find a walking animation clip", subject: "walking", media_type: "motion", limit: 3, response_format: "json" }))
  .structuredContent as HandRun;
const kaykit = motionAfter.candidates.find(candidate => candidate.source === "local");
assert.ok(kaykit, "a file placed in the library should be found by research");
assert.equal(kaykit.asset_id, "kaykit-character-animations/Animations/gltf/Rig_Medium/Rig_Medium_MovementBasic_Walking.glb");
assert.equal(kaykit.media_type, "motion");
assert.equal(kaykit.license?.id, "CC0", "the KayKit folder name should prefill its CC0 license");
const kaykitManifest = (await call("download_asset", { source: "local", asset_id: kaykit.asset_id, variant: "file/original/glb", response_format: "json" }))
  .structuredContent as { main_file: string; attribution: string };
assert.equal(fs.realpathSync(kaykitManifest.main_file), fs.realpathSync(kaykitFile), "library files are recorded in place, not copied");
const kaykitFacts = (await call("analyze_asset_file", { path: kaykitFile, response_format: "json" })).structuredContent as {
  facts: { animations: number };
  linked_asset: { source?: string; asset_id?: string };
};
assert.equal(kaykitFacts.facts.animations, 1);
assert.equal(kaykitFacts.linked_asset.source, "local");
const outside = (await client.callTool({ name: "inspect_asset", arguments: { source: "local", asset_id: "../cache.db" } })) as Result;
assert.equal(outside.isError, true, "the local source must refuse paths outside the library");

const lottieRun = (await call("research_assets", { brief: "Find a Lottie loading spinner, commercial use", subject: "spinner loading", media_type: "lottie", sources: ["local"], response_format: "json" }))
  .structuredContent as HandRun;
assert.equal(lottieRun.candidates[0]?.asset_id, "client-lotties/spinner-loading.json");
assert.equal(lottieRun.candidates[0]?.license?.id, "Client-owned");
assert.equal(lottieRun.candidates[0]?.verdict, "strong");
const soundLinks = (await call("research_assets", { brief: "Find a whoosh sound effect", limit: 2, inspect_top: 0, response_format: "json" })).structuredContent as HandRun;
assert.match(soundLinks.search_by_hand.find(link => link.site === "Mixkit")?.url ?? "", /mixkit\.co\/free-sound-effects\/whoosh\//);
const lottieLinks = await call("research_assets", { brief: "Find a Lottie loading spinner", subject: "spinner loading", media_type: "lottie", sources: ["local"] });
assert.doesNotMatch(lottieLinks.content[0].text ?? "", /Search by hand/, "naming sources keeps the result to those sources");
const handMarkdown = await call("research_assets", { brief: "Find a walking animation clip", subject: "walking", media_type: "motion", limit: 2 });
assert.match(handMarkdown.content[0].text ?? "", /## Search by hand[\s\S]*Mixamo[\s\S]*Library folder: kaykit-character-animations\//);
step("reference sites linked, local library: KayKit pack found with CC0, used in place, pack.json license read");

// 14. Generation prompt
const prompt = (await call("build_generation_prompt", {
  brief: coinBrief,
  missing: coin.suggested_generation!.missing,
  target: "blender",
  specs: { width: 1080, height: 1920, fps: 30, duration_s: 2, background: "transparent" },
  response_format: "json"
})).structuredContent as { prompt: string; output_specs: { frames: number } };
assert.match(prompt.prompt, /Blender Python script/);
assert.equal(prompt.output_specs.frames, 60);
step("build_generation_prompt blender");

// 15. Invalid input comes back as a readable tool error
const invalid = (await client.callTool({ name: "inspect_asset", arguments: { url: "https://example.com/asset/1" } })) as Result;
assert.equal(invalid.isError, true);
assert.match(invalid.content[0].text ?? "", /No source adapter/);
const badSchema = (await client.callTool({ name: "build_generation_prompt", arguments: { brief: "x", missing: [], target: "blender" } })) as Result;
assert.equal(badSchema.isError, true);
step("invalid inputs rejected with readable errors");

await client.close();

// 16. Without a key, Pexels is skipped and named as a gap, and its URLs explain how to turn it on
const keyless = await connect({ ASSET_SEEKER_HOME: home, ASSET_SEEKER_ENV_FILE: "none", SKETCHFAB_API_BASE: `${sketchfabMock.base}/v3` });
const noKey = (await keyless.callTool({ name: "research_assets", arguments: { brief: videoBrief, sources: ["pexels", "coverr"], response_format: "json" } })) as Result;
assert.ok(!noKey.isError);
const noKeyData = noKey.structuredContent as { sources_searched: { id: string; active: boolean }[]; gaps: string[] };
assert.equal(noKeyData.sources_searched.find(source => source.id === "pexels")?.active, false);
assert.ok(noKeyData.gaps.some(gap => gap.includes("PEXELS_API_KEY")));
const noKeyInspect = (await keyless.callTool({ name: "inspect_asset", arguments: { url: "https://www.pexels.com/video/gold-coins-falling-1001/" } })) as Result;
assert.equal(noKeyInspect.isError, true);
assert.match(noKeyInspect.content[0].text ?? "", /PEXELS_API_KEY/);
// Sketchfab still searches without a token, and a download says which key to set
const noToken = (await keyless.callTool({
  name: "download_asset",
  arguments: { source: "sketchfab", asset_id: COIN_UID, variant: "usdz/original/usdz" }
})) as Result;
assert.equal(noToken.isError, true);
assert.match(noToken.content[0].text ?? "", /SKETCHFAB_API_KEY/);
await keyless.close();
step("without keys: Pexels skipped and named as a gap, Sketchfab download names its key");

await mock.close();
await coverrMock.close();
await sketchfabMock.close();
fs.rmSync(home, { recursive: true, force: true });
console.error("Smoke test passed");
