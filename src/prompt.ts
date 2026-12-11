export const PROMPT_TARGETS = ["blender", "image", "video"] as const;
export type PromptTarget = (typeof PROMPT_TARGETS)[number];

export interface PromptSpecs {
  width?: number;
  height?: number;
  fps?: number;
  duration_s?: number;
  background?: "transparent" | "solid" | "scene";
  style?: string;
  deliverables?: string[];
}

export interface GenerationPrompt {
  target: PromptTarget;
  prompt: string;
  output_specs: Record<string, string | number>;
  verification: string[];
}

function orientation(width: number, height: number): string {
  return width > height ? "landscape" : width < height ? "portrait" : "square";
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

function aspect(width: number, height: number): string {
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
}

function bullets(lines: string[]): string {
  return lines.map(line => `- ${line}`).join("\n");
}

/**
 * Builds a ready-to-paste prompt for what research could not find.
 * The structure is fixed; the calling model should add brief-specific detail (counts, timing, look).
 */
export function buildPrompt(brief: string, missing: string[], target: PromptTarget, specs: PromptSpecs): GenerationPrompt {
  const width = specs.width ?? 1080;
  const height = specs.height ?? 1920;
  const fps = specs.fps ?? 30;
  const duration = specs.duration_s ?? 2;
  const background = specs.background ?? "transparent";
  const frames = Math.round(fps * duration);
  const style = specs.style ? `Style: ${specs.style}.` : "";

  if (target === "blender") {
    const deliverables = specs.deliverables ?? [
      "An editable scene.blend saved in the script's own folder (resolve it from __file__, not from //, which needs a saved file)",
      background === "transparent"
        ? "A PNG sequence with alpha (RGBA) rendered to render/frame_####.png in the same folder"
        : "A PNG sequence rendered to render/frame_####.png in the same folder"
    ];
    const prompt = [
      "Write a Blender Python script (bpy, Blender 4.2 or later) that runs headless with `blender --background --python build.py` and builds this scene from scratch.",
      "",
      `Brief: ${brief}`,
      "",
      "Existing assets did not provide the following, so the script must:",
      bullets(missing),
      "",
      "Scene requirements:",
      bullets([
        "Start from an empty scene: delete the default cube, light and camera.",
        "Create every distinct part as its own named mesh object (for example Part_01, Part_02), with its origin at its own geometric center.",
        "Use procedural materials only, with no external image files, so the .blend is self-contained.",
        "Keyframe all motion on object transforms with Bezier easing, and set the scene frame range to match the animation.",
        `Render settings: ${width} × ${height} px (${orientation(width, height)}, ${aspect(width, height)}), ${fps} fps, frames 1 to ${frames} (${duration} s).`,
        background === "transparent"
          ? "Enable Film > Transparent and output PNG with RGBA color."
          : background === "solid"
            ? "Use a flat world color as the background."
            : "Build a simple backdrop that suits the brief.",
        "Add a camera and lights that frame the subject within the safe area, and set the camera as the scene camera.",
        style
      ].filter(Boolean)),
      "",
      "Deliverables:",
      bullets(deliverables),
      "",
      "Print the names of all created objects at the end, so the result can be checked."
    ].join("\n");
    return {
      target,
      prompt,
      output_specs: { width, height, fps, duration_s: duration, frames, background },
      verification: [
        "Run analyze_asset_file on the saved .blend.",
        "Expect mesh_objects to equal the number of separate parts the brief asks for.",
        `Expect scene fps ${fps}, frames 1 to ${frames}, resolution ${width} × ${height}.`,
        background === "transparent" ? "Expect film_transparent to be true." : "Check the background in a test render.",
        "Expect missing images to be 0, since materials are procedural."
      ]
    };
  }

  if (target === "image") {
    const prompt = [
      brief,
      "",
      "Must show:",
      bullets(missing),
      "",
      `Composition: ${orientation(width, height)} ${aspect(width, height)} frame, subject centered with generous margins.`,
      background === "transparent"
        ? "Background: plain, evenly lit, single flat color that contrasts with the subject, so it can be removed cleanly."
        : background === "solid"
          ? "Background: plain single flat color."
          : "Background: a simple setting that suits the subject.",
      style,
      "Avoid: text, logos, watermarks, borders, extra objects."
    ]
      .filter(line => line !== "")
      .join("\n");
    return {
      target,
      prompt,
      output_specs: { width, height, aspect_ratio: aspect(width, height), background },
      verification: [
        `Check the image is ${width} × ${height} or the same ${aspect(width, height)} ratio.`,
        background === "transparent"
          ? "Remove the background, then confirm the PNG has an alpha channel and clean edges."
          : "Check the background is plain and free of artifacts.",
        "Compare against each missing requirement above."
      ]
    };
  }

  const prompt = [
    brief,
    "",
    "The clip must show:",
    bullets(missing),
    "",
    `Format: ${orientation(width, height)} ${aspect(width, height)}, ${duration} seconds, ${fps} fps, one continuous shot, locked-off camera.`,
    background === "transparent"
      ? "Background: solid pure green (#00FF00), evenly lit with no shadows on it, so it can be keyed to transparent."
      : background === "solid"
        ? "Background: plain single flat color."
        : "Background: a simple setting that suits the subject.",
    style,
    "Avoid: text, logos, watermarks, camera shake, cuts."
  ]
    .filter(line => line !== "")
    .join("\n");
  return {
    target,
    prompt,
    output_specs: { width, height, fps, duration_s: duration, aspect_ratio: aspect(width, height), background },
    verification: [
      "Run analyze_asset_file on the rendered clip.",
      `Expect width ${width}, height ${height}, about ${duration} s at ${fps} fps.`,
      background === "transparent"
        ? "After keying, export ProRes 4444 or VP9 WebM and expect has_alpha to be true."
        : "Check the background in the first and last frames.",
      "Watch the clip once against each missing requirement above."
    ]
  };
}
