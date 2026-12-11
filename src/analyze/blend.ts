import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BLENDER_BIN } from "../config.js";
import type { AnalysisResult } from "../types.js";
import { run } from "./exec.js";

// dist/analyze/blend.js → <package>/blender/inspect_blend.py
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../blender/inspect_blend.py");

interface BlendReport {
  blender_version: string;
  scene: Record<string, unknown>;
  objects: { name: string; type: string; vertices?: number; polygons?: number; armature_modifier?: boolean }[];
  materials: string[];
  armatures: string[];
  actions: { name: string; frame_range: number[] }[];
  images: { name: string; filepath: string; packed: boolean; exists: boolean }[];
}

/** Opens the file in background Blender with auto-run scripts disabled, so the file's own Python never runs. */
export async function analyzeBlend(file: string, signal?: AbortSignal): Promise<AnalysisResult> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "assetseeker-blend-"));
  const outFile = path.join(workDir, "report.json");
  try {
    await run(
      BLENDER_BIN,
      ["--background", "--factory-startup", "--disable-autoexec", file, "--python", SCRIPT, "--", outFile],
      { timeoutMs: 180_000, envHint: "BLENDER_PATH", signal }
    );
    const report = JSON.parse(await fs.readFile(outFile, "utf8")) as BlendReport;
    const meshes = report.objects.filter(object => object.type === "MESH");
    const missing = report.images.filter(image => !image.exists);
    const warnings = missing.length
      ? [`${missing.length} image(s) are missing on disk: ${missing.slice(0, 5).map(image => image.filepath).join(", ")}`]
      : [];
    return {
      kind: "blend",
      file,
      facts: {
        mesh_objects: meshes.length,
        rigged: report.armatures.length > 0 || meshes.some(mesh => mesh.armature_modifier),
        animations: report.actions.length,
        missing_dependencies: missing.length,
        fps: Number(report.scene.fps)
      },
      details: {
        blender_version: report.blender_version,
        scene: report.scene,
        object_types: report.objects.reduce<Record<string, number>>((counts, object) => {
          counts[object.type] = (counts[object.type] ?? 0) + 1;
          return counts;
        }, {}),
        mesh_objects: meshes.slice(0, 50).map(mesh => ({ name: mesh.name, vertices: mesh.vertices, polygons: mesh.polygons })),
        total_polygons: meshes.reduce((sum, mesh) => sum + (mesh.polygons ?? 0), 0),
        materials: report.materials,
        armatures: report.armatures,
        actions: report.actions,
        images: report.images
      },
      warnings
    };
  } catch (error) {
    if (error instanceof Error && /ENOENT|no such file/i.test(error.message) && error.message.includes("report.json")) {
      throw new Error("Blender ran but wrote no report. The file may be corrupt or from a newer Blender version.");
    }
    throw error;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}
