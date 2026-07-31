"""Stage: generate the source image with ModelScope Z-Image (async task protocol).

Writes `source_image.png` and `zimage.json` into the job dir.
"""
from __future__ import annotations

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

POLL_INTERVAL_S = 3.0
MAX_POLL_S = 300.0


def submit_generation(cfg: dict, api_key: str, final_prompt: str) -> str:
    base = cfg["modscope"]["base_url"]
    model = cfg["modscope"]["z_image_model"]
    url = f"{base}/v1/images/generations"
    headers = {"Authorization": f"Bearer {api_key}"}
    body = {
        "model": model,
        "prompt": final_prompt,
        "negative_prompt": "blurry, low quality, watermark, text, multiple objects, cluttered background",
    }
    resp = http_request("POST", url, headers=headers, body=body, timeout=120.0)
    data = json_parse(resp)
    task_id = data.get("task_id")
    if not task_id:
        fail("zimage", f"no task_id in response: {data}")
    return task_id


def json_parse(resp: bytes) -> dict:
    import json

    return json.loads(resp.decode("utf-8"))


def wait_for_result(cfg: dict, api_key: str, task_id: str) -> list[str]:
    base = cfg["modscope"]["base_url"]
    url = f"{base}/v1/tasks/{task_id}"
    headers = {"Authorization": f"Bearer {api_key}", "X-ModelScope-Task-Type": "image_generation"}
    start = time.monotonic()
    while time.monotonic() - start < MAX_POLL_S:
        resp = http_request("GET", url, headers=headers, timeout=60.0)
        data = json_parse(resp)
        status = data.get("task_status")
        if status == "SUCCEED":
            images = data.get("output_images") or []
            if images:
                return images
            fail("zimage", f"task succeeded but output_images empty: {data}")
        elif status in ("FAILED", "CANCELED", "CANCELED"):
            fail("zimage", f"generation {status}: {data}")
        time.sleep(POLL_INTERVAL_S)
    fail("zimage", f"generation timed out after {MAX_POLL_S}s")


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    api_key = get_env("MODELSCOPE_API_KEY")
    if not api_key:
        fail("zimage", "MODELSCOPE_API_KEY is not configured")
    final_prompt = cfg["final_prompt"]
    start = time.monotonic()
    task_id = submit_generation(cfg, api_key, final_prompt)
    images = wait_for_result(cfg, api_key, task_id)
    image_path = job / "source_image.png"
    download(images[0], image_path)
    succeed(
        "zimage",
        {
            "image_path": str(image_path),
            "provider_task_id": task_id,
            "model": cfg["modscope"]["z_image_model"],
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
