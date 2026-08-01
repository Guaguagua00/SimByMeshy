"""Shared helpers for the live pipeline stages.

Each stage is a CLI: `python -m pipeline.<stage> <job_dir>`.
The orchestrator writes `<job_dir>/stage_config.json` with non-secret settings and
passes secrets via environment variables. A stage reads the outputs of prior stages
from `<job_dir>/<stage>.json` and writes `<job_dir>/<stage>.json` plus artifacts.
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def load_env(env_path: Path | None = None) -> dict[str, str]:
    """Minimal .env loader (no dependency on python-dotenv)."""
    path = env_path or PROJECT_ROOT / ".env"
    result: dict[str, str] = {}
    if not path.exists():
        return result
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        result[key.strip()] = value.strip()
    return result


def get_env(name: str, default: str = "") -> str:
    """Read from process env first, then .env."""
    val = os.environ.get(name)
    if val:
        return val
    return load_env().get(name, default)


def job_dir() -> Path:
    if len(sys.argv) < 2:
        raise SystemExit("usage: python -m pipeline.<stage> <job_dir>")
    return Path(sys.argv[1]).resolve()


def read_json(path: Path) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def stage_config(job: Path) -> dict:
    return read_json(job / "stage_config.json")


def stage_output(job: Path, stage: str) -> dict:
    return read_json(job / f"{stage}.json")


def write_output(job: Path, stage: str, data: dict) -> None:
    write_json(job / f"{stage}.json", data)


def http_request(
    method: str,
    url: str,
    headers: dict | None = None,
    body: dict | None = None,
    timeout: float = 60.0,
    retries: int = 3,
    backoff: float = 2.0,
) -> bytes:
    """HTTP helper with exponential backoff for transient failures."""
    last_err: Exception | None = None
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(retries):
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Connection", "close")
        req.add_header("User-Agent", "SimByMeshy/0.1")
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        if data is not None and "Content-Type" not in req.headers:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", "replace")[:500]
            # 4xx are not transient
            if 400 <= e.code < 500:
                raise RuntimeError(f"HTTP {e.code}: {err_body}") from e
            last_err = RuntimeError(f"HTTP {e.code}: {err_body}")
        except (urllib.error.URLError, TimeoutError) as e:
            last_err = e
        if attempt < retries - 1:
            time.sleep(backoff * (2**attempt))
    raise RuntimeError(f"request failed after {retries} retries: {last_err}")


def download(url: str, dest: Path, timeout: float = 300.0) -> Path:
    """Download a file, creating parent dirs. Returns the local path."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        with open(tmp, "wb") as f:
            while True:
                chunk = resp.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
    os.replace(tmp, dest)
    return dest


def fail(stage: str, message: str, extra: dict | None = None) -> None:
    out = {"stage": stage, "ok": False, "error": message}
    if extra:
        out.update(extra)
    write_json(job_dir() / f"{stage}.json", out)
    print(f"[{stage}] FAILED: {message}", file=sys.stderr)
    sys.exit(1)


def succeed(stage: str, data: dict) -> dict:
    data = {"stage": stage, "ok": True, **data}
    write_output(job_dir(), stage, data)
    return data
