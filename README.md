# AssetSeeker MCP server

AssetSeeker takes a creative brief and returns a shortlist that says what fits, what is missing, and where the evidence comes from. It can then download an asset with its license evidence, check what the file really contains, and write a generation prompt for anything research could not find.

It runs locally over stdio, built on the MCP TypeScript SDK v2 and Zod 4.

## Tools

| Tool | What it does |
|---|---|
| `research_assets` | Reads requirements from the brief, searches every source with the literal subject terms and then related terms, removes duplicates, inspects the top candidates' real file lists, and marks each requirement met, partial, unmet or unknown with evidence. Groups candidates as strong, partial, unverified or alternative. When nothing is strong, it lists the missing requirements for `build_generation_prompt`. |
| `inspect_asset` | Reads one asset by page URL or by source and ID: creators, preview, price, license with its link, stats, and every downloadable variant with sizes and required files. |
| `download_asset` | Downloads one variant with all required files, checks MD5 sums, and writes `manifest.json` with source URL, creators, license, attribution text and per-file checksums. |
| `analyze_asset_file` | Reports what a local file contains. glTF/GLB uses glTF Transform. `.blend` runs headless Blender with the file's own scripts disabled. Video uses ffprobe, including alpha detection. Lottie JSON is read directly. Results for downloaded files feed back into later research. |
| `build_generation_prompt` | Writes a prompt for Blender (a bpy script), an image generator or a video generator, with output specs and checks to run on the result. |

## The research loop

Some facts are only visible inside the file: object count, rig, animation clips and alpha. Research marks those "unknown" and says which variant to download. After `download_asset` and `analyze_asset_file`, the next research run uses the analysis and settles them.

1. `research_assets` with the brief.
2. `download_asset` for promising unverified candidates.
3. `analyze_asset_file` on the main file.
4. `research_assets` again to re-rank, or `build_generation_prompt` with the missing requirements.

## Sources

| Source | Media | Access |
|---|---|---|
| Poly Haven | 3D models, textures, HDRIs | Official public API, no key. All assets are CC0. |
| Pexels | Stock video | Official API, needs `PEXELS_API_KEY`. Pexels License: free commercial use, attribution not required, some uses forbidden. |
| Coverr | Stock video, free clips only | Official API, needs `COVERR_API_KEY`. Coverr License: free commercial use; Demo API apps must show a "Videos by Coverr" link. |
| NASA Image and Video Library | Images, video, audio | Keyless public API. NASA media guidelines: commercial use only without implied endorsement, logos or unreleased people. |
| Freesound | Sound effects (MP3/OGG previews) | Official API, needs a Freesound key. Per-sound Creative Commons licenses. API terms: free for non-commercial use. |
| Openverse | CC images and audio from many sites | Keyless public API (anonymous: 100 a minute, 1,000 a day). Licenses as reported by each source site. |
| Sketchfab | Downloadable 3D models | Official Data API v3. Search needs no key; downloads need `SKETCHFAB_API_KEY`. Per-model Creative Commons licenses. |
| Wikimedia Commons | Images, video, audio | Keyless MediaWiki API. Per-file free licenses, entered by uploaders. |
| Google Fonts | Font families (TTF) | Keyless site endpoints, undocumented. OFL, Apache 2.0 or Ubuntu Font Licence. |
| CMU Motion Capture Database | Human motion capture (ASF/AMC, C3D) | The site's own search form, no key. Free to use, also in commercial products; no reselling of the data. |
| Local library | Anything you downloaded by hand | Files in `~/AssetSeeker/library/<pack>/`. License from `pack.json` or the folder name. |

Sites that are linked but never fetched: Mixkit, LottieFiles, Mixamo and KayKit Character Animations. See "Search by hand" below.

### Pexels

Pexels stays off until `PEXELS_API_KEY` is set. While it is off, research skips it and names it in the gaps. Any Pexels account can request a key at https://www.pexels.com/api/.

- Orientation and resolution requirements are sent as Pexels' `orientation` and `size` filters.
- Pexels videos have no title or tags, so the title comes from the page URL, e.g. "Gold coins falling".
- Search results and video details are cached for 24 hours, because the default quota is 200 requests an hour and 20,000 a month. Research shows the remaining monthly quota.
- Pexels publishes no file sizes or checksums. Downloads record the MD5 of what arrived, and `max_total_mb` is enforced while streaming.
- Pexels' API guidelines require a visible link to Pexels wherever its results appear, and ask apps to credit creators. Research and inspect output include "Videos provided by Pexels", and manifests carry a "Video by … on Pexels" credit line.
- HLS stream renditions are skipped; only downloadable files are offered.

### Coverr

- Sends the key as `x-api-key`. Only free clips are searched (`is_premium:false`); portrait and landscape briefs add `is_vertical`.
- Demo keys allow 50 requests an hour and Coverr sends no quota headers, so AssetSeeker counts requests in `cache.db` and refuses to go over. Set `COVERR_REQUESTS_PER_HOUR` for a Production key.
- Responses are cached until midnight UTC, when Coverr's file URLs can change. A repeat search costs nothing.
- Video results show title, ID, duration, aspect ratio, frame size and the mp4 URL, for picking a clip.
- `download_asset` reports each download to Coverr (`PATCH /videos/:id/stats/downloads`), which Coverr's license makes a condition of API access. It costs one request.
- Coverr's license asks apps that use a Demo key to show a visible "Videos by Coverr" link to coverr.co. Check whether that applies to your app.
- Use `sources: ["coverr"]` on `research_assets` to spend Coverr requests only when you mean to.

### NASA Image and Video Library

- Needs no key. `NASA_GOV_API_KEY` is for api.nasa.gov services, which AssetSeeker does not use.
- Inspecting an asset reads its metadata, so frame size, frame rate and duration are checked against the brief.
- Commercial use stays "unknown" with a review step: NASA media is generally not copyrighted, but endorsement, logos, identifiable people and third-party material need checking. A rights holder named in the metadata marks it not cleared.

### Freesound

- Sends the key as `Authorization: Token …`, so it never appears in a URL. Reads `FREESOUND_API_KEY` or `FREESOUNDS_CLIENT_SECRET_API_KEY`.
- Downloads are the MP3/OGG previews. Original files need an OAuth2 login, which AssetSeeker does not do.
- Freesound's API terms allow free API use for non-commercial purposes only. Commercial use of the API needs an agreement with Freesound. Each sound's own license (CC0, CC BY, CC BY-NC) still governs the sound.

### Openverse

- Runs anonymously. An Openverse key alone is not enough: Openverse issues tokens from a client ID and secret pair, and rejected the key as a bearer token.
- Openverse indexes licenses that other sites report. The page link points at the original site, where the license should be confirmed.
- Sounds found both at Freesound and through Openverse are shown once, from Freesound.

### Sketchfab

- Search and inspect are public and send no token. Only `download_asset` sends `Authorization: Token $SKETCHFAB_API_KEY`, once per download. The token is on your Sketchfab settings page under "Password & API".
- Download links from Sketchfab last 5 minutes. They are requested at download time, used once, and never cached. Manifests keep the file address without its signature.
- Only downloadable models are searched. Store ("Standard") and editorial models and age-restricted models are left out.
- Licenses are per model. Sketchfab's license filter takes one value, so AssetSeeker reads each result's license instead. CC BY models need a credit: the manifest carries title, author, license and link.
- Models tagged NoAI carry that restriction in their license notes.
- Variants: `glb` (one file, read directly by `analyze_asset_file`), `usdz`, and `gltf` and `source` as ZIP archives to unpack yourself.
- "Rigged" and "animated" requirements are sent as Sketchfab search filters. The listing's animation count settles "animated" without a download.
- Sketchfab's Developer Terms page (https://sketchfab.com/developers/terms) could not be read when this adapter was written: it answered automated requests with an empty page. Read it yourself before relying on scripted downloads.
- The account password is never needed. Do not keep it in `.env.local`.

### Wikimedia Commons

- Searches files by type (`filetype:bitmap|drawing`, `video`, `audio`) and reads license, author and restrictions from each file's metadata.
- Commons only hosts freely licensed files, but uploaders enter the license. The evidence line links the file page to confirm it.
- Trademark, personality-rights and similar flags are listed as restrictions: they limit use whatever the copyright license says.
- Variants: the original file, and for images a 1280 px copy, since originals can be very large scans.
- Wikimedia asks automated clients to identify themselves. Set `ASSET_SEEKER_CONTACT` to a contact address or URL to add it to the User-Agent. It is not sent unless you set it.

### Google Fonts

- The font list (about 1,960 families) is cached for 24 hours and searched locally by name, category, stroke, script and designer.
- `inspect_asset` reads the family's file list and its license file: `OFL.txt`, `LICENSE.txt` (Apache 2.0) or `UFL.txt`. Downloads include that file, because these licenses require it to travel with the fonts.
- Variants: `static`, `variable` and `family` (everything), where a family has both kinds.
- Both endpoints are the ones fonts.google.com uses itself. They are undocumented and may change. There is no font analyzer yet.

### CMU Motion Capture Database

- Research uses the site's own search, one request per phrase, cached for 30 days. The database asks not to be crawled.
- Motion is a media type of its own. It is searched only when the brief asks for it: "mocap", "walk cycle", "character animation".
- Variants: `amc` with the subject's `asf` skeleton, `c3d` marker data, and the preview video. Blender needs an importer add-on or a conversion to BVH or FBX, then retargeting to your character.
- Terms, from the site: the data is free to use and may be included in commercial products, but may not be resold directly, even converted. Manifests carry the acknowledgment the lab asks for in published work.
- The site sends an incomplete certificate chain. AssetSeeker fetches the missing certificates from the addresses the chain names and accepts them only when they verify against a trusted root. Certificate checking stays on.

### Search by hand

Some sites have no usable API, need a login, or bar automated access in their terms. AssetSeeker never fetches them. When a brief matches their media type, research adds a "Search by hand" section with a ready search link, a license note and a library folder name.

| Site | Media | Why by hand | License note |
|---|---|---|---|
| Mixkit | Video, sound | No API. Terms bar scripts and bots for downloading. | Separate licenses per item type. Read the one on the item's page. |
| LottieFiles | Lottie | Terms bar robots and data mining. | The Lottie Simple License allows commercial use. The Terms say Free plans are for non-commercial use. Unresolved. |
| Mixamo | Character animation | Adobe login, no API. | Not verified: Adobe's FAQ page refused automated reading. |
| KayKit Character Animations | Character animation | Download is behind itch.io's purchase page. | CC0, per the pack's page. |

### Local library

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

Each source is an adapter in `src/sources/` that implements `SourceAdapter`. An adapter may use an official API or a permitted HTML parser; tools do not change either way. Add the new adapter to `SOURCES` in `src/sources/index.ts`.

Poly Haven has no coin models. Sketchfab does: the coin-stack brief returns CC BY coin stacks as partial matches (GLB, not `.blend`), and analysis of the downloaded GLB settles whether the coins are separate objects. With Pexels on, a stock video of a coin stack can appear as an alternative: usable as a rendered overlay, but not editable.

## Setup

Requires Node.js 22.13 or later, which includes SQLite with FTS5. Blender and ffprobe are needed only for `.blend` and video analysis.

```bash
npm install
npm run build
npm run smoke            # end-to-end check: live keyless sources and Freesound; mocked Pexels, Coverr and Sketchfab
npm run smoke -- --blend # also analyzes a real .blend with headless Blender
npm run inspector        # interactive MCP Inspector
```

This folder's `.mcp.json` registers the server with Claude Code and passes `PEXELS_API_KEY` through from your shell when it is set. Claude Code asks you to approve the server the first time.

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

### Keys

Put keys in `.env.local` in this folder. The server loads it at start, without overriding variables already set, and never logs a key. `.gitignore` excludes `.env` and `.env.*`, and the file is readable by your user only. Keys stay in this local server: do not copy them into an app bundle or any `EXPO_PUBLIC_` variable.

`cache.db` holds each source's catalog with a full-text index, refreshed every 24 hours. It also keeps every research run and every file analysis.

## Layout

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
