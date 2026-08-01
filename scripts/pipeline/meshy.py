"""Stage: generate the 3D model with Meshy.

Three source modes (see stage_config `source_mode`):
- "meshy-multiview": native Meshy Text-to-Image multi-view task passed to
                     Multi-Image-to-3D (the production default).
- "zimage"     : Meshy v1 image-to-3d from the Z-Image-generated `source_image.png`.
- "meshy-text" : prompt sent directly to Meshy v2 text-to-3d (preview -> refine).
                 The preview image is saved as `source_image.png` for the VLM.
                 (Temporary bypass of the Z-Image stage; that path is retained.)

Writes `raw/model.glb`, `raw/model.obj`, textures, `source_image.png` and `meshy.json`.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import sys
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


def json_parse(resp: bytes) -> dict:
    return json.loads(resp.decode("utf-8"))


def _post(cfg: dict, api_key: str, path: str, body: dict) -> str:
    base = cfg["meshy"]["base_url"]
    url = f"{base}{path}"
    headers = {"Authorization": f"Bearer {api_key}"}
    # Meshy does not document idempotency keys for task creation. An ambiguous
    # POST retry can create a second billable task, so retry only GET polling.
    resp = http_request("POST", url, headers=headers, body=body, timeout=120.0, retries=1)
    data = json_parse(resp)
    task_id = data.get("result")
    if not task_id:
        fail("meshy", f"no task id in response: {data}")
    return task_id


def _get(cfg: dict, api_key: str, path: str) -> dict:
    base = cfg["meshy"]["base_url"]
    url = f"{base}{path}"
    headers = {"Authorization": f"Bearer {api_key}"}
    resp = http_request("GET", url, headers=headers, timeout=60.0)
    return json_parse(resp)


def poll(cfg: dict, api_key: str, path: str) -> dict:
    start = time.monotonic()
    last_network_error: Exception | None = None
    while time.monotonic() - start < MAX_POLL_S:
        try:
            data = _get(cfg, api_key, path)
            last_network_error = None
        except RuntimeError as exc:
            last_network_error = exc
            print(f"[meshy] transient polling error: {exc}", file=sys.stderr)
            time.sleep(POLL_INTERVAL_S)
            continue
        status = data.get("status")
        if status == "SUCCEEDED":
            return data
        if status in ("FAILED", "CANCELED"):
            fail("meshy", f"Meshy task {status}: {data.get('task_error')}")
        time.sleep(POLL_INTERVAL_S)
    detail = f"; last network error: {last_network_error}" if last_network_error else ""
    fail("meshy", f"Meshy task timed out after {MAX_POLL_S}s{detail}")


def read_task_checkpoint(job, kind: str) -> dict | None:
    path = job / "meshy_task.json"
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("kind") == kind and data.get("task_id"):
            return data
    except (OSError, ValueError):
        pass
    return None


def write_task_checkpoint(job, kind: str, task_id: str, **extra: object) -> None:
    path = job / "meshy_task.json"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(
        json.dumps(
            {"kind": kind, "task_id": task_id, "created_at": time.time(), **extra},
            indent=2,
        ),
        encoding="utf-8",
    )
    tmp.replace(path)


# ── Mode A: image-to-3d (original Z-Image path) ──


def submit_image_to_3d(cfg: dict, api_key: str, image_url: str) -> str:
    body = {
        "image_url": image_url,
        "ai_model": cfg["meshy"].get("ai_model", "latest"),
        "enable_pbr": cfg["meshy"].get("enable_pbr", True),
        "should_remesh": cfg["meshy"].get("should_remesh", False),
        "topology": cfg["meshy"].get("topology", "triangle"),
    }
    return _post(cfg, api_key, "/openapi/v1/image-to-3d", body)


def poll_image_to_3d(cfg: dict, api_key: str, task_id: str) -> dict:
    return poll(cfg, api_key, f"/openapi/v1/image-to-3d/{task_id}")


def run_multi_image_to_3d(cfg: dict, api_key: str, job) -> dict:
    source = json.loads((job / "meshy_multiview.json").read_text(encoding="utf-8"))
    source_task_id = source.get("task_id")
    if not source_task_id:
        fail("meshy", "meshy_multiview.json has no task_id")
    body = {
        "input_task_id": source_task_id,
        "ai_model": cfg["meshy"].get("ai_model", "latest"),
        "should_texture": True,
        "enable_pbr": cfg["meshy"].get("enable_pbr", True),
        "should_remesh": cfg["meshy"].get("should_remesh", False),
        "topology": cfg["meshy"].get("topology", "triangle"),
        "remove_lighting": True,
        "target_formats": ["glb", "obj"],
    }
    if body["should_remesh"]:
        body["target_polycount"] = int(cfg["meshy"].get("target_polycount", 20000))
    checkpoint = read_task_checkpoint(job, "multi-image-to-3d")
    if checkpoint:
        task_id = checkpoint["task_id"]
    else:
        task_id = _post(cfg, api_key, "/openapi/v1/multi-image-to-3d", body)
        write_task_checkpoint(
            job,
            "multi-image-to-3d",
            task_id,
            source_image_task_id=source_task_id,
        )
    data = poll(cfg, api_key, f"/openapi/v1/multi-image-to-3d/{task_id}")
    data["task_id"] = task_id
    data["source_image_task_id"] = source_task_id
    return data


# ── Mode B: text-to-3d (prompt direct to Meshy, preview -> refine) ──


def submit_text_to_3d(
    cfg: dict, api_key: str, mode: str, prompt: str | None = None, preview_task_id: str | None = None
) -> str:
    body: dict = {"mode": mode}
    if prompt:
        body["prompt"] = prompt
    if preview_task_id:
        body["preview_task_id"] = preview_task_id
    if mode == "refine":
        body["enable_pbr"] = cfg["meshy"].get("enable_pbr", True)
    return _post(cfg, api_key, "/openapi/v2/text-to-3d", body)


def run_text_to_3d(cfg: dict, api_key: str, job) -> dict:
    """Submit preview -> refine and return the refined task data.

    The preview image (thumbnail) is saved as `source_image.png` for the VLM.
    """
    prompt = cfg.get("final_prompt") or cfg.get("prompt")
    preview_id = submit_text_to_3d(cfg, api_key, "preview", prompt=prompt)
    preview_data = poll(cfg, api_key, f"/openapi/v2/text-to-3d/{preview_id}")
    thumb = preview_data.get("thumbnail_url")
    if thumb:
        download(thumb, job / "source_image.png")
    refine_id = submit_text_to_3d(cfg, api_key, "refine", preview_task_id=preview_id)
    data = poll(cfg, api_key, f"/openapi/v2/text-to-3d/{refine_id}")
    data["task_id"] = refine_id
    data["preview_task_id"] = preview_id
    return data


# ── Shared downloader ──


def archive_results(job, data: dict) -> dict:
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

    return {
        "task_id": data.get("task_id", ""),
        "preview_task_id": data.get("preview_task_id"),
        "source_image_task_id": data.get("source_image_task_id"),
        "model_urls": urls,
        "artifacts": {"glb": str(glb_path), "obj": str(obj_path) if obj_path else None},
        "textures": texture_paths,
        "thumbnail_url": data.get("thumbnail_url"),
        "consumed_credits": data.get("consumed_credits"),
    }


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    api_key = get_env("MESHY_API_KEY")
    if not api_key:
        fail("meshy", "MESHY_API_KEY is not configured")
    start = time.monotonic()

    source_mode = cfg.get("source_mode", "zimage")
    if source_mode == "meshy-multiview":
        data = run_multi_image_to_3d(cfg, api_key, job)
    elif source_mode == "meshy-text":
        data = run_text_to_3d(cfg, api_key, job)
    else:
        image_path = job / "source_image.png"
        if not image_path.exists():
            fail("meshy", "source_image.png not found (run zimage first)")
        task_id = submit_image_to_3d(cfg, api_key, data_uri_for(image_path))
        data = poll_image_to_3d(cfg, api_key, task_id)
        data["task_id"] = task_id

    archived = archive_results(job, data)
    succeed(
        "meshy",
        {
            **archived,
            "source_mode": source_mode,
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
