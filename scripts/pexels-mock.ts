/**
 * A local stand-in for the Pexels video API, used by the smoke test so it runs without a real key.
 * Response shapes follow https://www.pexels.com/api/documentation/ (Video and Video File resources).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

export const MOCK_KEY = "smoke-test-key";

export interface PexelsMock {
  base: string;
  requests: { path: string; params: Record<string, string>; authorized: boolean }[];
  close(): Promise<void>;
}

function video(base: string, id: number, slug: string, width: number, height: number) {
  const portrait = height > width;
  const small = portrait ? [360, 640] : [640, 360];
  return {
    id,
    width,
    height,
    url: `https://www.pexels.com/video/${slug}-${id}/`,
    image: `https://images.pexels.com/videos/${id}/preview.jpeg`,
    duration: 8,
    user: { id: 42, name: "Test Videographer", url: "https://www.pexels.com/@test-videographer" },
    tags: [],
    video_files: [
      { id: id * 10 + 1, quality: "hd", file_type: "video/mp4", width, height, fps: 29.97, link: `${base}/files/${id}-hd.mp4` },
      { id: id * 10 + 2, quality: "sd", file_type: "video/mp4", width: small[0], height: small[1], fps: 29.97, link: `${base}/files/${id}-sd.mp4` },
      { id: id * 10 + 3, quality: "hls", file_type: "application/x-mpegURL", width: null, height: null, fps: null, link: `${base}/files/${id}.m3u8` }
    ],
    video_pictures: [{ id: 1, picture: `https://images.pexels.com/videos/${id}/pictures/preview-0.jpg`, nr: 0 }]
  };
}

/** Starts the mock on a free localhost port. The MP4 it serves is made once with ffmpeg. */
export async function startPexelsMock(workDir: string): Promise<PexelsMock> {
  const clip = path.join(workDir, "clip.mp4");
  try {
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=360x640:d=1:r=30", "-pix_fmt", "yuv420p", "-y", clip]);
  } catch {
    fs.writeFileSync(clip, Buffer.alloc(2048));
  }
  const requests: PexelsMock["requests"] = [];
  let base = "";

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname.endsWith("-hd.mp4")) {
      // 1.5 MB with no Content-Length, so downloads must enforce their size cap while streaming
      res.writeHead(200, { "Content-Type": "video/mp4" });
      for (let i = 0; i < 6; i += 1) res.write(Buffer.alloc(256 * 1024));
      res.end();
      return;
    }
    if (url.pathname.startsWith("/files/")) {
      const data = fs.readFileSync(clip);
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": data.length });
      res.end(data);
      return;
    }
    const authorized = req.headers.authorization === MOCK_KEY;
    requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), authorized });
    if (!authorized) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const headers = {
      "Content-Type": "application/json",
      "X-Ratelimit-Limit": "20000",
      "X-Ratelimit-Remaining": String(20000 - requests.length),
      "X-Ratelimit-Reset": "1767225600"
    };
    const videos = [
      video(base, 1001, "gold-coins-falling", 1080, 1920),
      video(base, 2002, "coin-spinning-on-a-table", 1920, 1080),
      video(base, 3003, "stack-of-gold-coins", 1920, 1080)
    ];
    if (url.pathname === "/v1/videos/search") {
      const orientation = url.searchParams.get("orientation");
      const matching = videos.filter(v => !orientation || (orientation === "portrait" ? v.height > v.width : v.width > v.height));
      res.writeHead(200, headers);
      res.end(JSON.stringify({ page: 1, per_page: matching.length, total_results: matching.length, url: "https://www.pexels.com/search/videos/", videos: matching }));
      return;
    }
    const match = url.pathname.match(/^\/v1\/videos\/videos\/(\d+)$/);
    const found = match && videos.find(v => String(v.id) === match[1]);
    if (found) {
      res.writeHead(200, headers);
      res.end(JSON.stringify(found));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    requests,
    close: () => new Promise<void>(resolve => server.close(() => resolve()))
  };
}
