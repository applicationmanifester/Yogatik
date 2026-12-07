"""Offline verification of comfy_client.py video-collaboration surface.

Mocks urllib.request.urlopen so no real ComfyUI server is required. Exercises:
  post / history / wait_for_completion / wait_for_completion_ws fallback
  get_image / get_video / download_artifact / get_outputs
  generate_video (end-to-end) / interrupt / queue_remaining / ping / first_output_file
"""
from __future__ import annotations

import json
from pathlib import Path
from unittest import mock

import urllib.request

import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from comfy_client import ComfyClient  # noqa: E402


class FakeResp:
    def __init__(self, payload, status: int = 200):
        self._payload = payload
        self.status = status

    def read(self):
        if isinstance(self._payload, (bytes, bytearray)):
            return bytes(self._payload)
        return json.dumps(self._payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def build_client(sequence):
    """sequence: list of (method, path, payload_or_None) -> response dict."""
    calls = []

    def opener(req, *a, **k):
        calls.append((req.method, req.full_url, req.data))
        # match by path prefix in order consumed
        idx = len(calls) - 1
        if idx >= len(sequence):
            raise AssertionError(f"unexpected request {req.full_url}")
        _m, path, payload = sequence[idx]
        if path not in req.full_url:
            raise AssertionError(f"expected path {path}, got {req.full_url}")
        if payload is not None and req.data:
            got = json.loads(req.data)
            if got != payload:
                raise AssertionError(f"payload mismatch\n exp={payload}\n got={got}")
        return FakeResp(sequence[idx][3] if len(sequence[idx]) == 4 else {})

    # allow tuple of 4 (method,path,payload,response) or 3 with default {}
    norm = []
    for item in sequence:
        if len(item) == 3:
            norm.append((*item, {}))
        else:
            norm.append(item)

    def opener2(req, *a, **k):
        calls.append((req.method, req.full_url, req.data))
        idx = len(calls) - 1
        if idx >= len(norm):
            raise AssertionError(f"unexpected request {req.full_url}")
        _m, path, payload, resp = norm[idx]
        if path not in req.full_url:
            raise AssertionError(f"expected path {path}, got {req.full_url}")
        if payload is not None and req.data:
            got = json.loads(req.data)
            assert got == payload, f"payload mismatch\nexp={payload}\ngot={got}"
        return FakeResp(resp)

    return opener2


HISTORY_WITH_VIDEO = {
    "p1": {
        "prompt": {},
        "outputs": {
            "3": {
                "videos": [
                    {"filename": "video_0001.mp4", "subfolder": "", "type": "output"}
                ],
                "images": [],
            },
            "status": {"completed": True, "failed": False},
        },
    }
}

HISTORY_PENDING = {
    "p1": {
        "prompt": {},
        "outputs": {"3": {"images": []}},
        "status": {"completed": False, "failed": False},
    }
}


def test_post_history_wait_completion_first_output():
    seq = [
        ("POST", "/prompt", {"prompt": {"1": {}}, "client_id": "yogatik-movie-studio"}, {"prompt_id": "p1"}),
        ("GET", "/history/p1", None, HISTORY_WITH_VIDEO),
        ("GET", "/history/p1", None, HISTORY_WITH_VIDEO),
    ]
    with mock.patch.object(urllib.request, "urlopen", build_client(seq)):
        c = ComfyClient(timeout=5)
        pid = c.post({"1": {}})
        assert pid == "p1", pid
        hist = c.history("p1")
        assert hist["p1"]["outputs"]["3"]["videos"][0]["filename"] == "video_0001.mp4"
        completed = c.wait_for_completion("p1", timeout=5)
        assert completed["p1"]["outputs"]["status"]["completed"] is True
        name = c.first_output_file(completed, "p1")
        assert name == "video_0001.mp4", name
    print("PASS test_post_history_wait_completion_first_output")


def test_get_outputs_structure():
    vids, imgs = ComfyClient.get_outputs(HISTORY_WITH_VIDEO, "p1").values()
    assert len(vids) == 1 and vids[0]["filename"] == "video_0001.mp4"
    assert imgs == []
    print("PASS test_get_outputs_structure")


def test_get_video_and_download_artifact(tmp_path=None):
    seq = [
        ("GET", "/view?filename=video_0001.mp4&type=output", None, b"FAKEVIDEOBYTES"),
        ("GET", "/view?filename=video_0001.mp4&type=output", None, b"FAKEVIDEOBYTES"),
    ]
    with mock.patch.object(urllib.request, "urlopen", build_client(seq)):
        c = ComfyClient(timeout=5)
        data = c.get_video("video_0001.mp4")
        assert data == b"FAKEVIDEOBYTES", data
        dest = c.download_artifact("video_0001.mp4", tmp_path or "/tmp/yogatik_vid_test")
        assert Path(dest).read_bytes() == b"FAKEVIDEOBYTES"
    print("PASS test_get_video_and_download_artifact")


def test_generate_video_end_to_end(tmp_path=None):
    seq = [
        ("POST", "/prompt", {"prompt": {"1": {}}, "client_id": "yogatik-movie-studio"}, {"prompt_id": "p1"}),
        ("GET", "/history/p1", None, HISTORY_WITH_VIDEO),
        ("GET", "/view?filename=video_0001.mp4&type=output", None, b"VIDEOFRAMES"),
    ]
    out_dir = tmp_path or "/tmp/yogatik_gen_test"
    with mock.patch.object(urllib.request, "urlopen", build_client(seq)):
        c = ComfyClient(timeout=5)
        saved, pid, hist = c.generate_video({"1": {}}, out_dir)
        assert pid == "p1"
        assert len(saved) == 1
        assert Path(saved[0]).read_bytes() == b"VIDEOFRAMES"
        assert hist["p1"]["outputs"]["status"]["completed"] is True
    print("PASS test_generate_video_end_to_end")


def test_interrupt_queue_remaining_ping():
    seq = [
        ("POST", "/interrupt", {}, {}),
        ("GET", "/queue", None, {"queue_running": [1], "queue_pending": [2]}),
        ("GET", "/", None, {}),
    ]
    with mock.patch.object(urllib.request, "urlopen", build_client(seq)):
        c = ComfyClient(timeout=5)
        c.interrupt()
        assert c.queue_remaining() == 2
        assert c.ping() is True
    print("PASS test_interrupt_queue_remaining_ping")


def test_wait_for_completion_ws_falls_back_to_http():
    """No websocket-client installed -> should fall back to HTTP polling."""
    import builtins

    orig_import = builtins.__import__

    def fake_import(name, *a, **k):
        if name == "websocket":
            raise ImportError("no websocket-client")
        return orig_import(name, *a, **k)

    seq = [
        ("GET", "/history/p1", None, HISTORY_WITH_VIDEO),
        ("GET", "/history/p1", None, HISTORY_WITH_VIDEO),
    ]
    with mock.patch.object(urllib.request, "urlopen", build_client(seq)), mock.patch.object(
        builtins, "__import__", fake_import
    ):
        c = ComfyClient(timeout=5)
        hist = c.wait_for_completion_ws("p1", timeout=5)
        assert hist["p1"]["outputs"]["status"]["completed"] is True
    print("PASS test_wait_for_completion_ws_falls_back_to_http")


if __name__ == "__main__":
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        test_post_history_wait_completion_first_output()
        test_get_outputs_structure()
        test_get_video_and_download_artifact(td)
        test_generate_video_end_to_end(td)
        test_interrupt_queue_remaining_ping()
        test_wait_for_completion_ws_falls_back_to_http()
    print("\nALL TESTS PASSED")
