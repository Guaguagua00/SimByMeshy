"""Shared helpers for Blender pipeline scripts (no external addons required)."""
import bpy
import os


def enable_exporters() -> None:
    """Enable addons we rely on (gltf2 ships with Blender; OBJ is custom here)."""
    for mod in ("io_scene_gltf2", "io_scene_fbx"):
        try:
            bpy.ops.preferences.addon_enable(module=mod)
        except Exception:  # noqa: BLE001
            pass


def write_obj(obj, path: str) -> None:
    """Write a Wavefront OBJ (triangulated, world-space) from a mesh object.

    Avoids the missing io_scene_obj addon. Geometry only.
    """
    deps = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(deps)
    mesh = ev.to_mesh()
    mesh.calc_loop_triangles()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write("# written by blender_common.write_obj\n")
        # World-space vertices
        matrix = obj.matrix_world
        for v in mesh.vertices:
            p = matrix @ v.co
            f.write(f"v {p.x:.9f} {p.y:.9f} {p.z:.9f}\n")
        # Normals (world)
        f.write("# normals\n")
        # Triangles
        for tri in mesh.loop_triangles:
            v0, v1, v2 = tri.vertices
            f.write(f"f {v0+1} {v1+1} {v2+1}\n")
    ev.to_mesh_clear()


def world_extents(obj) -> list[float]:
    import mathutils

    bbox = [obj.matrix_world @ mathutils.Vector(v) for v in obj.bound_box]
    return [
        max(v[i] for v in bbox) - min(v[i] for v in bbox)
        for i in range(3)
    ]
