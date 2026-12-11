/**
 * A local stand-in for the Coverr API, used by the smoke test so it never spends a real key's quota.
 * Shapes follow a live response from api.coverr.co (Dec 2026): duration as a string, urls on a CDN, slug.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export const COVERR_MOCK_KEY = "coverr-smoke-key";

export interface CoverrMock {
  base: string;
  requests: { method: string; path: string; params: Record<string, string>; authorized: boolean }[];
  close(): Promise<void>;
}

export async function startCoverrMock(workDir: string): Promise<CoverrMock> {
  const clip = path.join(workDir, "coverr-clip.mp4");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=360x640:d=1:r=24", "-pix_fmt", "yuv420p", "-y", clip]);
  } catch {
    fs.writeFileSync(clip, Buffer.alloc(2048));
  }
  const requests: CoverrMock["requests"] = [];
  let base = "";
  const video = (id: string, slug: string, title: string, vertical: boolean, premium = false) => ({
    id,
    title,
    slug: `${slug}-${id}`,
    description: `${title}.`,
    tags: slug.split("-"),
    poster: `${base}/cdn/${id}/thumbnail`,
    thumbnail: `${base}/cdn/${id}/thumbnail`,
    is_vertical: vertical,
    is_premium: premium,
    is_ai_generated: false,
    aspect_ratio: vertical ? "9:16" : "16:9",
    duration: "8.341000",
    max_width: vertical ? 1080 : 1920,
    max_height: vertical ? 1920 : 1080,
    fps: 24,
    urls: {
      mp4: `${base}/cdn/${id}/1080p.mp4`,
      mp4_preview: `${base}/cdn/${id}/360p.mp4`,
      mp4_download: `${base}/cdn/${id}/1080p.mp4?download=true`
    }
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname.startsWith("/cdn/")) {
      const data = fs.readFileSync(clip);
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": data.length });
      res.end(data);
      return;
    }
    const authorized = req.headers["x-api-key"] === COVERR_MOCK_KEY;
    requests.push({ method: req.method ?? "GET", path: url.pathname, params: Object.fromEntries(url.searchParams), authorized });
    if (!authorized) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Unauthorized" }));
      return;
    }
    const videos = [
      video("vgoldcoins1", "gold-coins-falling", "Gold coins falling", true),
      video("hgoldcoins2", "gold-coins-on-a-desk", "Gold coins on a desk", false),
      video("pgoldcoins3", "premium-gold-coins", "Premium gold coins", true, true)
    ];
    if (req.method === "PATCH" && /^\/videos\/[^/]+\/stats\/downloads$/.test(url.pathname)) {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === "/videos") {
      const filter = url.searchParams.get("filter") ?? "";
      const hits = videos
        .filter(v => !filter.includes("is_premium:false") || !v.is_premium)
        .filter(v => !filter.includes("is_vertical:true") || v.is_vertical)
        .filter(v => !filter.includes("is_vertical:false") || !v.is_vertical);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ page: 0, pages: 1, page_size: hits.length, total: hits.length, hits }));
      return;
    }
    const match = url.pathname.match(/^\/videos\/([^/]+)$/);
    const found = match && videos.find(v => v.id === match[1]);
    if (found) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(found));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Not found" }));
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, requests, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}
