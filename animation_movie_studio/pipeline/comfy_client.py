"""
animation-movie-studio / pipeline / comfy_client.py

ComfyUI collaboration client for the Yogatik animation pipeline.
Wraps prompt submission, completion waiting (HTTP poll + optional WebSocket),
and artifact retrieval (images AND videos) so the shot generator stays
decoupled from ComfyUI's raw API shape.

Video collaboration surface added on top of the original REST client:
  - wait_for_completion_ws(...)   real-time WebSocket execution tracking
  - get_video(...)                download raw video bytes from /view
  - download_artifact(...)        save any produced artifact to disk -> Path
  - get_outputs(...)              structured extraction of videos/images
  - generate_video(...)           queue -> wait -> download -> list[Path]
  - interrupt()                   abort a running/in-flight execution
  - queue_remaining()             number of prompts waiting/running
  - clear_queue()                 clear the ComfyUI queue
  - ping()                        reachability check

All original methods are preserved unchanged for backward compatibility.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any


class ComfyClient:
    """
    Minimal ComfyUI client with first-class video support.

    Assumes ComfyUI is running locally (default 127.0.0.1:8188) and reachable
    via HTTP/WebSocket.

    Original REST methods:
      - post(prompt)                    -> prompt_id
      - history(prompt_id)              -> dict of outputs
      - wait_for_completion(...)        -> history dict (HTTP poll)
      - get_image(...)                  -> bytes

    Video collaboration methods:
      - wait_for_completion_ws(...)     -> history dict (WebSocket real-time)
      - get_video(...)                  -> bytes
      - download_artifact(...)          -> Path (saved artifact)
      - get_outputs(history, prompt_id) -> {"videos": [...], "images": [...]}
      - generate_video(workflow, out)   -> ([saved video Paths], prompt_id, history)
      - interrupt()                     -> None
      - queue_remaining()               -> int
      - clear_queue()                   -> None
      - ping()                          -> bool
    """

    def __init__(self, base_url: str = "http://127.0.0.1:8188", timeout: int = 300):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.client_id = "yogatik-movie-studio"

    # ── low-level request helpers ────────────────────────────────────────

    def _ws_base_url(self) -> str:
        """Convert the HTTP base URL into a WebSocket base URL."""
        return (
            self.base_url.replace("https://", "wss://")
            .replace("http://", "ws://")
        )

    def _open(self, req: urllib.request.Request):
        """Open a request, bypassing system HTTP proxies for loopback addresses unless urlopen is mocked."""
        urlopen_fn = urllib.request.urlopen
        if getattr(urlopen_fn, "__module__", "") != "urllib.request":
            return urlopen_fn(req, timeout=self.timeout)
        host = urllib.parse.urlparse(req.full_url).hostname or ""
        if host in ("127.0.0.1", "localhost", "::1"):
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            return opener.open(req, timeout=self.timeout)
        return urlopen_fn(req, timeout=self.timeout)

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self._open(req) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def _get(self, path: str) -> dict[str, Any]:
        req = urllib.request.Request(f"{self.base_url}{path}", method="GET")
        with self._open(req) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def _get_bytes(self, path: str) -> bytes:
        req = urllib.request.Request(f"{self.base_url}{path}", method="GET")
        with self._open(req) as resp:
            return resp.read()

    # ── reachability / queue control ─────────────────────────────────────

    def ping(self) -> bool:
        """Return True if ComfyUI answers on its root or system_stats endpoint."""
        for endpoint in ("/system_stats", "/"):
            try:
                self._get(endpoint)
                return True
            except Exception:
                continue
        return False

    def object_info(self) -> dict[str, Any]:
        """Fetch ComfyUI node/model inventory."""
        return self._get("/object_info")

    def system_stats(self) -> dict[str, Any]:
        """Fetch ComfyUI runtime and GPU stats."""
        return self._get("/system_stats")

    def upload_image(
        self,
        image_path: str | Path,
        subfolder: str = "",
        overwrite: bool = True,
    ) -> str:
        """Upload a reference image to ComfyUI's input directory; returns stored filename."""
        p = Path(image_path)
        raw = p.read_bytes()
        ext = p.suffix.lower()
        mime = "image/jpeg" if ext in (".jpg", ".jpeg") else "image/webp" if ext == ".webp" else "image/png"
        boundary = f"----yogatik{int(time.time() * 1000)}"
        parts: list[bytes] = []
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="image"; filename="{p.name}"\r\n'
            f"Content-Type: {mime}\r\n\r\n".encode("utf-8")
        )
        parts.append(raw)
        parts.append(b"\r\n")
        if subfolder:
            parts.append(
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="subfolder"\r\n\r\n{subfolder}\r\n'.encode("utf-8")
            )
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="overwrite"\r\n\r\n{"true" if overwrite else "false"}\r\n'.encode("utf-8")
        )
        parts.append(f"--{boundary}--\r\n".encode("utf-8"))
        body = b"".join(parts)
        req = urllib.request.Request(
            f"{self.base_url}/upload/image",
            data=body,
            headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "Content-Length": str(len(body)),
            },
            method="POST",
        )
        with self._open(req) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
        name = parsed.get("name")
        if not name:
            raise RuntimeError(f"ComfyUI /upload/image did not return a filename: {parsed}")
        return str(name)

    def interrupt(self) -> None:
        """Abort the currently running/prompted execution in ComfyUI."""
        self._post("/interrupt", {})

    def queue_remaining(self) -> int:
        """Number of prompts waiting/running in the ComfyUI queue."""
        try:
            data = self._get("/queue")
            running = len(data.get("queue_running", []) or [])
            pending = len(data.get("queue_pending", []) or [])
            return running + pending
        except Exception:
            return -1

    def clear_queue(self) -> None:
        """Clear the ComfyUI queue (cancels pending prompts)."""
        self._post("/queue", {})

    # ── prompt / history ─────────────────────────────────────────────────

    def post(self, prompt: dict[str, Any], retries: int = 2) -> str:
        """Submit a ComfyUI workflow prompt with transient retry; returns prompt_id."""
        last_exc: Exception | None = None
        for attempt in range(max(1, retries + 1)):
            try:
                result = self._post(
                    "/prompt",
                    {"prompt": prompt, "client_id": self.client_id},
                )
                return str(result["prompt_id"])
            except urllib.error.HTTPError as exc:
                # 4xx graph validation errors are non-retryable
                if 400 <= exc.code < 500:
                    raise
                last_exc = exc
            except Exception as exc:
                last_exc = exc
            if attempt < retries:
                time.sleep(min(2.0 ** attempt, 4.0))
        raise RuntimeError(f"ComfyUI prompt submission failed after {retries + 1} attempts: {last_exc}")

    def history(self, prompt_id: str) -> dict[str, Any]:
        """Fetch execution history for a prompt_id."""
        return self._get(f"/history/{prompt_id}")

    def wait_for_completion(self, prompt_id: str, timeout: int | None = None) -> dict[str, Any]:
        """Poll history until the prompt finishes or errors (HTTP fallback)."""
        deadline = time.time() + (timeout or self.timeout)
        while time.time() < deadline:
            try:
                hist = self.history(prompt_id)
            except Exception:
                time.sleep(2.0)
                continue
            entry = hist.get(prompt_id, {})
            outputs = entry.get("outputs", {})
            top_status = entry.get("status", {}) if isinstance(entry.get("status"), dict) else {}
            out_status = outputs.get("status", {}) if isinstance(outputs.get("status"), dict) else {}
            status_str = str(top_status.get("status_str") or out_status.get("status_str") or "").lower()
            if status_str == "error" or top_status.get("failed") or out_status.get("failed"):
                raise RuntimeError(f"ComfyUI prompt {prompt_id} failed: {top_status or out_status}")
            if (
                top_status.get("completed")
                or out_status.get("completed")
                or status_str == "success"
            ):
                return hist
            time.sleep(2.0)
        raise TimeoutError(
            f"ComfyUI prompt {prompt_id} did not complete within {timeout or self.timeout}s"
        )

    def wait_for_completion_ws(
        self, prompt_id: str, timeout: int | None = None
    ) -> dict[str, Any]:
        """
        Wait for completion via ComfyUI's WebSocket for real-time tracking.

        Falls back to HTTP polling if the ``websocket-client`` package is not
        installed or the socket cannot be opened.
        """
        try:
            import websocket  # type: ignore
        except ImportError:
            return self.wait_for_completion(prompt_id, timeout)

        ws_url = f"{self._ws_base_url()}/ws?clientId={self.client_id}"
        deadline = time.time() + (timeout or self.timeout)

        try:
            ws = websocket.create_connection(ws_url, timeout=10)
            ws.settimeout(5.0)
        except Exception:
            # Socket unavailable — fall back to HTTP polling.
            return self.wait_for_completion(prompt_id, timeout)

        try:
            while time.time() < deadline:
                try:
                    raw = ws.recv()
                except websocket.WebSocketTimeoutException:
                    continue
                except Exception:
                    break

                try:
                    msg = json.loads(raw)
                except Exception:
                    continue

                mtype = msg.get("type")
                data = msg.get("data", {}) or {}

                # ComfyUI signals execution success/failure per prompt_id.
                if mtype in ("execution_success", "execution_failed") and str(
                    data.get("prompt_id")
                ) == str(prompt_id):
                    if mtype == "execution_failed":
                        raise RuntimeError(
                            f"ComfyUI prompt {prompt_id} failed during execution: {data}"
                        )
                    return self.history(prompt_id)

            # Socket idle past deadline — fall back to HTTP polling for the remainder.
            remaining = max(0, int(deadline - time.time()))
            return self.wait_for_completion(prompt_id, remaining)
        finally:
            try:
                ws.close()
            except Exception:
                pass

    # ── artifact retrieval ───────────────────────────────────────────────

    def get_image(
        self, filename: str, subfolder: str = "", type_: str = "output"
    ) -> bytes:
        """Download an image/video file produced by ComfyUI (/view endpoint)."""
        params = f"?filename={urllib.parse.quote(filename)}"
        if subfolder:
            params += f"&subfolder={urllib.parse.quote(subfolder)}"
        if type_:
            params += f"&type={urllib.parse.quote(type_)}"
        return self._get_bytes(f"/view{params}")

    def get_video(
        self, filename: str, subfolder: str = "", type_: str = "output"
    ) -> bytes:
        """Download a video file produced by ComfyUI (alias over /view)."""
        return self.get_image(filename, subfolder=subfolder, type_=type_)

    def download_artifact(
        self,
        filename: str,
        output_dir: str | Path,
        subfolder: str = "",
        type_: str = "output",
    ) -> Path:
        """Download an artifact and save it to ``output_dir``; returns the Path."""
        out_dir = Path(output_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        data = self.get_video(filename, subfolder=subfolder, type_=type_)
        dest = out_dir / Path(filename).name
        dest.write_bytes(data)
        return dest

    # ── structured output extraction ─────────────────────────────────────

    @staticmethod
    def get_outputs(
        history: dict[str, Any], prompt_id: str
    ) -> dict[str, list[dict[str, str]]]:
        """
        Extract structured video/image outputs from a history dict.

        Returns:
            {
              "videos": [{"filename":..., "subfolder":..., "type":...}, ...],
              "images": [{"filename":..., "subfolder":..., "type":...}, ...],
            }
        """
        outputs = history.get(prompt_id, {}).get("outputs", {})
        videos: list[dict[str, str]] = []
        images: list[dict[str, str]] = []
        for _node_id, node_out in outputs.items():
            if not isinstance(node_out, dict):
                continue
            for v in (node_out.get("videos", []) or []) + (node_out.get("gifs", []) or []):
                videos.append(
                    {
                        "filename": str(v.get("filename", "")),
                        "subfolder": str(v.get("subfolder", "")),
                        "type": str(v.get("type", "output")),
                    }
                )
            for im in node_out.get("images", []) or []:
                images.append(
                    {
                        "filename": str(im.get("filename", "")),
                        "subfolder": str(im.get("subfolder", "")),
                        "type": str(im.get("type", "output")),
                    }
                )
        return {"videos": videos, "images": images}

    # ── convenience: end-to-end video generation ─────────────────────────

    def generate_video(
        self,
        workflow: dict[str, Any],
        output_dir: str | Path,
        timeout: int | None = None,
        use_ws: bool = False,
    ) -> tuple[list[Path], str, dict[str, Any]]:
        """
        End-to-end helper: submit workflow -> wait -> download all videos.

        Returns:
            (saved_video_paths, prompt_id, history)

        Raises TimeoutError/RuntimeError on failure.
        """
        prompt_id = self.post(workflow)

        if use_ws:
            hist = self.wait_for_completion_ws(prompt_id, timeout)
        else:
            hist = self.wait_for_completion(prompt_id, timeout)

        outputs = self.get_outputs(hist, prompt_id)
        saved: list[Path] = []
        for vid in outputs["videos"]:
            saved.append(
                self.download_artifact(
                    vid["filename"],
                    output_dir,
                    subfolder=vid.get("subfolder", ""),
                    type_=vid.get("type", "output"),
                )
            )
        return saved, prompt_id, hist

    # ── convenience: first output filename (video or image) ──────────────

    def first_output_file(self, history: dict[str, Any], prompt_id: str) -> str | None:
        """Extract the first output filename from history (video or image)."""
        outputs = history.get(prompt_id, {}).get("outputs", {})
        for _node_id, node_out in outputs.items():
            if not isinstance(node_out, dict):
                continue
            for key in ("videos", "gifs", "images"):
                if key in node_out and node_out[key]:
                    for item in node_out[key]:
                        return str(item.get("filename"))
        return None

    # ── Wan 2.2 workflow builders ────────────────────────────────────────

    @staticmethod
    def build_wan_t2v_workflow(
        prompt: str,
        negative_prompt: str = "",
        duration: int = 5,
        resolution: str = "720P",
        ratio: str = "16:9",
        seed: int = 42,
        prompt_extend: bool = True,
        watermark: bool = False,
        filename_prefix: str = "yogatik_wan_t2v",
    ) -> dict[str, Any]:
        """
        Build a ComfyUI workflow using the Wan2TextToVideoApi node.

        This node handles Wan 2.2 T2V model loading internally via
        COMFY_DYNAMICCOMBO_V3 (model key: ``wan2.7-t2v``).

        Format notes for ComfyUI 0.47.x REST API:
          - COMFY_DYNAMICCOMBO_V3 values are passed as ``[key, {inner_inputs}]``
            where inner input values are themselves wrapped in single-element lists.
          - All scalar inputs must be wrapped in single-element lists.
        """
        return {
            "1": {
                "inputs": {
                    "model": [
                        "wan2.7-t2v",
                        {
                            "prompt": [prompt],
                            "negative_prompt": [negative_prompt],
                            "resolution": [resolution],
                            "ratio": [ratio],
                            "duration": [duration],
                        },
                    ],
                    "seed": [seed],
                    "prompt_extend": [prompt_extend],
                    "watermark": [watermark],
                },
                "class_type": "Wan2TextToVideoApi",
                "_meta": {"title": "Wan2 Text To Video"},
            },
            "2": {
                "inputs": {
                    "video": ["1", 0],
                    "filename_prefix": [filename_prefix],
                },
                "class_type": "SaveVideo",
                "_meta": {"title": "Save Video"},
            },
        }

    @staticmethod
    def build_wan_i2v_workflow(
        prompt: str,
        negative_prompt: str = "",
        first_frame_path: str | None = None,
        last_frame_path: str | None = None,
        duration: int = 5,
        resolution: str = "720P",
        seed: int = 42,
        prompt_extend: bool = True,
        watermark: bool = False,
        filename_prefix: str = "yogatik_wan_i2v",
    ) -> dict[str, Any]:
        """
        Build a ComfyUI workflow using the Wan2ImageToVideoApi node.

        Requires at least ``first_frame_path`` (uploaded to ComfyUI before use).
        The node handles Wan 2.2 I2V model loading internally via
        COMFY_DYNAMICCOMBO_V3 (model key: ``wan2.7-i2v``).
        """
        if not first_frame_path:
            raise ValueError("first_frame_path is required for Wan image-to-video")

        workflow: dict[str, Any] = {
            "1": {
                "inputs": {"image": [Path(first_frame_path).name]},
                "class_type": "LoadImage",
                "_meta": {"title": "Load First Frame"},
            },
            "2": {
                "inputs": {
                    "model": ["wan2.7-i2v", {}],
                    "prompt": [prompt],
                    "negative_prompt": [negative_prompt],
                    "resolution": [resolution],
                    "duration": [duration],
                    "first_frame": ["1", 0],
                    "seed": [seed],
                    "prompt_extend": [prompt_extend],
                    "watermark": [watermark],
                },
                "class_type": "Wan2ImageToVideoApi",
                "_meta": {"title": "Wan2 Image To Video"},
            },
            "3": {
                "inputs": {
                    "video": ["2", 0],
                    "filename_prefix": [filename_prefix],
                },
                "class_type": "SaveVideo",
                "_meta": {"title": "Save Video"},
            },
        }

        if last_frame_path:
            workflow["4"] = {
                "inputs": {"image": [Path(last_frame_path).name]},
                "class_type": "LoadImage",
                "_meta": {"title": "Load Last Frame"},
            }
            workflow["2"]["inputs"]["last_frame"] = ["4", 0]

        return workflow

    def generate_wan_video(
        self,
        prompt: str,
        output_dir: str | Path,
        mode: str = "t2v",
        negative_prompt: str = "",
        duration: int = 5,
        first_frame_path: str | None = None,
        timeout: int | None = None,
        **kwargs,
    ) -> tuple[list[Path], str, dict[str, Any]]:
        """
        End-to-end Wan 2.2 video generation helper.

        Args:
            prompt: Text description of the video.
            output_dir: Directory to save generated video(s).
            mode: ``"t2v"`` for text-to-video or ``"i2v"`` for image-to-video.
            negative_prompt: Negative text prompt.
            duration: Video length in seconds (2-15).
            first_frame_path: Path to first-frame image (required for i2v mode).
            timeout: Max seconds to wait for completion.
            **kwargs: Passed through to the workflow builder.

        Returns:
            (saved_video_paths, prompt_id, history)
        """
        if mode == "t2v":
            workflow = self.build_wan_t2v_workflow(
                prompt=prompt,
                negative_prompt=negative_prompt,
                duration=duration,
                **kwargs,
            )
        elif mode == "i2v":
            if not first_frame_path:
                raise ValueError("first_frame_path required for i2v mode")
            self.upload_image(first_frame_path)  # ensure it's in ComfyUI input dir
            workflow = self.build_wan_i2v_workflow(
                prompt=prompt,
                negative_prompt=negative_prompt,
                first_frame_path=first_frame_path,
                duration=duration,
                **kwargs,
            )
        else:
            raise ValueError(f"Unknown Wan mode: {mode!r} (use 't2v' or 'i2v')")

        return self.generate_video(workflow, output_dir, timeout=timeout)


__all__ = ["ComfyClient"]
