import { FFPROBE_BIN } from "../config.js";
import type { AnalysisResult } from "../types.js";
import { run } from "./exec.js";

interface ProbeStream {
  codec_type: string;
  channels?: number;
  sample_rate?: string;
  bit_rate?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  nb_frames?: string;
  tags?: Record<string, string>;
}

interface Probe {
  streams: ProbeStream[];
  format: { format_name?: string; duration?: string; size?: string; bit_rate?: string };
}

function rate(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const [num, den] = value.split("/").map(Number);
  if (!num || !den) return undefined;
  return Math.round((num / den) * 1000) / 1000;
}

/** Pixel formats with an alpha plane, plus VP8/VP9 WebM files that flag alpha in stream tags. */
function hasAlpha(stream: ProbeStream): boolean {
  if (stream.pix_fmt && /(^|[^a-z])(yuva|rgba|bgra|argb|abgr|ya|gbrap)/.test(stream.pix_fmt)) return true;
  if (stream.tags && (stream.tags.alpha_mode === "1" || stream.tags.ALPHA_MODE === "1")) return true;
  if (stream.codec_name === "prores" && /4444/.test(stream.profile ?? "")) return true;
  return false;
}

export async function analyzeVideo(file: string, signal?: AbortSignal): Promise<AnalysisResult> {
  const { stdout } = await run(
    FFPROBE_BIN,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
    { timeoutMs: 60_000, envHint: "FFPROBE_PATH", signal }
  );
  const probe = JSON.parse(stdout) as Probe;
  const video = probe.streams.find(stream => stream.codec_type === "video");
  if (!video) throw new Error("ffprobe found no video stream in this file.");
  const audio = probe.streams.filter(stream => stream.codec_type === "audio");
  const duration = Number(probe.format.duration ?? video.duration ?? NaN);
  const fps = rate(video.avg_frame_rate) ?? rate(video.r_frame_rate);
  const alpha = hasAlpha(video);
  const warnings: string[] = [];
  if (!alpha && video.codec_name === "prores") warnings.push("ProRes without a 4444 profile has no alpha channel.");
  if (video.codec_name === "vp9" && !alpha) {
    warnings.push("ffprobe reports alpha in WebM only through the alpha_mode tag; none was found.");
  }
  return {
    kind: "video",
    file,
    facts: {
      width: video.width,
      height: video.height,
      duration_s: Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : undefined,
      fps,
      has_alpha: alpha
    },
    details: {
      container: probe.format.format_name,
      codec: video.codec_name,
      profile: video.profile,
      pixel_format: video.pix_fmt,
      orientation: video.width && video.height ? (video.width > video.height ? "landscape" : video.width < video.height ? "portrait" : "square") : undefined,
      frames: video.nb_frames ? Number(video.nb_frames) : undefined,
      bit_rate: probe.format.bit_rate ? Number(probe.format.bit_rate) : undefined,
      size_bytes: probe.format.size ? Number(probe.format.size) : undefined,
      audio_streams: audio.map(stream => stream.codec_name)
    },
    warnings
  };
}

async function probe(file: string, signal?: AbortSignal): Promise<Probe> {
  const { stdout } = await run(
    FFPROBE_BIN,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
    { timeoutMs: 60_000, envHint: "FFPROBE_PATH", signal }
  );
  return JSON.parse(stdout) as Probe;
}

export async function analyzeAudio(file: string, signal?: AbortSignal): Promise<AnalysisResult> {
  const data = await probe(file, signal);
  const audio = data.streams.find(stream => stream.codec_type === "audio");
  if (!audio) throw new Error("ffprobe found no audio stream in this file.");
  const duration = Number(data.format.duration ?? audio.duration ?? NaN);
  return {
    kind: "audio",
    file,
    facts: {
      duration_s: Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : undefined,
      channels: audio.channels,
      sample_rate: audio.sample_rate ? Number(audio.sample_rate) : undefined
    },
    details: {
      container: data.format.format_name,
      codec: audio.codec_name,
      bit_rate: audio.bit_rate ? Number(audio.bit_rate) : data.format.bit_rate ? Number(data.format.bit_rate) : undefined,
      size_bytes: data.format.size ? Number(data.format.size) : undefined,
      has_cover_art: data.streams.some(stream => stream.codec_type === "video")
    },
    warnings: /mp3|vorbis|aac|opus/.test(audio.codec_name ?? "") ? ["Lossy file: fine for previews, but use the original for final mixes when the license allows."] : []
  };
}

export async function analyzeImage(file: string, signal?: AbortSignal): Promise<AnalysisResult> {
  const data = await probe(file, signal);
  const image = data.streams.find(stream => stream.codec_type === "video");
  if (!image?.width || !image.height) throw new Error("ffprobe could not read the image size.");
  return {
    kind: "image",
    file,
    facts: { width: image.width, height: image.height, has_alpha: hasAlpha(image) },
    details: {
      codec: image.codec_name,
      pixel_format: image.pix_fmt,
      orientation: image.width > image.height ? "landscape" : image.width < image.height ? "portrait" : "square",
      size_bytes: data.format.size ? Number(data.format.size) : undefined
    },
    warnings: []
  };
}
