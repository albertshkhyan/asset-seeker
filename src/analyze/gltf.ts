import { NodeIO, type Accessor } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { getBounds } from "@gltf-transform/functions";
import type { AnalysisResult } from "../types.js";

const TRIANGLES = 4;

function accessorMax(accessor: Accessor | null): number {
  if (!accessor) return 0;
  const max = accessor.getMax([]);
  return max.length > 0 ? max[0] : 0;
}

export async function analyzeGltf(file: string): Promise<AnalysisResult> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  let document;
  try {
    document = await io.read(file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/draco|meshopt/i.test(message)) {
      throw new Error(`This file uses mesh compression that needs an extra decoder (${message}). Open it in Blender instead.`);
    }
    throw new Error(`Could not read the glTF file: ${message}`);
  }
  const root = document.getRoot();
  const warnings: string[] = [];

  let triangles = 0;
  let vertices = 0;
  const meshes = root.listMeshes().map(mesh => {
    let meshTriangles = 0;
    for (const primitive of mesh.listPrimitives()) {
      const positions = primitive.getAttribute("POSITION");
      const count = positions?.getCount() ?? 0;
      vertices += count;
      if (primitive.getMode() === TRIANGLES) {
        meshTriangles += (primitive.getIndices()?.getCount() ?? count) / 3;
      }
    }
    triangles += meshTriangles;
    return { name: mesh.getName(), primitives: mesh.listPrimitives().length, triangles: Math.round(meshTriangles) };
  });

  const meshNodes = root.listNodes().filter(node => node.getMesh());
  const animations = root.listAnimations().map(animation => ({
    name: animation.getName() || "(unnamed)",
    channels: animation.listChannels().length,
    duration_s: Math.round(Math.max(0, ...animation.listSamplers().map(sampler => accessorMax(sampler.getInput()))) * 1000) / 1000
  }));
  const textures = root.listTextures().map(texture => ({
    name: texture.getName() || texture.getURI(),
    mime_type: texture.getMimeType(),
    bytes: texture.getImage()?.byteLength ?? 0
  }));
  const missingTextures = textures.filter(texture => texture.bytes === 0).length;
  if (missingTextures > 0) warnings.push(`${missingTextures} texture(s) could not be loaded. Check the textures folder next to the file.`);

  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  let bounds: { min: number[]; max: number[]; size: number[] } | undefined;
  if (scene) {
    const box = getBounds(scene);
    bounds = {
      min: box.min.map(value => Math.round(value * 1000) / 1000),
      max: box.max.map(value => Math.round(value * 1000) / 1000),
      size: box.max.map((value, index) => Math.round((value - box.min[index]) * 1000) / 1000)
    };
  }

  return {
    kind: "gltf",
    file,
    facts: {
      mesh_objects: meshNodes.length,
      rigged: root.listSkins().length > 0,
      animations: animations.length,
      missing_dependencies: missingTextures
    },
    details: {
      mesh_objects: meshNodes.map(node => node.getName() || "(unnamed)"),
      meshes,
      triangles: Math.round(triangles),
      vertices,
      materials: root.listMaterials().map(material => material.getName() || "(unnamed)"),
      skins: root.listSkins().length,
      animations,
      textures,
      bounds_m: bounds,
      extensions_used: document.getRoot().listExtensionsUsed().map(extension => extension.extensionName)
    },
    warnings
  };
}
