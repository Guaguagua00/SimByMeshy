"""Blender script: apply a uniform scale to a normalized GLB.

Usage: blender --background --python scale_glb.py -- <glb_in> <glb_out> <obj_out> <scale>
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blender_common as bc

args = sys.argv[sys.argv.index("--") + 1:]
if len(args) < 4:
    raise SystemExit("usage: ... -- <glb_in> <glb_out> <obj_out> <scale>")
glb_in, glb_out, obj_out, scale = args[0], args[1], args[2], float(args[3])

import bpy  # noqa: E402

bpy.ops.wm.read_factory_settings(use_empty=True)
bc.enable_exporters()
bpy.ops.import_scene.gltf(filepath=glb_in)
obj = next((o for o in bpy.context.scene.objects if o.type == "MESH"), None)
if obj is None:
    raise RuntimeError("no mesh in glb")
bpy.context.view_layer.objects.active = obj
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

obj.scale = (scale, scale, scale)
bpy.ops.object.transform_apply(scale=True)

os.makedirs(os.path.dirname(glb_out), exist_ok=True)
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
bpy.ops.export_scene.gltf(filepath=glb_out, export_format="GLB", use_selection=True, export_materials="EXPORT")

bc.write_obj(obj, obj_out)
extents = bc.world_extents(obj)
print("SCALE_REPORT " + json.dumps({"extents": extents}))
