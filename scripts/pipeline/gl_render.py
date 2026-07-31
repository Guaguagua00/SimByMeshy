"""GPU multi-view renderer built on moderngl (OpenGL 3.3 core, headless).

Replaces Blender's render stage. Loads a textured GLB via trimesh + pygltflib
(texture extracted from the GLB buffer), rasterizes it from 8 camera views with a
compact Blinn-Phong shader, and writes PNGs. No CUDA toolkit, no torch, no Blender.
"""
from __future__ import annotations

import io
import math
from pathlib import Path

import moderngl
import numpy as np
import trimesh
from PIL import Image

from .glb_ops import extract_base_color

VERTEX_SHADER = """
#version 330
in vec3 in_pos;
in vec3 in_normal;
in vec2 in_uv;
uniform mat4 mvp;
uniform mat3 normal_mat;
out vec2 v_uv;
out vec3 v_normal;
out vec3 v_world;
void main() {
    v_uv = in_uv;
    v_normal = normal_mat * in_normal;
    v_world = in_pos;
    gl_Position = mvp * vec4(in_pos, 1.0);
}
"""

FRAGMENT_SHADER = """
#version 330
uniform sampler2D tex;
uniform vec3 cam_pos;
uniform int has_tex;
uniform vec3 base_color;
in vec2 v_uv;
in vec3 v_normal;
in vec3 v_world;
out vec4 frag_color;
void main() {
    vec3 N = normalize(v_normal);
    if (!gl_FrontFacing) N = -N;
    vec3 V = normalize(cam_pos - v_world);
    vec3 base = has_tex == 1 ? texture(tex, v_uv).rgb : base_color;
    vec3 color = base * 0.18;
    vec3 key_dir = normalize(vec3(0.4, -0.5, 0.8));
    vec3 fill_dir = normalize(vec3(-0.6, 0.4, 0.3));
    vec3 rim_dir = normalize(vec3(0.2, 0.7, -0.6));
    vec3 key_col = vec3(1.0, 0.98, 0.95);
    vec3 fill_col = vec3(0.35, 0.4, 0.55);
    vec3 rim_col = vec3(0.6, 0.6, 0.75);
    for (int i = 0; i < 3; i++) {
        vec3 L = i == 0 ? key_dir : (i == 1 ? fill_dir : rim_dir);
        vec3 C = i == 0 ? key_col : (i == 1 ? fill_col : rim_col);
        float diff = max(dot(N, L), 0.0);
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 48.0);
        color += base * diff * C + spec * C * 0.35;
    }
    frag_color = vec4(clamp(color, 0.0, 1.0), 1.0);
}
"""

VIEWS: dict[str, tuple[float, float, float]] = {
    "front": (0.0, -1.0, 0.0),
    "back": (0.0, 1.0, 0.0),
    "right": (1.0, 0.0, 0.0),
    "left": (-1.0, 0.0, 0.0),
    "top": (0.0, 0.0, 1.0),
    "bottom": (0.0, 0.0, -1.0),
    "front_3q": (0.7071, -0.7071, 0.35),
    "back_3q": (-0.7071, 0.7071, 0.35),
}


def _normalize(v: np.ndarray) -> np.ndarray:
    n = np.linalg.norm(v)
    return v / n if n > 0 else v


def _look_at(eye, center, up):
    f = _normalize(np.asarray(center, dtype=float) - np.asarray(eye, dtype=float))
    s = _normalize(np.cross(f, np.asarray(up, dtype=float)))
    u = np.cross(s, f)
    m = np.eye(4)
    m[0, :3], m[1, :3], m[2, :3] = s, u, -f
    m[:3, 3] = [-np.dot(s, eye), -np.dot(u, eye), np.dot(f, eye)]
    return m


def _perspective(fov_deg: float, aspect: float, near: float, far: float) -> np.ndarray:
    f = 1.0 / math.tan(math.radians(fov_deg) / 2.0)
    m = np.zeros((4, 4), dtype=float)
    m[0, 0], m[1, 1] = f, f
    m[2, 2] = (far + near) / (near - far)
    m[2, 3] = (2 * far * near) / (near - far)
    m[3, 2] = -1.0
    m[1, 1] = f / aspect
    return m


def render_views(
    glb_path: str | Path,
    out_dir: str | Path,
    width: int = 512,
    height: int = 512,
    views: dict[str, tuple[float, float, float]] | None = None,
) -> list[str]:
    """Render multi-view color PNGs of a textured GLB. Returns saved paths."""
    glb_path = str(glb_path)
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    views = views or VIEWS

    scene = trimesh.load(glb_path, force="scene")
    mesh = scene.to_geometry()
    if len(mesh.faces) == 0:
        raise ValueError(f"no geometry in {glb_path}")

    verts = np.asarray(mesh.vertices, dtype="f4")
    faces = np.asarray(mesh.faces, dtype="i4")
    normals = np.asarray(mesh.vertex_normals, dtype="f4")
    if normals.shape[0] != verts.shape[0]:
        normals = np.zeros_like(verts)

    uv = None
    if hasattr(mesh.visual, "uv") and mesh.visual.uv is not None:
        uv = np.asarray(mesh.visual.uv, dtype="f4")
        if uv.shape[0] == verts.shape[0]:
            uv = np.clip(uv, 0.0, 1.0)

    # Texture image (flipped for OpenGL's bottom-left origin)
    texture_data = None
    tex_w = tex_h = 1
    has_tex = 0
    if uv is not None:
        try:
            img = Image.open(io.BytesIO(extract_base_color(glb_path))).convert("RGB")
            img = img.transpose(Image.FLIP_TOP_BOTTOM)
            tex_w, tex_h = img.size
            texture_data = img.tobytes()
            has_tex = 1
        except Exception:  # noqa: BLE001
            has_tex = 0

    # Interleave pos + normal + uv
    if uv is None:
        uv = np.zeros((verts.shape[0], 2), dtype="f4")
    interleaved = np.hstack([verts, normals, uv]).astype("f4")

    # Bounding sphere for camera framing (fit the object within the fov)
    lo = verts.min(axis=0)
    hi = verts.max(axis=0)
    center = (lo + hi) / 2.0
    radius = float(np.linalg.norm(hi - lo)) / 2.0
    fov_deg = 28.0
    distance = max(radius / math.tan(math.radians(fov_deg) / 2.0) * 1.25, 0.1)
    near = max(distance - radius * 3, radius * 0.5)
    far = distance + radius * 3

    ctx = moderngl.create_standalone_context()
    program = ctx.program(vertex_shader=VERTEX_SHADER, fragment_shader=FRAGMENT_SHADER)
    vbo = ctx.buffer(interleaved.tobytes())
    ibo = ctx.buffer(faces.flatten().astype("i4").tobytes())
    vao = ctx.vertex_array(
        program,
        [(vbo, "3f 3f 2f", "in_pos", "in_normal", "in_uv")],
        ibo,
    )

    if has_tex:
        tex = ctx.texture((tex_w, tex_h), 3, texture_data)
        tex.filter = (moderngl.LINEAR, moderngl.LINEAR)
        tex.use(0)
    base_color = np.array([0.75, 0.75, 0.75], dtype="f4")

    fbo = ctx.framebuffer(
        color_attachments=[ctx.renderbuffer((width, height), components=4)]
    )
    fbo.use()
    ctx.enable(moderngl.DEPTH_TEST)
    ctx.disable(moderngl.CULL_FACE)
    ctx.viewport = (0, 0, width, height)
    ctx.clear(0.0, 0.0, 0.0, 0.0)

    program["cam_pos"].value = (float(center[0]), float(center[1]), float(center[2]) + distance)
    program["has_tex"].value = has_tex
    program["base_color"].value = tuple(base_color.tolist())

    saved = []
    for name, direction in (views or {}).items():
        eye = center + _normalize(np.asarray(direction, dtype=float)) * distance
        view = _look_at(eye, center, [0.0, 0.0, 1.0])
        proj = _perspective(fov_deg, width / height, near, far)
        mvp = proj @ view
        # OpenGL uniforms are column-major; numpy is row-major -> transpose
        program["mvp"].write(np.ascontiguousarray(mvp.T, dtype="f4").tobytes())
        program["normal_mat"].write(np.eye(3, dtype="f4").tobytes())
        ctx.clear(0.0, 0.0, 0.0, 0.0)
        vao.render()
        data = fbo.read(viewport=(0, 0, width, height), components=4, dtype="f1")
        img = Image.frombytes("RGBA", (width, height), data).transpose(Image.FLIP_TOP_BOTTOM)
        path = out_dir / f"{name}.png"
        img.convert("RGB").save(path)
        saved.append(str(path))

    return saved
