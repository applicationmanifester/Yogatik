"""
animation-movie-studio / pipeline / ffmpeg_tools.py

Thin subprocess wrapper around ffmpeg / ffprobe.
Used by the sequencer and exporter for:
  - upscale / resize
  - frame-rate conversion (30 <-> 60 fps)
  - audio mixdown of multiple stems
  - video + audio mux into final MP4/MOV
  - duration probing
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from typing import Any

from .config import (
    resolve_ffmpeg_binary,
    HARDWARE_ENCODERS,
    DEFAULT_HARDWARE_PREFERENCE,
    recommend_hardware_encoder,
    get_streaming_profile,
)


class FFmpegTools:
    """
    Convenience wrapper so the rest of the pipeline never touches raw ffmpeg CLI flags.
    """

    def __init__(self, ffmpeg_bin: str | None = None, ffprobe_bin: str | None = None):
        self.ffmpeg = ffmpeg_bin or resolve_ffmpeg_binary("ffmpeg")
        self.ffprobe = ffprobe_bin or resolve_ffmpeg_binary("ffprobe")

    # ── probing ──────────────────────────────────────────────────────────

    def probe(self, path: Path | str) -> dict[str, Any]:
        p = Path(path)
        out = subprocess.run(
            [
                self.ffprobe, "-v", "error", "-print_format", "json",
                "-show_format", "-show_streams", str(p),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        return json.loads(out.stdout)

    def duration(self, path: Path | str) -> float:
        info = self.probe(path)
        fmt = info.get("format", {})
        return float(fmt.get("duration", 0.0))

    def video_size(self, path: Path | str) -> tuple[int, int]:
        info = self.probe(path)
        for s in info.get("streams", []):
            if s.get("codec_type") == "video":
                return int(s.get("width", 0)), int(s.get("height", 0))
        return 0, 0

    def fps(self, path: Path | str) -> float:
        info = self.probe(path)
        for s in info.get("streams", []):
            if s.get("codec_type") == "video":
                r = s.get("r_frame_rate", "0/1")
                num, den = r.split("/")
                return float(num) / float(den) if float(den) != 0 else 0.0
        return 0.0

    def probe_cadence(self, path: Path | str) -> dict[str, Any]:
        """Inspect video stream cadence, frame count, and PTS regularity."""
        info = self.probe(path)
        vstream = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), {})
        r_rate = vstream.get("r_frame_rate", "0/1")
        avg_rate = vstream.get("avg_frame_rate", "0/1")

        def _parse_rate(rate_str: str) -> float:
            if "/" in rate_str:
                n, d = rate_str.split("/", 1)
                return float(n) / float(d) if float(d) != 0 else 0.0
            return float(rate_str or 0.0)

        r_fps = _parse_rate(r_rate)
        avg_fps = _parse_rate(avg_rate)
        duration = float(vstream.get("duration") or info.get("format", {}).get("duration") or 0.0)
        nb_frames = int(vstream.get("nb_frames") or 0)
        expected_frames = round(duration * r_fps) if duration > 0 and r_fps > 0 else nb_frames
        return {
            "width": int(vstream.get("width") or 0),
            "height": int(vstream.get("height") or 0),
            "r_fps": round(r_fps, 4),
            "avg_fps": round(avg_fps, 4),
            "duration": round(duration, 4),
            "nb_frames": nb_frames,
            "expected_frames": expected_frames,
            "frame_delta": nb_frames - expected_frames if nb_frames else 0,
            "is_cfr": abs(r_fps - avg_fps) < 0.05 if r_fps > 0 else False,
            "pix_fmt": vstream.get("pix_fmt", ""),
            "codec": vstream.get("codec_name", ""),
        }

    def probe_audio_stats(self, path: Path | str) -> dict[str, Any]:
        """Measure mean/max volume (dBFS) and detect silence gaps via ffmpeg."""
        cmd = [
            self.ffmpeg, "-hide_banner", "-nostats",
            "-i", str(path),
            "-af", "volumedetect,silencedetect=noise=-50dB:d=0.3",
            "-f", "null", "-",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        stderr = proc.stderr or ""
        mean_m = re.search(r"mean_volume:\s*([-\d.]+)\s*dB", stderr)
        max_m = re.search(r"max_volume:\s*([-\d.]+)\s*dB", stderr)
        silences = re.findall(r"silence_duration:\s*([\d.]+)", stderr)
        return {
            "mean_volume_db": float(mean_m.group(1)) if mean_m else None,
            "max_volume_db": float(max_m.group(1)) if max_m else None,
            "clipped": (float(max_m.group(1)) >= -0.05) if max_m else False,
            "silence_gaps": [float(s) for s in silences],
        }

    def extract_last_frame(self, video_path: Path | str, out_image_path: Path | str) -> Path:
        """Extract the final frame of a video clip as a PNG for next-shot continuity."""
        out_p = Path(out_image_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        dur = self.duration(video_path)
        seek_at = max(0.0, dur - 0.04)
        cmd = [
            self.ffmpeg, "-y",
            "-ss", f"{seek_at:.4f}",
            "-i", str(video_path),
            "-frames:v", "1",
            "-q:v", "2",
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return out_p

    def images_to_video(self, input_glob: str, output_path: Path | str,
                        fps: float = 16.0, crf: int = 18,
                        preset: str = "medium") -> None:
        """Stitch a numbered sequence of PNG frames into a constant-fps MP4 video.

        Args:
            input_glob: ffmpeg image2 glob pattern, e.g. "/path/to/frame_%05d.png"
            output_path: destination MP4 path
            fps: output frame rate
            crf: x264 quality (lower = better)
            preset: x264 encoding preset
        """
        out_p = Path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        cmd = [
            self.ffmpeg, "-y",
            "-framerate", str(fps),
            "-pattern_type", "glob",
            "-i", input_glob,
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", "yuv420p",
            "-vf", "fps=" + str(fps),
            "-an",
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)

    # ── transforms ───────────────────────────────────────────────────────

    def normalize_video(
        self,
        input_path: Path | str,
        output_path: Path | str,
        width: int,
        height: int,
        target_fps: int = 30,
        crf: int = 18,
        preset: str = "medium",
        use_minterpolate: bool = False,
    ) -> None:
        """
        Single-pass normalize: scale + SAR=1 + CFR fps + yuv420p.
        Never reads and writes the same path.
        """
        in_p = Path(input_path).resolve()
        out_p = Path(output_path).resolve()
        if in_p == out_p:
            raise ValueError("normalize_video requires distinct input_path and output_path")
        out_p.parent.mkdir(parents=True, exist_ok=True)

        if use_minterpolate:
            vf = (
                f"minterpolate=fps={target_fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,"
                f"scale={width}:{height}:flags=lanczos,setsar=1"
            )
        else:
            vf = f"fps={target_fps},scale={width}:{height}:flags=lanczos,setsar=1"

        timescale = int(target_fps) * 1000
        cmd = [
            self.ffmpeg, "-y",
            "-i", str(in_p),
            "-vf", vf,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(timescale),
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", "yuv420p",
            "-an",
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)

    def upscale(self, input_path: Path | str, output_path: Path | str,
                width: int, height: int,
                crf: int = 18, preset: str = "medium") -> None:
        cmd = [
            self.ffmpeg, "-y",
            "-i", str(input_path),
            "-vf", f"scale={width}:{height}:flags=lanczos",
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", "yuv420p",
            "-an",
            str(output_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)

    def convert_fps(self, input_path: Path | str, output_path: Path | str,
                    target_fps: int) -> None:
        """Resample video to a constant frame rate using minterpolate-free drop/dup."""
        cmd = [
            self.ffmpeg, "-y",
            "-i", str(input_path),
            "-filter:v", f"fps={target_fps}",
            "-c:v", "libx264",
            "-crf", "18",
            "-preset", "medium",
            "-pix_fmt", "yuv420p",
            "-an",
            str(output_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)

    def trim(self, input_path: Path | str, output_path: Path | str,
             start_seconds: float, end_seconds: float) -> None:
        """Cut a segment [start, end) from a video."""
        cmd = [
            self.ffmpeg, "-y",
            "-ss", str(start_seconds),
            "-i", str(input_path),
            "-to", str(end_seconds - start_seconds),
            "-c", "copy",
            str(output_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)

    # ── audio ────────────────────────────────────────────────────────────

    def mix_audio(self, inputs: list[tuple[Path | str, float] | tuple[Path | str, float, float]],
                  output_path: Path | str,
                  duration_seconds: float | None = None,
                  sample_rate: int = 48000,
                  normalize_loudness: bool = True) -> None:
        """
        Mix multiple audio inputs into one 48kHz stereo WAV with timing offsets,
        anti-pump amix (normalize=0), EBU R128 loudnorm, and peak limiter.

        inputs: list of (path, volume_db) or (path, volume_db, start_seconds).
        """
        filters = []
        for i, item in enumerate(inputs):
            _path = item[0]
            vol_db = float(item[1])
            start_sec = float(item[2]) if len(item) > 2 else 0.0
            delay_ms = max(0, int(round(start_sec * 1000)))
            chain = f"[{i}:a]aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,volume={vol_db}dB"
            if delay_ms > 0:
                chain += f",adelay={delay_ms}|{delay_ms}"
            chain += f"[a{i}]"
            filters.append(chain)

        mix_input = "".join(f"[a{i}]" for i in range(len(inputs)))
        post = f"{mix_input}amix=inputs={len(inputs)}:duration=longest:normalize=0"
        if normalize_loudness:
            post += ",loudnorm=I=-16:TP=-1.5:LRA=11"
        post += ",alimiter=limit=0.95[aout]"
        filters.append(post)

        cmd = [self.ffmpeg, "-y"]
        for item in inputs:
            cmd += ["-i", str(item[0])]
        cmd += [
            "-filter_complex", ";".join(filters),
            "-map", "[aout]",
            "-c:a", "pcm_s16le",
            "-ar", str(sample_rate),
            "-ac", "2",
        ]
        if duration_seconds is not None:
            cmd += ["-t", str(duration_seconds)]
        cmd.append(str(output_path))

        subprocess.run(cmd, check=True, capture_output=True)

    # ── mux ──────────────────────────────────────────────────────────────

    def mux_video_audio(self, video_path: Path | str, audio_path: Path | str,
                        output_path: Path | str,
                        container_spec: dict[str, Any] | None = None,
                        copy_video: bool = True) -> None:
        """
        Combine one video + one audio into a final container.
        Uses stream-copy (-c:v copy) by default when video is already encoded
        to avoid unnecessary recompression artifacts.
        """
        spec = container_spec or {
            "video_codec": "libx264", "crf": 18, "preset": "medium",
            "pix_fmt": "yuv420p", "audio_codec": "aac", "audio_bitrate": "192k",
        }

        cmd = [
            self.ffmpeg, "-y",
            "-i", str(video_path),
            "-i", str(audio_path),
            "-map", "0:v:0",
            "-map", "1:a:0",
        ]
        if copy_video:
            cmd += ["-c:v", "copy"]
        else:
            cmd += [
                "-c:v", spec.get("video_codec", "libx264"),
                "-crf", str(spec.get("crf", 18)),
                "-preset", spec.get("preset", "medium"),
                "-pix_fmt", spec.get("pix_fmt", "yuv420p"),
            ]
        cmd += [
            "-c:a", spec.get("audio_codec", "aac"),
            "-b:a", spec.get("audio_bitrate", "192k"),
            "-af", "aresample=async=1:first_pts=0",
            "-movflags", "+faststart",
            "-shortest",
            str(output_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)

    def concat_videos(self, inputs: list[Path | str], output_path: Path | str) -> None:
        """Losslessly concatenate same-codec videos via ffmpeg concat demuxer."""
        list_file = Path(output_path).parent / "_concat_videos.txt"
        list_file.parent.mkdir(parents=True, exist_ok=True)
        with open(list_file, "w") as f:
            for inp in inputs:
                f.write(f"file '{Path(inp).as_posix()}'\n")
        cmd = [
            self.ffmpeg, "-y",
            "-f", "concat", "-safe", "0",
            "-i", str(list_file),
            "-c", "copy",
            str(output_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)

    def concat_with_xfade(
        self,
        inputs: list[Path | str],
        output_path: Path | str,
        transition_seconds: float = 0.25,
        target_fps: int = 30,
        crf: int = 18,
        preset: str = "medium",
        pix_fmt: str = "yuv420p",
        transition: str = "fade",
    ) -> float:
        """
        Concatenate clips with smooth xfade transitions at exact CFR target_fps.
        Returns the total output duration in seconds.
        """
        if not inputs:
            raise ValueError("concat_with_xfade requires at least one input")
        if len(inputs) == 1 or transition_seconds <= 0:
            self.concat_videos(inputs, output_path)
            return sum(self.duration(p) for p in inputs)

        durations = [max(0.1, self.duration(p)) for p in inputs]
        d = min(transition_seconds, min(durations) * 0.45)

        cmd = [self.ffmpeg, "-y"]
        for inp in inputs:
            cmd += ["-i", str(inp)]

        filters = []
        for idx in range(len(inputs)):
            filters.append(f"[{idx}:v]fps={target_fps},setpts=PTS-STARTPTS[v{idx}]")

        prev = "[v0]"
        cum_dur = durations[0]
        for idx in range(1, len(inputs)):
            offset = max(0.0, cum_dur - d)
            out_lbl = "[vout]" if idx == len(inputs) - 1 else f"[vx{idx}]"
            filters.append(
                f"{prev}[v{idx}]xfade=transition={transition}:duration={d:.4f}:offset={offset:.4f}{out_lbl}"
            )
            prev = out_lbl
            cum_dur = offset + durations[idx]

        timescale = int(target_fps) * 1000
        cmd += [
            "-filter_complex", ";".join(filters),
            "-map", "[vout]",
            "-fps_mode", "cfr",
            "-video_track_timescale", str(timescale),
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", pix_fmt,
            "-an",
            str(output_path),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return cum_dur

    def measure_boundary_ssim(self, video_a: Path | str, video_b: Path | str) -> float | None:
        """
        Compute SSIM (0..1) between the final frame of `video_a` and the first
        frame of `video_b` to quantify visual continuity across shot cuts.
        """
        dur_a = self.duration(video_a)
        seek_a = max(0.0, dur_a - 0.04)
        cmd = [
            self.ffmpeg, "-hide_banner", "-nostats",
            "-ss", f"{seek_a:.4f}", "-i", str(video_a),
            "-i", str(video_b),
            "-filter_complex", "[0:v]trim=end_frame=1,setpts=PTS-STARTPTS[fa];[1:v]trim=end_frame=1,setpts=PTS-STARTPTS[fb];[fa][fb]ssim",
            "-f", "null", "-",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        m = re.search(r"All:([\d.]+)", proc.stderr or "")
        return float(m.group(1)) if m else None

    def detect_frozen_frames(self, video_path: Path | str, noise_db: float = -60.0, min_duration: float = 0.15) -> list[dict[str, float]]:
        """Detect frozen/duplicated frame spans via ffmpeg freezedetect."""
        cmd = [
            self.ffmpeg, "-hide_banner", "-nostats",
            "-i", str(video_path),
            "-vf", f"freezedetect=n={noise_db}dB:d={min_duration}",
            "-f", "null", "-",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        stderr = proc.stderr or ""
        starts = [float(x) for x in re.findall(r"freeze_start:\s*([\d.]+)", stderr)]
        durations = [float(x) for x in re.findall(r"freeze_duration:\s*([\d.]+)", stderr)]
        return [
            {"start": s, "duration": durations[i] if i < len(durations) else 0.0}
            for i, s in enumerate(starts)
        ]

    def render_ken_burns_clip(
        self,
        image_path: Path | str,
        output_path: Path | str,
        duration_seconds: float,
        width: int = 1280,
        height: int = 720,
        target_fps: int = 30,
        motion: str = "in",
        crf: int = 18,
        preset: str = "medium",
        pix_fmt: str = "yuv420p",
    ) -> Path:
        """
        Animate any still image into a smooth 30 fps CFR video clip using
        supersampled zoompan (prevents sub-pixel shimmer on pan/zoom).
        """
        out_p = Path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        frames = max(2, int(round(duration_seconds * target_fps)))
        up_w, up_h = width * 2, height * 2

        if motion == "out":
            z_expr = f"1.12-0.12*(on/{frames})"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = "ih/2-(ih/zoom/2)"
        elif motion == "left":
            z_expr = "1.10"
            x_expr = f"(iw-iw/zoom)*(1-on/{frames})"
            y_expr = "ih/2-(ih/zoom/2)"
        elif motion == "right" or motion == "pan":
            z_expr = "1.10"
            x_expr = f"(iw-iw/zoom)*(on/{frames})"
            y_expr = "ih/2-(ih/zoom/2)"
        elif motion == "up" or motion == "tilt":
            z_expr = "1.10"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = f"(ih-ih/zoom)*(1-on/{frames})"
        elif motion in ("none", "static"):
            z_expr = "1.0"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = "ih/2-(ih/zoom/2)"
        else:
            # default smooth push-in ("in", "zoom", "dolly")
            z_expr = f"1.0+0.12*(on/{frames})"
            x_expr = "iw/2-(iw/zoom/2)"
            y_expr = "ih/2-(ih/zoom/2)"

        vf = (
            f"scale={up_w}:{up_h}:force_original_aspect_ratio=increase,"
            f"crop={up_w}:{up_h},"
            f"zoompan=z='{z_expr}':x='{x_expr}':y='{y_expr}':d={frames}:s={width}x{height}:fps={target_fps},"
            f"setsar=1"
        )
        cmd = [
            self.ffmpeg, "-y",
            "-loop", "1",
            "-i", str(image_path),
            "-vf", vf,
            "-t", f"{duration_seconds:.4f}",
            "-fps_mode", "cfr",
            "-video_track_timescale", str(int(target_fps) * 1000),
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", pix_fmt,
            "-an",
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return out_p

    def extract_and_reframe_clip(
        self,
        source_video: Path | str,
        output_path: Path | str,
        start_seconds: float,
        duration_seconds: float,
        width: int = 1280,
        height: int = 720,
        target_fps: int = 30,
        crf: int = 18,
        preset: str = "medium",
        pix_fmt: str = "yuv420p",
    ) -> Path:
        """Slice a segment from a user-supplied source video and normalize to target res/fps CFR."""
        out_p = Path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        vf = (
            f"fps={target_fps},"
            f"scale={width}:{height}:force_original_aspect_ratio=increase,"
            f"crop={width}:{height},setsar=1"
        )
        cmd = [
            self.ffmpeg, "-y",
            "-ss", f"{max(0.0, start_seconds):.4f}",
            "-i", str(source_video),
            "-t", f"{duration_seconds:.4f}",
            "-vf", vf,
            "-fps_mode", "cfr",
            "-video_track_timescale", str(int(target_fps) * 1000),
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", pix_fmt,
            "-an",
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return out_p

    def render_procedural_plate(
        self,
        output_path: Path | str,
        duration_seconds: float,
        width: int = 1280,
        height: int = 720,
        target_fps: int = 30,
        color_hex: str = "0x16213e",
        crf: int = 18,
        preset: str = "medium",
        pix_fmt: str = "yuv420p",
    ) -> Path:
        """Generate a clean 30 fps CFR procedural backdrop clip when no ComfyUI model is available."""
        out_p = Path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        cmd = [
            self.ffmpeg, "-y",
            "-f", "lavfi",
            "-i", f"color=c={color_hex}:s={width}x{height}:r={target_fps}:d={duration_seconds:.4f}",
            "-vf", "setsar=1",
            "-fps_mode", "cfr",
            "-video_track_timescale", str(int(target_fps) * 1000),
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", pix_fmt,
            "-an",
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return out_p

    @staticmethod
    def write_srt(cues: list[tuple[float, float, str]], srt_path: Path | str) -> Path:
        """Write an SRT subtitle file from (start_sec, end_sec, text) tuples."""
        def _fmt(sec: float) -> str:
            ms = max(0, int(round(sec * 1000)))
            h, rem = divmod(ms, 3600000)
            m, rem = divmod(rem, 60000)
            s, ms_rem = divmod(rem, 1000)
            return f"{h:02d}:{m:02d}:{s:02d},{ms_rem:03d}"

        p = Path(srt_path)
        p.parent.mkdir(parents=True, exist_ok=True)
        lines: list[str] = []
        for idx, (st, et, text) in enumerate(cues, start=1):
            clean = " ".join(str(text).split())
            if not clean:
                continue
            lines.append(f"{idx}\n{_fmt(st)} --> {_fmt(max(st + 0.2, et))}\n{clean}\n")
        p.write_text("\n".join(lines), encoding="utf-8")
        return p

    def burn_subtitles(
        self,
        video_path: Path | str,
        srt_path: Path | str,
        output_path: Path | str,
        crf: int = 18,
        preset: str = "medium",
        pix_fmt: str = "yuv420p",
    ) -> Path:
        """Burn SRT subtitles cleanly into a video stream while preserving audio."""
        out_p = Path(output_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        # Escape Windows drive colon and backslashes for ffmpeg libass filter syntax
        srt_escaped = Path(srt_path).resolve().as_posix().replace(":", r"\:")
        style = "FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=1,MarginV=28"
        cmd = [
            self.ffmpeg, "-y",
            "-i", str(video_path),
            "-vf", f"subtitles='{srt_escaped}':force_style='{style}'",
            "-c:v", "libx264",
            "-crf", str(crf),
            "-preset", preset,
            "-pix_fmt", pix_fmt,
            "-c:a", "copy",
            "-movflags", "+faststart",
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return out_p

    # ── hardware-accelerated encoding ─────────────────────────────────────

    @staticmethod
    def detect_hardware_encoder() -> str | None:
        """Return the name of the first available hardware encoder, else None.

        Detection order follows ``DEFAULT_HARDWARE_PREFERENCE`` from config.
        Requires ffmpeg to list the encoder in ``-encoders`` output.
        """
        import subprocess

        try:
            out = subprocess.run(
                ["ffmpeg", "-hide_banner", "-encoders"],
                capture_output=True, text=True, timeout=10,
            )
            encoders = out.stdout.lower()
        except Exception:
            return None

        for name in DEFAULT_HARDWARE_PREFERENCE:
            enc = HARDWARE_ENCODERS[name]["encoder"]
            if enc in encoders:
                return name
        return None

    def encode_with_hardware(
        self,
        input_path: Path | str,
        output_path: Path | str,
        encoder_name: str | None = None,
        extra_args: list[str] | None = None,
    ) -> Path:
        """Encode a video using a hardware encoder (NVENC/QSV/AMF) with software fallback.

        Parameters
        ----------
        input_path : source video file
        output_path : destination file
        encoder_name : explicit encoder key (e.g. ``"nvenc_hevc"``). If None, auto-detect.
        extra_args : additional ffmpeg flags inserted before the output path.

        Returns the output path.
        """
        key = encoder_name or self.detect_hardware_encoder() or "software"
        out_p = Path(output_path)

        if key == "software" or key not in HARDWARE_ENCODERS:
            cmd = [
                self.ffmpeg, "-y", "-i", str(input_path),
                "-c:v", "libx264", "-crf", "18", "-preset", "medium",
                "-c:a", "copy", "-movflags", "+faststart",
                *(extra_args or []), str(out_p),
            ]
        else:
            spec = HARDWARE_ENCODERS[key]
            cmd = [
                self.ffmpeg, "-y", "-i", str(input_path),
                "-c:v", spec["encoder"],
                "-preset", spec["preset"],
                *spec["tier_args"],
                "-c:a", "copy", "-movflags", "+faststart",
                *(extra_args or []), str(out_p),
            ]

        subprocess.run(cmd, check=True, capture_output=True)
        return out_p

    # ── proxy / low-resolution preview ────────────────────────────────────

    def generate_proxy(
        self,
        input_path: Path | str,
        output_path: Path | str | None = None,
        profile_name: str = "proxies_720p",
    ) -> Path:
        """Generate a low-resolution proxy for fast editing / preview iteration.

        Uses a streaming profile (defaults to ``proxies_720p``) so proxies
        are small and fast to decode while preserving aspect ratio.
        """
        profile = get_streaming_profile(profile_name)
        in_p = Path(input_path)
        if output_path is None:
            out_p = in_p.with_name(f"{in_p.stem}_proxy{in_p.suffix}")
        else:
            out_p = Path(output_path)

        width = profile.get("width")  # profiles may not carry width; scale via vf
        height = profile.get("height")

        vf = []
        if width and height:
            vf.append(f"scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2")
        else:
            vf.append("scale=trunc(iw/2)*2:trunc(ih/2)*2")  # even dimensions required

        cmd = [
            self.ffmpeg, "-y", "-i", str(in_p),
            "-vf", ",".join(vf),
            "-c:v", str(profile["video_codec"]),
            "-crf", str(profile["crf"]),
            "-preset", str(profile["preset"]),
            "-b:v", f"{int(profile['bitrate_kbps'])}k",
            "-maxrate", f"{int(profile['maxrate_kbps'])}k",
            "-bufsize", f"{int(profile['bufsize_kbps'])}k",
            "-c:a", str(profile["audio_codec"]),
            "-b:a", str(profile["audio_bitrate"]),
            "-pix_fmt", str(profile["pix_fmt"]),
            str(out_p),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return out_p

    # ── auto-ducking (music under voice) ─────────────────────────────────

    def auto_duck(
        self,
        voice_path: Path | str,
        music_path: Path | str,
        output_path: Path | str,
        duck_amount_db: float = -14.0,
        sense: str = "peak",
    ) -> Path:
        """Duck music underneath voice so dialogue stays intelligible.

        Uses ffmpeg's ``sidechaincompress`` / ``astats`` approach: the voice
        stream triggers gain reduction on the music stream whenever speech is
        present, then music returns to normal level during pauses.

        Parameters
        ----------
        voice_path : dialogue / narration audio file
        music_path : background music file
        output_path : mixed output file
        duck_amount_db : how far to reduce music during speech (negative dB)
        sense : ``peak`` or ``rms`` — detection mode for the sidechain
        """
        v = Path(voice_path)
        m = Path(music_path)
        out = Path(output_path)

        # Music [1:a] is compressed when voice [0:a] exceeds threshold (ducking).
        # Result: music quiet during speech, normal during pauses.
        filter_complex = (
            f"[1:a][0:a]sidechaincompress="
            f"threshold=0.05:ratio=20:attack=50:release=300:makeup=0[music_ducked];"
            f"[0:a][music_ducked]amerge=inputs=2[a]"
        )

        cmd = [
            self.ffmpeg, "-y",
            "-i", str(v), "-i", str(m),
            "-filter_complex", filter_complex,
            "-map", "[a]",
            "-c:a", "aac", "-b:a", "192k",
            str(out),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return out


__all__ = ["FFmpegTools"]