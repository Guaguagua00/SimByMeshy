from unittest.mock import Mock

import pytest

from scripts.pipeline import meshy, meshy_multiview


def _cfg() -> dict:
    return {"meshy": {"base_url": "https://api.meshy.example"}}


def test_post_does_not_retry_ambiguous_task_creation(monkeypatch: pytest.MonkeyPatch) -> None:
    request = Mock(return_value=b'{"result":"task-123"}')
    monkeypatch.setattr(meshy_multiview, "http_request", request)

    assert meshy_multiview._post(_cfg(), "secret", "/tasks", {"prompt": "cup"}) == "task-123"
    assert request.call_args.kwargs["retries"] == 1


def test_poll_survives_transient_network_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    request = Mock(
        side_effect=[
            RuntimeError("temporary TLS EOF"),
            b'{"status":"IN_PROGRESS"}',
            b'{"status":"SUCCEEDED","image_urls":["https://example/image.png"]}',
        ]
    )
    monkeypatch.setattr(meshy_multiview, "http_request", request)
    monkeypatch.setattr(meshy_multiview.time, "sleep", lambda _seconds: None)

    result = meshy_multiview._poll(_cfg(), "secret", "task-123")

    assert result["status"] == "SUCCEEDED"
    assert request.call_count == 3


def test_meshy_checkpoint_round_trip(tmp_path) -> None:
    meshy.write_task_checkpoint(
        tmp_path,
        "multi-image-to-3d",
        "model-task-123",
        source_image_task_id="image-task-456",
    )

    checkpoint = meshy.read_task_checkpoint(tmp_path, "multi-image-to-3d")

    assert checkpoint is not None
    assert checkpoint["task_id"] == "model-task-123"
    assert checkpoint["source_image_task_id"] == "image-task-456"
    assert meshy.read_task_checkpoint(tmp_path, "image-to-3d") is None
