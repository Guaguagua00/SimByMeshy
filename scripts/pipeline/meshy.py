"""Stage: submit the source image to Meshy Image-to-3D and download results.

Writes `raw/model.glb`, `raw/model.obj`, textures, and `meshy.json`.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import time

from .common import (
    download,
    fail,
    get_env,
    http_request,
    job_dir,
    stage_config,
    succeed,
)

POLL_INTERVAL_S = 5.0
MAX_POLL_S = 900.0


def data_uri_for(image_path) -> str:
    mime = mimetypes.guess_type(str(image_path))[0] or "image/png"
    b64 = base64.b64encode(open(image_path, "rb").read()).decode()
    return f"data:{mime};base64,{b64}"


def submit_image_to_3d(cfg: dict, api_key: str, image_url: str) -> str:
    base = cfg["meshy"]["base_url"]
    url = f"{base}/openapi/v1/image-to-3d"
    headers = {"Authorization": f"Bearer {api_key}"}
    body = {
        "image_url": image_url,
        "ai_model": cfg["meshy"].get("ai_model", "latest"),
        "enable_pbr": cfg["meshy"].get("enable_pbr", True),
        "should_remesh": cfg["meshy"].get("should_remesh", False),
        "topology": cfg["meshy"].get("topology", "triangle"),
    }
    resp = http_request("POST", url, headers=headers, body=body, timeout=120.0)
    data = json.loads(resp.decode("utf-8"))
    task_id = data.get("result")
    if not task_id:
        fail("meshy", f"no task id in response: {data}")
    return task_id


def poll_task(cfg: dict, api_key: str, task_id: str) -> dict:
    base = cfg["meshy"]["base_url"]
    url = f"{base}/openapi/v1/image-to-3d/{task_id}"
    headers = {"Authorization": f"Bearer {api_key}"}
    start = time.monotonic()
    while time.monotonic() - start < MAX_POLL_S:
        resp = http_request("GET", url, headers=headers, timeout=60.0)
        data = json.loads(resp.decode("utf-8"))
        status = data.get("status")
        if status == "SUCCEEDED":
            return data
        if status in ("FAILED", "CANCELED"):
            fail("meshy", f"Meshy task {status}: {data.get('task_error')}")
        time.sleep(POLL_INTERVAL_S)
    fail("meshy", f"Meshy task timed out after {MAX_POLL_S}s")


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    api_key = get_env("MESHY_API_KEY")
    if not api_key:
        fail("meshy", "MESHY_API_KEY is not configured")
    image_path = job / "source_image.png"
    if not image_path.exists():
        fail("meshy", "source_image.png not found (run zimage first)")
    start = time.monotonic()

    image_url = data_uri_for(image_path)
    task_id = submit_image_to_3d(cfg, api_key, image_url)
    data = poll_task(cfg, api_key, task_id)

    raw = job / "raw"
    urls = data.get("model_urls") or {}
    glb_url = urls.get("glb")
    obj_url = urls.get("obj")
    if not glb_url:
        fail("meshy", "no glb url in model_urls")
    glb_path = download(glb_url, raw / "model.glb")
    obj_path = download(obj_url, raw / "model.obj") if obj_url else None

    textures = data.get("texture_urls") or []
    texture_paths: list[str] = []
    for i, t in enumerate(textures):
        url = t if isinstance(t, str) else t.get("url")
        if not url:
            continue
        name = t.get("name") if isinstance(t, dict) else f"texture_{i}.png"
        safe = "".join(c if c.isalnum() or c in "._-" else "_" for c in name)
        texture_paths.append(str(download(url, raw / safe)))

    succeed(
        "meshy",
        {
            "task_id": task_id,
            "model_urls": urls,
            "artifacts": {"glb": str(glb_path), "obj": str(obj_path) if obj_path else None},
            "textures": texture_paths,
            "thumbnail_url": data.get("thumbnail_url"),
            "consumed_credits": data.get("consumed_credits"),
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
