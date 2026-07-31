"""Stage: ModelScope Qwen-VL scale & material inference.

The VLM only selects from a fixed canonical material list and estimates the real
world dimensions with bounds and confidence. It never invents densities.
"""
from __future__ import annotations

import base64
import json
import mimetypes
import re
import time
from pathlib import Path

from .common import (
    fail,
    get_env,
    job_dir,
    stage_config,
    http_request,
    read_json,
    succeed,
)

# Category priors: typical real-world dimensions (meters) used as fallback when
# the VLM is low-confidence or fails. Keys are object categories.
CATEGORY_PRIORS: dict[str, dict] = {
    "mug": {"x": [0.07, 0.13], "y": [0.07, 0.13], "z": [0.08, 0.14], "confidence": 0.5},
    "cup": {"x": [0.07, 0.12], "y": [0.07, 0.12], "z": [0.07, 0.13], "confidence": 0.5},
    "bottle": {"x": [0.05, 0.10], "y": [0.05, 0.10], "z": [0.18, 0.35], "confidence": 0.5},
    "apple": {"x": [0.06, 0.10], "y": [0.06, 0.10], "z": [0.06, 0.10], "confidence": 0.5},
    "ball": {"x": [0.05, 0.12], "y": [0.05, 0.12], "z": [0.05, 0.12], "confidence": 0.5},
    "box": {"x": [0.08, 0.40], "y": [0.08, 0.40], "z": [0.05, 0.30], "confidence": 0.5},
    "chair": {"x": [0.35, 0.55], "y": [0.35, 0.55], "z": [0.80, 1.20], "confidence": 0.5},
    "table": {"x": [0.60, 1.40], "y": [0.60, 1.40], "z": [0.65, 0.85], "confidence": 0.5},
    "bowl": {"x": [0.10, 0.25], "y": [0.10, 0.25], "z": [0.05, 0.12], "confidence": 0.5},
    "plate": {"x": [0.20, 0.30], "y": [0.20, 0.30], "z": [0.01, 0.04], "confidence": 0.5},
}

SYSTEM_PROMPT = """You are a physics asset estimator for a simulation-ready asset pipeline. Given product photos of a single rigid everyday object, you must estimate its REAL-WORLD size and materials so a robot simulation can use it.

Rules:
- This is a real object, estimate its size in meters. A mug is ~0.10 m wide, a chair ~0.9 m tall, a bottle ~0.25 m tall, an apple ~0.08 m across.
- Return ONLY valid JSON matching this exact schema. No markdown, no commentary.
- "dimensions" x/y/z = width/depth/height in meters (point estimates). Provide min_m and max_m bounds you are confident the true size lies within, and a confidence 0..1.
- "materials" may contain 1..3 entries. Each material "canonical_material_id" MUST be chosen from the provided allowed_material_ids list. Never invent an id.
- "construction" is one of: solid, shell, coating. For hollow objects like mugs set construction shell and estimate thickness_m if observable.
- material fractions must sum to 1.0.
- "evidence" is a short list of visible cues you used.

Expected top-level JSON fields (do NOT wrap them in any container):
- "object_category": string
- "dimensions": {"x": number, "y": number, "z": number, "min_m": {"x": number, "y": number, "z": number}, "max_m": {"x": number, "y": number, "z": number}, "confidence": number}
- "materials": [{"region": string, "canonical_material_id": string, "fraction": number, "construction": "solid|shell|coating", "estimated_thickness_m": number|null, "visible_evidence": [string], "confidence": number}]
- "warnings": [string]
Output ONLY that JSON object, nothing else."""


def build_user_prompt(cfg: dict, bbox_stats: dict) -> str:
    allowed = ", ".join(f'"{m["id"]}"' for m in cfg.get("materials", []))
    names = ", ".join(f"{m['id']} ({m['name']})" for m in cfg.get("materials", []))
    return (
        f'The object is described by the user as: "{cfg.get("prompt", "")}".\n'
        f'The object name is: "{cfg.get("object_name", "")}".\n'
        "Image 1 is the original generated product photo. Image 2 is a contact sheet of "
        "standardized multi-view renders of the reconstructed 3D model.\n"
        "The 3D model is in arbitrary units, so the real size must be estimated from "
        "the object category and its appearance. Examples of typical real sizes: "
        "mug ~0.10 m wide, apple ~0.08 m, bottle ~0.25 m tall, chair ~0.90 m tall, "
        "shipping box ~0.40 m, plate ~0.25 m, pen ~0.15 m.\n"
        "Estimate the REAL size in meters and choose materials.\n"
        f"Allowed canonical material ids: [{allowed}]. Available materials: {names}.\n"
        "Return the JSON object only."
    )


def img_to_data_uri(path: Path, max_side: int = 768) -> str:
    from PIL import Image

    img = Image.open(path)
    img.thumbnail((max_side, max_side))
    buf = []
    img.save(buf := __import__("io").BytesIO(), format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode()
    return f"data:image/png;base64,{b64}"


def call_vlm(cfg: dict, api_key: str, images: list[str], prompt: str) -> str:
    base = cfg["modscope"]["base_url"]
    model = cfg["modscope"]["qwen_vl_model"]
    url = f"{base}/v1/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}"}
    content: list[dict] = [{"type": "text", "text": prompt}]
    for uri in images:
        content.append({"type": "image_url", "image_url": {"url": uri}})
    body = {
        "model": model,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": content},
        ],
        "max_tokens": 2000,
        "temperature": 0.2,
    }
    resp = http_request("POST", url, headers=headers, body=body, timeout=300.0, retries=2)
    data = json.loads(resp.decode("utf-8"))
    return data["choices"][0]["message"]["content"]


def parse_json_output(text: str) -> dict:
    text = text.strip()
    # strip code fences
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.MULTILINE)
    # find first { ... } block
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1:
        raise ValueError(f"no JSON object in VLM output: {text[:300]}")
    return json.loads(text[start : end + 1])


def sanitize_output(raw: dict, cfg: dict) -> dict:
    # Defensively unwrap a {"schema": {...}} or nested wrapper if the VLM adds one
    for key in ("schema", "result", "output"):
        if isinstance(raw.get(key), dict):
            raw = raw[key]
            break
    allowed_ids = {m["id"] for m in cfg.get("materials", [])}
    materials = []
    for m in (raw.get("materials") or [])[:3]:
        mid = m.get("canonical_material_id")
        if mid not in allowed_ids:
            continue
        frac = float(m.get("fraction") or 0)
        mat = {
            "region": str(m.get("region") or "whole object"),
            "canonical_material_id": mid,
            "fraction": max(0.0, min(1.0, frac)),
            "construction": m.get("construction") if m.get("construction") in ("solid", "shell", "coating") else "solid",
            "estimated_thickness_m": m.get("estimated_thickness_m"),
            "visible_evidence": m.get("visible_evidence") or [],
            "confidence": max(0.0, min(1.0, float(m.get("confidence") or 0.5))),
        }
        materials.append(mat)
    if not materials:
        materials = [{
            "region": "whole object",
            "canonical_material_id": cfg["materials"][0]["id"],
            "fraction": 1.0,
            "construction": "solid",
            "estimated_thickness_m": None,
            "visible_evidence": ["fallback: no confident material prediction"],
            "confidence": 0.1,
        }]
    total = sum(m["fraction"] for m in materials) or 1.0
    for m in materials:
        m["fraction"] = round(m["fraction"] / total, 4)

    d = raw.get("dimensions") or {}
    def _pos(v):
        return max(0.001, float(v))
    dims = {
        "x": _pos(d.get("x", 0.1)),
        "y": _pos(d.get("y", 0.1)),
        "z": _pos(d.get("z", 0.1)),
    }
    mn = d.get("min_m") or {}
    mx = d.get("max_m") or {}
    dims["min_m"] = {k: _pos(mn.get(k, dims[k] * 0.8)) for k in ("x", "y", "z")}
    dims["max_m"] = {k: _pos(mx.get(k, dims[k] * 1.2)) for k in ("x", "y", "z")}
    # ensure min <= point <= max
    for k in ("x", "y", "z"):
        lo, hi = dims["min_m"][k], dims["max_m"][k]
        if lo > hi:
            dims["min_m"][k], dims["max_m"][k] = hi, lo
        dims[k] = max(lo, min(hi, dims[k]))
    dims["confidence"] = max(0.0, min(1.0, float(d.get("confidence") or 0.5)))

    return {
        "object_category": str(raw.get("object_category") or "object").lower(),
        "dimensions": dims,
        "materials": materials,
        "evidence": raw.get("evidence") or [],
        "warnings": raw.get("warnings") or [],
    }


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    api_key = get_env("MODELSCOPE_API_KEY")
    if not api_key:
        fail("infer", "MODELSCOPE_API_KEY is not configured")
    render = read_json(job / "render.json")
    normalize = read_json(job / "normalize.json")
    source = job / "source_image.png"
    if not source.exists():
        fail("infer", "source_image.png not found")
    sheet = Path(render["contact_sheet"])
    if not sheet.exists():
        fail("infer", f"contact sheet not found: {sheet}")

    start = time.monotonic()
    images = [img_to_data_uri(source), img_to_data_uri(sheet)]
    prompt = build_user_prompt(cfg, normalize)

    last_err = None
    for attempt in range(2):
        try:
            text = call_vlm(cfg, api_key, images, prompt)
            raw = parse_json_output(text)
            result = sanitize_output(raw, cfg)
            break
        except Exception as e:  # noqa: BLE001
            last_err = e
            result = None
            time.sleep(2)
    if result is None:
        raise SystemExit(f"VLM inference failed after retries: {last_err}")

    # Fallback to category prior on low confidence
    prior = CATEGORY_PRIORS.get(result["object_category"])
    if result["dimensions"]["confidence"] < 0.45 and prior:
        dims = result["dimensions"]
        for k in ("x", "y", "z"):
            lo, hi = prior[k]
            dims[k] = (lo + hi) / 2
            dims["min_m"][k], dims["max_m"][k] = lo, hi
        dims["confidence"] = prior["confidence"]
        result["warnings"].append("VLM scale low confidence; fell back to category prior")

    succeed(
        "infer",
        {
            "object_category": result["object_category"],
            "dimensions_m": {k: result["dimensions"][k] for k in ("x", "y", "z")},
            "dimension_range_m": {
                "min_m": result["dimensions"]["min_m"],
                "max_m": result["dimensions"]["max_m"],
            },
            "scale_confidence": result["dimensions"]["confidence"],
            "materials": result["materials"],
            "evidence": result["evidence"],
            "warnings": result["warnings"],
            "model": cfg["modscope"]["qwen_vl_model"],
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
