<div align="center">

# 🔎 AssetSeeker

**An MCP server that finds creative assets for a brief, and proves they fit.**

3D models · textures · HDRIs · stock video · images · sound · fonts · motion capture · Lottie

![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.13-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-stdio%20server-6E56CF)
![Tools](https://img.shields.io/badge/tools-5-0A7EA4)
![Sources](https://img.shields.io/badge/sources-11-E8590C)
![License](https://img.shields.io/badge/license-MIT-2EA043)

</div>

Asset search usually ends with a list of links and a hope that one of them works. AssetSeeker goes further. Give it a brief like *"a stack of gold coins I can animate one by one in Blender, free for commercial use"* and it will:

- **Read the requirements** out of the brief: subject, media type, price, license, format, structure, orientation, resolution.
- **Search 11 sources** with the literal subject first, then related terms, and remove duplicates.
- **Check every requirement** against real evidence: the license page, the file list, the listing's stats.
- **Say what it could not check.** Rig, object count, animation clips and alpha are only visible inside the file, so they stay "unknown" until the file is analyzed.
- **Download with a paper trail**: checksums, creators, license, and a ready credit line in `manifest.json`.
- **Write a generation prompt** for whatever no source could supply.

It runs locally over stdio, built on the MCP TypeScript SDK v2 and Zod 4. API keys stay on your machine.

## What an answer looks like

Real output for the brief *"Find a free armchair 3D model as a .blend file, cleared for commercial use"*, limited to one source and one result:

```text
# Research: armchair

## Requirements
- Shows armchair [subject:armchair]
- Media type is 3d model [media_type:3d_model]
- Free to download [price:free]
- License permits commercial use [license:commercial_use]
- Native Blender .blend file [format:blend]

## Searched
- Poly Haven: "armchair" → 4 hits

Found 2 strong, 0 partial, 0 unverified, 0 alternative, 2 near misses.

## Strong matches

### 1. Chinese Armchair (polyhaven/chinese_armchair)
https://polyhaven.com/a/chinese_armchair · 3d model · relevance 100%
- ✓ Shows armchair: name/tags contain armchair. Check the preview to judge the look.
- ✓ Media type is 3d model: Poly Haven lists it as 3d_model.
- ✓ Free to download: Poly Haven offers it as a free download.
- ✓ License permits commercial use: CC0 1.0 Universal (public domain dedication).
  Poly Haven publishes every asset under CC0. Source: https://polyhaven.com/license
- ✓ Native Blender .blend file: blend is offered.
- Formats offered: blend, exr, fbx, gltf, jpg, png, usd
- Creators: Kirill Sannikov
- Next step: download_asset polyhaven/chinese_armchair

## Near misses (matched only part of the subject)
- Green Chair 01: https://polyhaven.com/a/GreenChair_01
- Modern Arm Chair 01: https://polyhaven.com/a/modern_arm_chair_01
```

Every line carries its evidence, and a candidate is "strong" only when every requirement is met.

## The research loop

```mermaid
flowchart LR
    B([Brief]) --> R[research_assets]
    R -->|shortlist| I[inspect_asset]
    R -->|promising, facts unknown| D[download_asset]
    I --> D
    D --> A[analyze_asset_file]
    A -->|file facts feed the next run| R
    R -->|nothing fits| G[build_generation_prompt]
```

1. `research_assets` with the brief.
2. `download_asset` for promising candidates whose facts are still unknown.
3. `analyze_asset_file` on the main file.
4. `research_assets` again to re-rank with the new facts, or `build_generation_prompt` with the missing requirements.

A worked example: Poly Haven has no coin models, but Sketchfab does. The coin-stack brief returns CC BY coin stacks as partial matches, because they are GLB and not `.blend`. Analyzing the downloaded GLB then settles whether the coins are separate objects.

## Tools

| Tool | What it does |
|---|---|
| `research_assets` | Reads requirements from the brief, searches every source, removes duplicates, inspects the top candidates' real file lists, and marks each requirement met, partial, unmet or unknown with evidence. Groups candidates as strong, partial, unverified or alternative. |
| `inspect_asset` | Reads one asset by page URL or by source and ID: creators, preview, price, license with its link, stats, and every downloadable variant with sizes and required files. |
| `download_asset` | Downloads one variant with all required files, checks MD5 sums, and writes `manifest.json` with source URL, creators, license, attribution text and per-file checksums. |
| `analyze_asset_file` | Reports what a local file contains. glTF/GLB uses glTF Transform. `.blend` runs headless Blender with the file's own scripts disabled. Video uses ffprobe, including alpha detection. Lottie JSON is read directly. |
| `build_generation_prompt` | Writes a prompt for Blender (a bpy script), an image generator or a video generator, with output specs and checks to run on the result. |

## Sources

| Source | Media | Key | Notes |
|---|---|---|---|
| Poly Haven | 3D models, textures, HDRIs | none | Official public API. Everything is CC0. |
| Sketchfab | Downloadable 3D models | search: none, download: `SKETCHFAB_API_KEY` | Data API v3. Per-model Creative Commons licenses. |
| Wikimedia Commons | Images, video, audio | none | MediaWiki API. Per-file free licenses, entered by uploaders. |
| NASA Image and Video Library | Images, video, audio | none | Commercial use needs a review: no implied endorsement, logos or unreleased people. |
| Openverse | CC images and audio from many sites | none | Licenses as reported by each source site. |
| Google Fonts | Font families (TTF) | none | OFL, Apache 2.0 or Ubuntu Font Licence. Undocumented site endpoints. |
| CMU Motion Capture Database | Human motion (ASF/AMC, C3D) | none | The site's own search form. Free to use, no reselling of the data. |
| Coverr | Stock video, free clips only | `COVERR_API_KEY` | Demo API apps must show a "Videos by Coverr" link. |
| Pexels | Stock video | `PEXELS_API_KEY` | Free commercial use, some uses forbidden. |
| Freesound | Sound effects (MP3/OGG previews) | `FREESOUND_API_KEY` | Per-sound CC licenses. API terms: free for non-commercial use. |
| Local library | Anything you downloaded by hand | none | Files in `~/AssetSeeker/library/<pack>/`. |

Seven sources work with no key at all. A source without its key is skipped, and research names it in the gaps.

Four more sites are linked but never fetched, because they have no usable API, need a login, or bar automated access: **Mixkit, LottieFiles, Mixamo and KayKit Character Animations**. See [Search by hand](#search-by-hand).

## Quick start

Requires Node.js 22.13 or later, which includes SQLite with FTS5. Blender and ffprobe are needed only for `.blend` and video analysis.

```bash
git clone https://github.com/albertshkhyan/asset-seeker.git
cd asset-seeker
npm install
npm run build
npm run smoke            # end-to-end check: live keyless sources, mocked Pexels, Coverr and Sketchfab
npm run smoke -- --blend # also analyzes a real .blend with headless Blender
npm run inspector        # interactive MCP Inspector
```

### Connect an MCP client

**Claude Code:** this folder's `.mcp.json` already registers the server. Open the folder in Claude Code and approve it once.

**Any other client:** point it at the built entry file.

```json
{
  "mcpServers": {
    "assetseeker": {
      "command": "node",
      "args": ["/absolute/path/to/asset-seeker/dist/index.js"]
    }
  }
}
```

### Add keys (optional)

```bash
cp .env.example .env.local
chmod 600 .env.local
```

Fill in only the keys you have. The server loads `.env.local` from its own folder at start, without overriding variables already set, and never logs a key. `.gitignore` excludes `.env` and `.env.*`. Keys stay in this local server: do not copy them into an app bundle or any `EXPO_PUBLIC_` variable.

## Source notes

<details>
<summary><b>Sketchfab</b></summary>

- Search and inspect are public and send no token. Only `download_asset` sends `Authorization: Token $SKETCHFAB_API_KEY`, once per download. The token is on your Sketchfab settings page under "Password & API".
- Download links from Sketchfab last 5 minutes. They are requested at download time, used once, and never cached. Manifests keep the file address without its signature.
- Only downloadable models are searched. Store ("Standard") and editorial models and age-restricted models are left out.
- Licenses are per model. Sketchfab's license filter takes one value, so AssetSeeker reads each result's license instead. CC BY models need a credit: the manifest carries title, author, license and link.
- Models tagged NoAI carry that restriction in their license notes.
- Variants: `glb` (one file, read directly by `analyze_asset_file`), `usdz`, and `gltf` and `source` as ZIP archives to unpack yourself.
- "Rigged" and "animated" requirements are sent as Sketchfab search filters. The listing's animation count settles "animated" without a download.
- Sketchfab's Developer Terms page (https://sketchfab.com/developers/terms) could not be read when this adapter was written: it answered automated requests with an empty page. Read it yourself before relying on scripted downloads.
- The account password is never needed. Do not keep it in `.env.local`.

</details>

<details>
<summary><b>Wikimedia Commons</b></summary>

- Searches files by type (`filetype:bitmap|drawing`, `video`, `audio`) and reads license, author and restrictions from each file's metadata.
- Commons only hosts freely licensed files, but uploaders enter the license. The evidence line links the file page to confirm it.
- Trademark, personality-rights and similar flags are listed as restrictions: they limit use whatever the copyright license says.
- Variants: the original file, and for images a 1280 px copy, since originals can be very large scans.
- Wikimedia asks automated clients to identify themselves. Set `ASSET_SEEKER_CONTACT` to a contact address or URL to add it to the User-Agent. It is not sent unless you set it.

</details>

<details>
<summary><b>Google Fonts</b></summary>

- The font list (about 1,960 families) is cached for 24 hours and searched locally by name, category, stroke, script and designer.
- `inspect_asset` reads the family's file list and its license file: `OFL.txt`, `LICENSE.txt` (Apache 2.0) or `UFL.txt`. Downloads include that file, because these licenses require it to travel with the fonts.
- Variants: `static`, `variable` and `family` (everything), where a family has both kinds.
- Both endpoints are the ones fonts.google.com uses itself. They are undocumented and may change. There is no font analyzer yet.

</details>

<details>
<summary><b>CMU Motion Capture Database</b></summary>

- Research uses the site's own search, one request per phrase, cached for 30 days. The database asks not to be crawled.
- Motion is a media type of its own. It is searched only when the brief asks for it: "mocap", "walk cycle", "character animation".
- Variants: `amc` with the subject's `asf` skeleton, `c3d` marker data, and the preview video. Blender needs an importer add-on or a conversion to BVH or FBX, then retargeting to your character.
- Terms, from the site: the data is free to use and may be included in commercial products, but may not be resold directly, even converted. Manifests carry the acknowledgment the lab asks for in published work.
- The site sends an incomplete certificate chain. AssetSeeker fetches the missing certificates from the addresses the chain names and accepts them only when they verify against a trusted root. Certificate checking stays on.

</details>

<details>
<summary><b>Coverr</b></summary>

- Sends the key as `x-api-key`. Only free clips are searched (`is_premium:false`); portrait and landscape briefs add `is_vertical`.
- Demo keys allow 50 requests an hour and Coverr sends no quota headers, so AssetSeeker counts requests in `cache.db` and refuses to go over. Set `COVERR_REQUESTS_PER_HOUR` for a Production key.
- Responses are cached until midnight UTC, when Coverr's file URLs can change. A repeat search costs nothing.
- Video results show title, ID, duration, aspect ratio, frame size and the mp4 URL, for picking a clip.
- `download_asset` reports each download to Coverr (`PATCH /videos/:id/stats/downloads`), which Coverr's license makes a condition of API access. It costs one request.
- Coverr's license asks apps that use a Demo key to show a visible "Videos by Coverr" link to coverr.co. Check whether that applies to your app.
- Use `sources: ["coverr"]` on `research_assets` to spend Coverr requests only when you mean to.

</details>

<details>
<summary><b>Pexels</b></summary>

Pexels stays off until `PEXELS_API_KEY` is set. While it is off, research skips it and names it in the gaps. Any Pexels account can request a key at https://www.pexels.com/api/.

- Orientation and resolution requirements are sent as Pexels' `orientation` and `size` filters.
- Pexels videos have no title or tags, so the title comes from the page URL, e.g. "Gold coins falling".
- Search results and video details are cached for 24 hours, because the default quota is 200 requests an hour and 20,000 a month. Research shows the remaining monthly quota.
- Pexels publishes no file sizes or checksums. Downloads record the MD5 of what arrived, and `max_total_mb` is enforced while streaming.
- Pexels' API guidelines require a visible link to Pexels wherever its results appear, and ask apps to credit creators. Research and inspect output include "Videos provided by Pexels", and manifests carry a "Video by … on Pexels" credit line.
- HLS stream renditions are skipped; only downloadable files are offered.

</details>

<details>
<summary><b>NASA Image and Video Library</b></summary>

- Needs no key. `NASA_GOV_API_KEY` is for api.nasa.gov services, which AssetSeeker does not use.
- Inspecting an asset reads its metadata, so frame size, frame rate and duration are checked against the brief.
- Commercial use stays "unknown" with a review step: NASA media is generally not copyrighted, but endorsement, logos, identifiable people and third-party material need checking. A rights holder named in the metadata marks it not cleared.

</details>

<details>
<summary><b>Freesound</b></summary>

- Sends the key as `Authorization: Token …`, so it never appears in a URL. Reads `FREESOUND_API_KEY` or `FREESOUNDS_CLIENT_SECRET_API_KEY`.
- Downloads are the MP3/OGG previews. Original files need an OAuth2 login, which AssetSeeker does not do.
- Freesound's API terms allow free API use for non-commercial purposes only. Commercial use of the API needs an agreement with Freesound. Each sound's own license (CC0, CC BY, CC BY-NC) still governs the sound.

</details>

<details>
<summary><b>Openverse</b></summary>

- Runs anonymously. An Openverse key alone is not enough: Openverse issues tokens from a client ID and secret pair, and rejected the key as a bearer token.
- Openverse indexes licenses that other sites report. The page link points at the original site, where the license should be confirmed.
- Sounds found both at Freesound and through Openverse are shown once, from Freesound.

</details>

## Search by hand

Some sites have no usable API, need a login, or bar automated access in their terms. AssetSeeker never fetches them. When a brief matches their media type, research adds a "Search by hand" section with a ready search link, a license note and a library folder name.

| Site | Media | Why by hand | License note |
|---|---|---|---|
| Mixkit | Video, sound | No API. Terms bar scripts and bots for downloading. | Separate licenses per item type. Read the one on the item's page. |
| LottieFiles | Lottie | Terms bar robots and data mining. | The Lottie Simple License allows commercial use. The Terms say Free plans are for non-commercial use. Unresolved. |
| Mixamo | Character animation | Adobe login, no API. | Not verified: Adobe's FAQ page refused automated reading. |
| KayKit Character Animations | Character animation | Download is behind itch.io's purchase page. | CC0, per the pack's page. |

## Local library

Put files you download by hand in `~/AssetSeeker/library/<pack>/`. Research then finds them under the `local` source, before anything that still has to be downloaded.

```
~/AssetSeeker/library/
  kaykit-character-animations/     folder name known to AssetSeeker: CC0 is filled in
    Animations/gltf/Rig_Medium/Rig_Medium_General.glb
  mixkit/                          known folder: Mixkit license, marked not verified
  client-lotties/                  any other name: add a pack.json
    pack.json
    spinner-loading.json
```

Known folder names: `mixkit`, `lottiefiles`, `mixamo`, `kaykit-character-animations`. Any other pack needs a `pack.json`, or its license shows as not recorded:

```json
{
  "title": "Client Lotties",
  "origin_url": "https://example.com/brand",
  "creators": ["Brand Team"],
  "media_type": "motion",
  "tags": ["brand", "loader"],
  "license": { "name": "Client owned", "url": "https://example.com/terms", "commercial_use": true, "attribution_required": false }
}
```

- `media_type: "motion"` marks a pack whose 3D files are animation clips. All fields are optional.
- The index is rebuilt when files change. Images next to a model, or in a `textures` folder, are treated as that model's textures.
- `download_asset` copies nothing for library files: it records the file in place in a manifest. `analyze_asset_file` links its result to the library file, so research uses the facts.
- A license from `pack.json` is your own record. AssetSeeker does not check it.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ASSET_SEEKER_HOME` | `~/AssetSeeker` | Holds `cache.db`, `downloads/` and `library/` |
| `BLENDER_PATH` | `blender` | Blender binary for `.blend` analysis |
| `FFPROBE_PATH` | `ffprobe` | ffprobe binary for video analysis |
| `PEXELS_API_KEY` | unset | Turns on the Pexels video source |
| `COVERR_API_KEY` | unset | Turns on the Coverr video source |
| `COVERR_REQUESTS_PER_HOUR` | `50` | Coverr hourly budget, counted locally (Demo keys: 50) |
| `FREESOUND_API_KEY` or `FREESOUNDS_CLIENT_SECRET_API_KEY` | unset | Turns on the Freesound sound source |
| `SKETCHFAB_API_KEY` | unset | Sketchfab API token, sent only when downloading a model |
| `ASSET_SEEKER_CONTACT` | unset | Contact address or URL added to the User-Agent, as Wikimedia asks of automated clients |
| `ASSET_SEEKER_ENV_FILE` | `.env.local`, then `.env` | Env file the server loads at start; `none` turns loading off |
| `PEXELS_API_BASE` | `https://api.pexels.com/v1` | Pexels API root; the smoke test points it at a local mock |

`cache.db` holds each source's catalog with a full-text index, refreshed every 24 hours. It also keeps every research run and every file analysis.

## How it is built

Each source is an adapter in `src/sources/` that implements `SourceAdapter`. An adapter may use an official API or a permitted HTML parser; the tools do not change either way. To add a source, write the adapter and add it to `SOURCES` in `src/sources/index.ts`.

```
src/
  index.ts          server factory and stdio transport
  config.ts         paths, limits, user agent
  http.ts           fetch with timeout, cancellation, recoverable error messages, incomplete certificate chains
  db.ts             SQLite cache, FTS5 search, research history, analyses
  download.ts       variant download, MD5 checks, manifest
  prompt.ts         generation prompt templates
  env.ts            loads .env.local before anything reads a key
  sources/          one adapter per asset source, licenses.ts for Creative Commons, references.ts for sites linked but not fetched
  research/         brief parsing, related terms, requirement checks, ranking
  analyze/          glTF, Blender, ffprobe and Lottie analyzers
  tools/            one file per MCP tool
blender/inspect_blend.py   script Blender runs to describe a .blend
scripts/smoke.ts           end-to-end self-check
scripts/pexels-mock.ts     local stand-in for the Pexels API used by the smoke test
scripts/coverr-mock.ts     local stand-in for the Coverr API used by the smoke test
scripts/sketchfab-mock.ts  local stand-in for the Sketchfab API used by the smoke test
```

## Known limits

- Requirements come from keyword rules. For anything unusual, pass `subject` and `requirements` explicitly.
- The Pexels adapter is tested against a local mock built from the published API docs, not against the live API. Run one real search after setting a key.
- Coverr is tested against a mock in the smoke test and was checked live once. Its search matches every word, so research also tries each subject word alone.
- A brief like "coins or money" treats both words as required. Pass `subject` to search for one of them.
- Lottie has no searchable online source. Lottie briefs link to LottieFiles and search Lottie files in the local library.
- Sketchfab is tested against a mock in the smoke test and was checked live once, including one token download.
- Fonts and motion capture files (AMC, C3D, BVH, FBX) have no analyzer. ZIP variants from Sketchfab must be unpacked by hand.
- CMU's search matches one keyword against trial descriptions, so research tries each subject word alone.
- Draco or Meshopt compressed glTF files need Blender for analysis.
- dotLottie archives must be unzipped first.

## License

The code is released under the [MIT License](LICENSE).

That license covers AssetSeeker itself. Every asset it finds keeps its own license, which research and `manifest.json` record per asset.
