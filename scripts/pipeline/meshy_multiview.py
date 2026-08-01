"""Generate a native Meshy multi-view image task for Multi-Image-to-3D.

The completed Text-to-Image task id is passed directly to Meshy's
Multi-Image-to-3D endpoint. Images are also archived locally for provenance and
the first image is exposed as ``source_image.png`` for the downstream VLM.
"""
from __future__ import annotations

import json
import sys
import time

from .common import download, fail, get_env, http_request, job_dir, stage_config, succeed

POLL_INTERVAL_S = 3.0
MAX_POLL_S = 300.0


def _json(resp: bytes) -> dict:
    return json.loads(resp.decode("utf-8"))


def _post(cfg: dict, api_key: str, path: str, body: dict) -> str:
    url = f'{cfg["meshy"]["base_url"]}{path}'
    data = _json(http_request(
        "POST",
        url,
        headers={"Authorization": f"Bearer {api_key}"},
        body=body,
        timeout=120.0,
        # Meshy does not document an idempotency key for this endpoint. Retrying
        # an ambiguous POST can create and charge for duplicate tasks.
        retries=1,
    ))
    task_id = data.get("result")
    if not task_id:
        fail("meshy_multiview", f"no task id in response: {data}")
    return task_id


def _poll(cfg: dict, api_key: str, task_id: str) -> dict:
    url = f'{cfg["meshy"]["base_url"]}/openapi/v1/text-to-image/{task_id}'
    headers = {"Authorization": f"Bearer {api_key}"}
    start = time.monotonic()
    last_network_error: Exception | None = None
    while time.monotonic() - start < MAX_POLL_S:
        try:
            data = _json(http_request("GET", url, headers=headers, timeout=60.0))
            last_network_error = None
        except RuntimeError as exc:
            # A created Meshy task continues remotely when a poll request drops.
            # Keep polling until the stage deadline instead of failing the job.
            last_network_error = exc
            print(f"[meshy_multiview] transient polling error: {exc}", file=sys.stderr)
            time.sleep(POLL_INTERVAL_S)
            continue
        status = data.get("status")
        if status == "SUCCEEDED":
            return data
        if status in ("FAILED", "CANCELED"):
            fail("meshy_multiview", f"Meshy image task {status}: {data.get('task_error')}")
        time.sleep(POLL_INTERVAL_S)
    detail = f"; last network error: {last_network_error}" if last_network_error else ""
    fail("meshy_multiview", f"generation timed out after {MAX_POLL_S}s{detail}")


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    api_key = get_env("MESHY_API_KEY")
    if not api_key:
        fail("meshy_multiview", "MESHY_API_KEY is not configured")

    start = time.monotonic()
    prompt = cfg.get("final_prompt") or cfg.get("prompt")
    task_id = _post(
        cfg,
        api_key,
        "/openapi/v1/text-to-image",
        {
            "ai_model": cfg["meshy"].get("image_model", "nano-banana-2"),
            "prompt": prompt,
            "generate_multi_view": True,
        },
    )
    # Persist the billable provider task immediately. If later polling or image
    # download fails, operators can recover the task instead of creating another.
    checkpoint = job / "meshy_multiview_task.json"
    checkpoint.write_text(
        json.dumps({"task_id": task_id, "created_at": time.time()}, indent=2),
        encoding="utf-8",
    )
    data = _poll(cfg, api_key, task_id)
    image_urls = data.get("image_urls") or []
    if not image_urls:
        fail("meshy_multiview", f"task succeeded but image_urls is empty: {data}")

    image_paths: list[str] = []
    for i, url in enumerate(image_urls[:4]):
        path = job / f"source_view_{i:02d}.png"
        download(url, path)
        image_paths.append(str(path))
    # Preserve the existing VLM contract without duplicating the network fetch.
    first = job / "source_image.png"
    first.write_bytes((job / "source_view_00.png").read_bytes())

    succeed(
        "meshy_multiview",
        {
            "task_id": task_id,
            "model": data.get("ai_model") or cfg["meshy"].get("image_model"),
            "image_urls": image_urls[:4],
            "image_paths": image_paths,
            "source_image": str(first),
            "consumed_credits": data.get("consumed_credits"),
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
