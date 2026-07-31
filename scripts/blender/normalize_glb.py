"""Blender script: import a GLB, bake transforms, normalize to meters/Z-up/grounded,
and export a texture-preserving GLB plus a geometry-only OBJ.

Usage: blender --background --python normalize_glb.py -- <glb_in> <glb_out> <obj_out>
"""
import json
import mathutils
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blender_common as bc

args = sys.argv[sys.argv.index("--") + 1:]
if len(args) < 3:
    raise SystemExit("usage: ... -- <glb_in> <glb_out> <obj_out>")
glb_in, glb_out, obj_out = args

import bpy  # noqa: E402

bpy.ops.wm.read_factory_settings(use_empty=True)
bc.enable_exporters()


def import_glb(path):
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def merge_objects(objects):
    if not objects:
        raise RuntimeError("no mesh objects imported")
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    if len(objects) > 1:
        bpy.context.view_layer.objects.active = objects[0]
        bpy.ops.object.join()


def apply_transform(obj):
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def center_and_ground(obj):
    lo, hi = bbox_world(obj)
    dx = -(lo[0] + hi[0]) / 2.0
    dy = -(lo[1] + hi[1]) / 2.0
    dz = -lo[2]
    obj.location = (dx, dy, dz)
    apply_transform(obj)


def bbox_world(obj):
    bbox = [obj.matrix_world @ mathutils.Vector(v) for v in obj.bound_box]
    lo = (min(v.x for v in bbox), min(v.y for v in bbox), min(v.z for v in bbox))
    hi = (max(v.x for v in bbox), max(v.y for v in bbox), max(v.z for v in bbox))
    return lo, hi


mesh_objects = import_glb(glb_in)
merge_objects(mesh_objects)
obj = mesh_objects[0] if len(mesh_objects) == 1 else bpy.context.view_layer.objects.active
apply_transform(obj)
center_and_ground(obj)

mesh = obj.data
mesh.calc_loop_triangles()
tri_count = len(mesh.loop_triangles)
lo, hi = bbox_world(obj)
extents = [hi[i] - lo[i] for i in range(3)]

# Export normalized GLB (textures preserved via gltf2)
os.makedirs(os.path.dirname(glb_out), exist_ok=True)
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
bpy.ops.export_scene.gltf(
    filepath=glb_out,
    export_format="GLB",
    use_selection=True,
    export_materials="EXPORT",
)

# Export geometry-only OBJ (custom writer)
bc.write_obj(obj, obj_out)

report = {
    "ok": True,
    "vertices": len(obj.data.vertices),
    "triangles": tri_count,
    "extents": extents,
    "bounds_min": list(lo),
    "bounds_max": list(hi),
}
print("NORMALIZE_REPORT " + json.dumps(report))
