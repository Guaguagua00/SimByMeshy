"""Texture-preserving GLB vertex baking via pygltflib.

Replaces Blender's normalize/scale export: we edit only the vertex POSITION and
NORMAL accessors in the GLB buffer, leaving buffer views, UVs, materials and
texture images byte-identical (the glTF equivalent of EmbodiedGen's
"_bake_obj_vertices"). This avoids the missing-io_scene_obj addon and any
third-party renderer for geometry transforms.
"""
from __future__ import annotations

import os

import numpy as np
import pygltflib


def rot_x(degrees: float) -> np.ndarray:
    """3x3 rotation about the X axis (right-handed)."""
    a = np.deg2rad(degrees)
    c, s = np.cos(a), np.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]], dtype=float)


def compose_4x4(linear: np.ndarray, translation: np.ndarray) -> np.ndarray:
    """Build a 4x4 rigid transform from a 3x3 rotation/scale and a translation."""
    m = np.eye(4)
    m[:3, :3] = np.asarray(linear, dtype=float)
    m[:3, 3] = np.asarray(translation, dtype=float)
    return m


def yup_to_zup() -> np.ndarray:
    """glTF Y-up -> canonical Z-up (matching Blender's -90 deg X import)."""
    return rot_x(-90)


def _glb_bytes(gltf: pygltflib.GLTF2) -> bytearray:
    return bytearray(gltf.binary_blob())


def bake_glb(
    glb_in: str,
    glb_out: str,
    matrix: np.ndarray,
    normal_matrix: np.ndarray | None = None,
) -> None:
    """Bake a rigid 4x4 transform into all mesh POSITION/NORMAL accessors.

    The transform is applied in-place to the binary buffer; UVs, materials and
    texture images are untouched. Works with interleaved bufferViews (stride-aware).
    """
    gltf = pygltflib.GLTF2().load(glb_in)
    blob = _glb_bytes(gltf)
    matrix = np.asarray(matrix, dtype=np.float64)
    if normal_matrix is None:
        normal_matrix = np.linalg.inv(matrix[:3, :3]).T
    else:
        normal_matrix = np.asarray(normal_matrix, dtype=np.float64)

    meshes = gltf.meshes or []
    for mesh in meshes:
        for prim in mesh.primitives or []:
            attrs = prim.attributes
            for attr, normal in (("POSITION", False), ("NORMAL", True)):
                acc_idx = getattr(attrs, attr, None)
                if acc_idx is None:
                    continue
                acc = gltf.accessors[acc_idx]
                if acc.bufferView is None:
                    continue
                bv = gltf.bufferViews[acc.bufferView]
                if bv.buffer != 0:
                    continue  # only handle the GLB binary blob
                base = (bv.byteOffset or 0) + (acc.byteOffset or 0)
                count = acc.count
                stride = bv.byteStride or (12 if not normal else 12)
                if acc.type != "VEC3" or acc.componentType != pygltflib.FLOAT:
                    continue
                # read VEC3 floats at stride offsets
                data = np.empty((count, 3), dtype=np.float32)
                for i in range(count):
                    off = base + i * stride
                    data[i] = np.frombuffer(blob[off : off + 12], dtype="<f4")
                if normal:
                    data = (data.astype(np.float64) @ normal_matrix.T).astype(np.float32)
                else:
                    data = (
                        data.astype(np.float64) @ matrix[:3, :3].T + matrix[:3, 3]
                    ).astype(np.float32)
                for i in range(count):
                    off = base + i * stride
                    blob[off : off + 12] = data[i].tobytes()
                # glTF requires accessor min/max to match the data. Three.js and
                # other loaders set the geometry bounding box straight from these,
                # so leaving them stale makes a baked (e.g. scaled) model appear
                # at the wrong size in viewers.
                acc.min = [float(v) for v in data.min(axis=0)]
                acc.max = [float(v) for v in data.max(axis=0)]

    gltf.set_binary_blob(bytes(blob))
    os.makedirs(os.path.dirname(os.path.abspath(glb_out)), exist_ok=True)
    gltf.save(glb_out)


def export_textured_obj(glb_path: str, obj_out: str, tex_out: str | None = None) -> dict:
    """Write a texture-preserving OBJ+MTL+PNG from a baked GLB.

    This is the OBJ analogue of `_bake_obj_vertices` (EmbodiedGen): the geometry
    (v / vn lines) comes from the baked GLB buffer while UVs, faces and material
    references are written so a target runtime (MuJoCo, USD) can texture the
    visual mesh without any 3D editor.
    """
    import trimesh

    scene = trimesh.load(glb_path, force="scene")
    mesh = scene.to_geometry()
    if len(mesh.faces) == 0:
        raise ValueError(f"no geometry in {glb_path}")

    uv = None
    if hasattr(mesh.visual, "uv") and mesh.visual.uv is not None:
        uv = np.asarray(mesh.visual.uv, dtype=float)
        if uv.shape[0] != len(mesh.vertices):
            uv = None

    os.makedirs(os.path.dirname(os.path.abspath(obj_out)), exist_ok=True)
    tex_name = None
    if tex_out and uv is not None:
        tex_name = os.path.basename(tex_out)
        os.makedirs(os.path.dirname(os.path.abspath(tex_out)), exist_ok=True)
        with open(tex_out, "wb") as f:
            f.write(extract_base_color(glb_path, tex_out))
        mtl_name = os.path.splitext(os.path.basename(obj_out))[0] + ".mtl"
        with open(os.path.join(os.path.dirname(obj_out), mtl_name), "w", encoding="utf-8") as f:
            f.write("newmtl mat0\nKd 1 1 1\nKs 0 0 0\nmap_Kd " + tex_name + "\n")

    with open(obj_out, "w", encoding="utf-8") as f:
        f.write("# written by glb_ops.export_textured_obj\n")
        if tex_name:
            f.write(f"mtllib {mtl_name}\n")
        for v in mesh.vertices:
            f.write(f"v {v[0]:.9f} {v[1]:.9f} {v[2]:.9f}\n")
        if uv is not None:
            for t in uv:
                f.write(f"vt {t[0]:.9f} {t[1]:.9f}\n")
        f.write("usemtl mat0\n")
        for tri in mesh.faces:
            if uv is not None:
                f.write(f"f {tri[0]+1}/{tri[0]+1} {tri[1]+1}/{tri[1]+1} {tri[2]+1}/{tri[2]+1}\n")
            else:
                f.write(f"f {tri[0]+1} {tri[1]+1} {tri[2]+1}\n")

    return {"obj": obj_out, "mtl": mtl_name if tex_name else None, "texture": tex_name}


def extract_base_color(glb_path: str, out_path: str | None = None) -> bytes:
    """Extract the base color texture image bytes from a GLB.

    Follows material.baseColorTexture -> texture -> image, resolving both
    bufferView-embedded images and external image URIs.
    """
    import io

    from PIL import Image

    gltf = pygltflib.GLTF2().load(glb_path)
    blob = gltf.binary_blob()
    materials = gltf.materials or []
    images = gltf.images or []
    textures = gltf.textures or []

    image_index = None
    for mat in materials:
        if mat.pbrMetallicRoughness is not None and mat.pbrMetallicRoughness.baseColorTexture is not None:
            tex_index = mat.pbrMetallicRoughness.baseColorTexture.index
            if tex_index < len(textures):
                tex = textures[tex_index]
                if tex.source is not None:
                    image_index = tex.source
                    break
    if image_index is None and images:
        image_index = 0

    if image_index is None:
        raise ValueError("GLB has no textures")

    img = images[image_index]
    data = None
    if img.bufferView is not None:
        bv = gltf.bufferViews[img.bufferView]
        start = bv.byteOffset or 0
        data = bytes(blob[start : start + bv.byteLength])
    elif img.uri and not img.uri.startswith("data:"):
        import urllib.request

        data = urllib.request.urlopen(img.uri, timeout=30).read()

    if data is None:
        raise ValueError("texture image has no data source")

    # Normalize to RGB PNG so the renderer can sample it
    im = Image.open(io.BytesIO(data)).convert("RGB")
    if out_path:
        im.save(out_path, format="PNG")
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()
