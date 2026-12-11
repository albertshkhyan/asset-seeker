import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { DOWNLOAD_TIMEOUT_MS, DOWNLOADS_DIR, SERVER_VERSION } from "./config.js";
import { httpGet } from "./http.js";
import { getSource } from "./sources/index.js";
import type { SourceAdapter } from "./sources/types.js";
import type { AssetDetail, Creator, FileEntry, LicenseInfo } from "./types.js";

export interface ManifestFile {
  path: string;
  url: string;
  size: number;
  md5: string;
  verified: boolean | null;
}

export interface Manifest {
  manifest_version: 1;
  tool: string;
  source: string;
  source_name: string;
  asset_id: string;
  title: string;
  page_url: string;
  variant: string;
  creators: Creator[];
  license: LicenseInfo | null;
  attribution: string;
  downloaded_at: string;
  folder: string;
  main_file: string;
  files: ManifestFile[];
}

function attributionFor(detail: AssetDetail, source: SourceAdapter): string {
  if (source.creditLine) return source.creditLine(detail);
  const creators = detail.creators.map(creator => creator.name).join(", ") || "unknown creator";
  const license = detail.license ? `${detail.license.id} (${detail.license.url})` : "license not verified";
  return `"${detail.title}" by ${creators}, from ${detail.source_name} (${detail.page_url}). License: ${license}.`;
}

/** Resolves a path from the source inside the variant folder and refuses anything that escapes it. */
function safeJoin(root: string, relative: string): string {
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`The source listed a file path outside the download folder ("${relative}"). Download stopped.`);
  }
  return target;
}

function tooLarge(maxBytes: number): Error {
  return new Error(
    `The file is larger than max_total_mb (${Math.round(maxBytes / (1024 * 1024))} MB). Pick a smaller variant or raise the limit.`
  );
}

/** Streams one file to disk, hashing as it goes. Stops once it passes maxBytes, for sources that publish no sizes. */
async function downloadFile(entry: FileEntry, target: string, maxBytes: number, signal?: AbortSignal): Promise<ManifestFile> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const response = await httpGet(entry.url, { signal, timeoutMs: DOWNLOAD_TIMEOUT_MS });
  if (!response.body) throw new Error(`${entry.url} returned an empty body.`);
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body.cancel();
    throw tooLarge(maxBytes);
  }
  const hash = createHash("md5");
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > maxBytes) {
        callback(tooLarge(maxBytes));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    }
  });
  const partial = `${target}.part`;
  try {
    await pipeline(Readable.fromWeb(response.body as WebReadableStream<Uint8Array>), meter, createWriteStream(partial));
  } catch (error) {
    await fs.rm(partial, { force: true });
    throw error;
  }
  const md5 = hash.digest("hex");
  if (entry.md5 && entry.md5 !== md5) {
    await fs.rm(partial, { force: true });
    throw new Error(`Checksum mismatch for ${entry.path}: expected ${entry.md5}, got ${md5}. Try the download again.`);
  }
  await fs.rename(partial, target);
  // Inline text (a license file sent with the listing) has no address of its own
  const url = entry.url.startsWith("data:") ? "inline text from the source's listing" : entry.url;
  return { path: entry.path, url, size, md5, verified: entry.md5 ? true : null };
}

/** A file:// entry is already on disk (local library): record it in place instead of copying. */
async function recordLocalFile(entry: FileEntry): Promise<ManifestFile> {
  const file = fileURLToPath(entry.url);
  const hash = createHash("md5");
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { path: file, url: entry.url, size, md5: hash.digest("hex"), verified: null };
}

export async function downloadAsset(
  sourceId: string,
  assetId: string,
  variantId: string,
  options: { overwrite: boolean; maxTotalMb: number; signal?: AbortSignal }
): Promise<{ manifest: Manifest; reused: boolean; manifest_path: string; source_note?: string }> {
  const source = getSource(sourceId);
  const detail = await source.inspect(assetId, options.signal);
  const variant = detail.variants.find(candidate => candidate.id === variantId);
  if (!variant) {
    const ids = detail.variants.map(candidate => candidate.id);
    throw new Error(
      `${detail.title} has no variant "${variantId}". Available: ${ids.slice(0, 40).join(", ")}${ids.length > 40 ? ", ..." : ""}.`
    );
  }
  const maxBytes = options.maxTotalMb * 1024 * 1024;
  const totalMb = variant.total_size / (1024 * 1024);
  if (totalMb > options.maxTotalMb) {
    throw new Error(
      `Variant ${variantId} is ${totalMb.toFixed(1)} MB, above max_total_mb (${options.maxTotalMb}). Pick a lower resolution or raise the limit.`
    );
  }

  // IDs can hold spaces or slashes (NASA IDs, library paths): flatten them into one safe folder name
  const safe = (value: string) => value.replace(/[^A-Za-z0-9_.+-]+/g, "_").replace(/^\.+/, "_");
  const folder = path.join(DOWNLOADS_DIR, source.id, safe(assetId), safe(variantId));
  const manifestPath = path.join(folder, "manifest.json");
  if (!options.overwrite) {
    const existing = await fs.readFile(manifestPath, "utf8").catch(() => null);
    if (existing) return { manifest: JSON.parse(existing) as Manifest, reused: true, manifest_path: manifestPath };
  }

  const resolved = source.resolveFiles ? await source.resolveFiles(detail, variant, options.signal) : variant;
  const entries = [resolved.main, ...resolved.includes];
  const inPlace = entries.every(entry => entry.url.startsWith("file://"));
  await fs.mkdir(folder, { recursive: true });
  const files: ManifestFile[] = [];
  // Four files at a time: enough to be quick, few enough to be polite to the host
  for (let index = 0; index < entries.length; index += 4) {
    const batch = entries.slice(index, index + 4);
    files.push(
      ...(await Promise.all(
        batch.map(entry =>
          entry.url.startsWith("file://") ? recordLocalFile(entry) : downloadFile(entry, safeJoin(folder, entry.path), maxBytes, options.signal)
        )
      ))
    );
  }

  // Short-lived links carry a signature in their query string: keep the address, drop the signature
  if (source.resolveFiles) {
    for (const file of files) file.url = file.url.split("?")[0];
  }

  const manifest: Manifest = {
    manifest_version: 1,
    tool: `AssetSeeker ${SERVER_VERSION}`,
    source: source.id,
    source_name: source.name,
    asset_id: assetId,
    title: detail.title,
    page_url: detail.page_url,
    variant: variantId,
    creators: detail.creators,
    license: detail.license,
    attribution: attributionFor(detail, source),
    downloaded_at: new Date().toISOString(),
    folder,
    main_file: inPlace ? fileURLToPath(resolved.main.url) : path.join(folder, resolved.main.path),
    files
  };
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  const sourceNote = await source.afterDownload?.(detail, variantId, options.signal);
  return { manifest, reused: false, manifest_path: manifestPath, source_note: sourceNote };
}
