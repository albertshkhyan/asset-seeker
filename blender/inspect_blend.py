"""Writes a JSON summary of the open .blend file. Run by AssetSeeker as:
blender --background --factory-startup --disable-autoexec FILE --python inspect_blend.py -- OUT.json
"""
import json
import os
import sys

import bpy

out_path = sys.argv[sys.argv.index("--") + 1]
scene = bpy.context.scene

objects = []
for obj in bpy.data.objects:
    entry = {
        "name": obj.name,
        "type": obj.type,
        "parent": obj.parent.name if obj.parent else None,
        "location": [round(v, 4) for v in obj.location],
        "dimensions": [round(v, 4) for v in obj.dimensions],
    }
    if obj.type == "MESH" and obj.data:
        entry["vertices"] = len(obj.data.vertices)
        entry["polygons"] = len(obj.data.polygons)
        entry["materials"] = [slot.material.name for slot in obj.material_slots if slot.material]
    if obj.animation_data and obj.animation_data.action:
        entry["action"] = obj.animation_data.action.name
    if any(mod.type == "ARMATURE" for mod in obj.modifiers):
        entry["armature_modifier"] = True
    objects.append(entry)

images = []
for image in bpy.data.images:
    if image.source != "FILE":
        continue
    path = bpy.path.abspath(image.filepath)
    images.append({
        "name": image.name,
        "filepath": image.filepath,
        "packed": bool(image.packed_file),
        "exists": bool(image.packed_file) or os.path.exists(path),
    })

camera = scene.camera
result = {
    "blender_version": bpy.app.version_string,
    "scene": {
        "name": scene.name,
        "fps": round(scene.render.fps / scene.render.fps_base, 3),
        "frame_start": scene.frame_start,
        "frame_end": scene.frame_end,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y],
        "film_transparent": scene.render.film_transparent,
        "camera": camera.name if camera else None,
        "camera_type": camera.data.type if camera and camera.type == "CAMERA" else None,
        "render_engine": scene.render.engine,
    },
    "objects": objects,
    "materials": [material.name for material in bpy.data.materials],
    "armatures": [armature.name for armature in bpy.data.armatures],
    "actions": [
        {"name": action.name, "frame_range": [round(v, 2) for v in action.frame_range]}
        for action in bpy.data.actions
    ],
    "images": images,
}

with open(out_path, "w", encoding="utf-8") as handle:
    json.dump(result, handle)
