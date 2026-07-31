"""Blender script: render standardized multi-view images of a normalized GLB.

Usage: blender --background --python render_views.py -- <glb_in> <out_dir> <width> <height>

Views written as <out_dir>/<name>.png. A contact sheet is built by the driver.
"""
import bpy
import math
import mathutils
import os
import sys

args = sys.argv[sys.argv.index("--") + 1:]
if len(args) < 4:
    raise SystemExit("usage: ... -- <glb_in> <out_dir> <width> <height>")
glb_in, out_dir, width, height = args[0], args[1], int(args[2]), int(args[3])

bpy.ops.wm.read_factory_settings(use_empty=True)

# Scene setup
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = 64
scene.render.resolution_x = width
scene.render.resolution_y = height
scene.render.image_settings.file_format = "PNG"
scene.render.film_transparent = True
scene.view_settings.view_transform = "Standard"
try:
    scene.view_settings.exposure = 0.0
except Exception:  # noqa: BLE001
    pass

# Import model
bpy.ops.import_scene.gltf(filepath=glb_in)
obj = next((o for o in bpy.context.scene.objects if o.type == "MESH"), None)
if obj is None:
    raise RuntimeError("no mesh in glb")
bpy.context.view_layer.objects.active = obj
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# Compute bounding sphere
bbox = [obj.matrix_world @ mathutils.Vector(v) for v in obj.bound_box]
lo = mathutils.Vector((min(v.x for v in bbox), min(v.y for v in bbox), min(v.z for v in bbox)))
hi = mathutils.Vector((max(v.x for v in bbox), max(v.y for v in bbox), max(v.z for v in bbox)))
center = (lo + hi) / 2.0
radius = (hi - lo).length / 2.0

# Lighting: soft three-point
if scene.world is None:
    scene.world = bpy.data.worlds.new("world")
scene.world.color = (0.05, 0.05, 0.06)
key = bpy.data.lights.new("key", type="AREA")
key.energy = 300
key.size = 1.0
key_obj = bpy.data.objects.new("key_light", key)
scene.collection.objects.link(key_obj)
key_obj.location = center + mathutils.Vector((2.5, -2.5, 3.0)) * radius

fill = bpy.data.lights.new("fill", type="AREA")
fill.energy = 120
fill.size = 1.0
fill_obj = bpy.data.objects.new("fill_light", fill)
scene.collection.objects.link(fill_obj)
fill_obj.location = center + mathutils.Vector((-2.0, 2.0, 1.5)) * radius

rim = bpy.data.lights.new("rim", type="AREA")
rim.energy = 150
rim.size = 0.8
rim_obj = bpy.data.objects.new("rim_light", rim)
scene.collection.objects.link(rim_obj)
rim_obj.location = center + mathutils.Vector((0.5, 2.5, 3.0)) * radius

# Camera
cam_data = bpy.data.cameras.new("cam")
cam_data.type = "PERSP"
cam_data.lens = 50.0  # 35mm-equiv ~ 50mm for product-style framing
cam_data.sensor_width = 36.0
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam

# Views
views = {
    "front": (0.0, -1.0, 0.0),
    "back": (0.0, 1.0, 0.0),
    "right": (1.0, 0.0, 0.0),
    "left": (-1.0, 0.0, 0.0),
    "top": (0.0, 0.0, 1.0),
    "bottom": (0.0, 0.0, -1.0),
    "front_3q": (0.7071, -0.7071, 0.35),
    "back_3q": (-0.7071, 0.7071, 0.35),
}


def normalize(v):
    return mathutils.Vector(v).normalized()


os.makedirs(out_dir, exist_ok=True)
names = []
for name, direction in views.items():
    dirv = normalize(direction)
    dist = radius * 3.2
    eye = center + dirv * dist
    cam.location = eye
    # Look at center
    cam_direction = center - eye
    rot_quat = cam_direction.to_track_quat("-Z", "Y")
    cam.rotation_euler = rot_quat.to_euler()
    scene.render.filepath = os.path.join(out_dir, name)
    bpy.ops.render.render(write_still=True)
    names.append(name)

print("RENDER_DONE " + os.path.join(out_dir, "front.png"))
