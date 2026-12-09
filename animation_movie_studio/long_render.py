"""Render a durable long-form MP4, keeping at most one chapter in flight."""

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import time
import uuid
from pathlib import Path

# These two standalone studio modules also run in the lightweight desktop worker.
# Loading the entire pipeline package would require its optional ML dependencies.
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "pipeline"))
from comfy_client import ComfyClient
from config import resolve_ffmpeg_binary
from long_art import THEMES, illustrate, themes_for


def _probe(binary, path):
    result = subprocess.run([binary, "-v", "error", "-show_streams", "-show_format",
                             "-of", "json", str(path)], capture_output=True, check=True,
                            timeout=45, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return json.loads(result.stdout)


def _video_ok(metadata, frames, width, height):
    video = next((s for s in metadata["streams"] if s["codec_type"] == "video"), {})
    return (video.get("codec_name") == "h264" and video.get("width") == width
            and video.get("height") == height and int(video.get("nb_frames", 0)) == frames)


def _encode(binary, args, destination, cwd, progress):
    """Publish a complete file atomically and stop FFmpeg if the worker is paused."""
    temp = destination.with_name(f".{destination.stem}-{uuid.uuid4().hex}{destination.suffix}")
    command = [binary, "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
               "-progress", "pipe:1", "-nostats", "-filter_complex_threads", "2",
               *args, str(temp)]
    try:
        with tempfile.TemporaryFile() as log:
            proc = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=log, cwd=cwd, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                for line in proc.stdout:
                    if line.startswith(b"out_time_us="):
                        value = line.partition(b"=")[2].strip()
                        if value.lstrip(b"-").isdigit():
                            progress(max(0, int(value)) / 1_000_000)
                if proc.wait():
                    log.seek(max(0, log.tell() - 1800))
                    raise RuntimeError("FFmpeg failed. " + log.read().decode("utf-8", "replace").strip())
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
                proc.stdout.close()
        os.replace(temp, destination)
    finally:
        temp.unlink(missing_ok=True)


def _checkpoint():
    if os.environ.get("YOGATIK_LONG_VIDEO_OFFLINE") == "1":
        return None
    client = ComfyClient(timeout=2)
    try:
        spec = client._get("/object_info/CheckpointLoaderSimple")
        options = spec["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"]
        names = options[0] if isinstance(options[0], list) else options[1]["options"]
        usable = [name for name in names if not re.search(r"svd|wan2|video|inpaint|flux", name, re.I)]
        if usable:
            client.timeout = 12
            return client, usable[0]
    except (OSError, ValueError, TypeError, KeyError, IndexError):
        pass
    return None


def _generate_image(engine, description, seed, destination):
    client, model = engine
    graph = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": model}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": description, "clip": ["1", 1]}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "text, watermark, distorted, blurry", "clip": ["1", 1]}},
        "4": {"class_type": "EmptyLatentImage", "inputs": {"width": 768, "height": 448, "batch_size": 1}},
        "5": {"class_type": "KSampler", "inputs": {"seed": seed, "steps": 18, "cfg": 7,
              "sampler_name": "euler", "scheduler": "normal", "denoise": 1, "model": ["1", 0],
              "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["4", 0]}},
        "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
        "7": {"class_type": "PreviewImage", "inputs": {"images": ["6", 0]}},
    }
    prompt_id = client.post(graph, retries=0)
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        entry = client.history(prompt_id).get(prompt_id, {})
        images = entry.get("outputs", {}).get("7", {}).get("images", [])
        if images:
            item = images[0]
            data = client.get_image(item["filename"], item.get("subfolder", ""), item.get("type", "temp"))
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("The image renderer returned an invalid PNG.")
            temp = destination.with_suffix(".partial")
            temp.write_bytes(data)
            os.replace(temp, destination)
            return
        if entry.get("status", {}).get("status_str") == "error":
            raise RuntimeError("The local image engine could not generate this scene.")
        yield
        time.sleep(1)
    raise TimeoutError("The local image engine timed out.")


def _camera(index, seconds, width, height, foreground=False):
    # Scaling one frame before looping avoids decoding and resizing a full picture per frame.
    extra = .24 if foreground else .12
    wide = max(width + 4, math.ceil(width * (1 + extra) / 2) * 2)
    high = max(height + 4, math.ceil(height * (1 + extra) / 2) * 2)
    direction = -1 if index % 2 else 1
    y_direction = -1 if index % 3 else 1
    return (f"scale={wide}:{high}:force_original_aspect_ratio=increase,"
            f"crop={wide}:{high},setsar=1,loop=loop=-1:size=1:start=0,"
            f"crop={width}:{height}:x='(iw-ow)*(0.5-{direction}*0.49*cos(PI*t/{seconds}))'"
            f":y='(ih-oh)*(0.5+{y_direction}*0.45*cos(PI*t/{seconds}))'")


def _scene_args(directory, image, theme, seed, index, frames, width, height, fps, caption):
    seconds = frames / fps
    input_args = []
    if image:
        input_args = ["-framerate", str(fps), "-i", str(image)]
        filters = f"[0:v]{_camera(index, seconds, width, height)}"
    else:
        illustrate(directory, theme, seed, max(width, 640))
        for name in ("background.ppm", "foreground.pam"):
            input_args.extend(["-framerate", str(fps), "-i", name])
        filters = (f"[0:v]{_camera(index, seconds, width, height)}[back];"
                   f"[1:v]format=rgba,{_camera(index, seconds, width, height, True)}[front];"
                   "[back][front]overlay=shortest=1")
    if caption:
        (directory / "title.txt").write_text(textwrap.fill(caption[:152], 38), encoding="utf-8")
        font = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts/segoeui.ttf"
        fontarg = "font=Sans"
        if font.is_file():
            escaped = font.as_posix().replace(":", "\\:")
            fontarg = f"fontfile='{escaped}'"
        filters += (f",drawtext={fontarg}:textfile=title.txt:expansion=none:"
                    f"fontsize={max(8, width // 35)}:fontcolor=white:box=1:boxcolor=black@0.52:"
                    f"boxborderw={max(2, width // 120)}:x=w*0.055:y=h*0.68:"
                    f"alpha='min(1,max(0,({min(7, seconds)}-t)*2))'")
    return [*input_args, "-filter_complex", filters + ",format=yuv420p[video]", "-map", "[video]"]


def _photo(photos, themes, index):
    matches = [p for p in photos if any(t in p.stem.lower() for t in themes)]
    pool = matches if matches and (index % 4 != 3 or len(matches) >= 3) else photos
    return pool[index % len(pool)] if pool else None


def render(config, work_dir, output, on_progress):
    """Create the requested MP4, reusing verified chapters when a job resumes."""
    style, prompt = config["style"], str(config["prompt"]).strip()
    seconds = int(config["durationSeconds"])
    width, height, fps = (int(config.get(k, n)) for k, n in (("width", 1280), ("height", 720), ("fps", 24)))
    if not prompt or style not in {"normal", "animation"} or seconds < 1 or fps < 1:
        raise ValueError("Enter a video topic, a valid style, and a positive duration and frame rate.")
    if min(width, height) < 16 or width % 2 or height % 2:
        raise ValueError("Video width and height must be even and at least 16.")
    ffmpeg, ffprobe = (resolve_ffmpeg_binary(b) for b in ("ffmpeg", "ffprobe"))
    if not all(shutil.which(b) for b in (ffmpeg, ffprobe)):
        raise RuntimeError("Yogatik requires both FFmpeg and FFprobe for long-video export.")
    source = Path(config["sourceVideo"]).resolve() if config.get("sourceVideo") and style == "normal" else None
    source_duration, source_audio, source_identity = 0, False, None
    if source:
        if not source.is_file():
            raise ValueError("The selected footage is missing. Restore it before resuming.")
        info = _probe(ffprobe, source)
        if not any(s["codec_type"] == "video" for s in info["streams"]):
            raise ValueError("The selected footage must contain a video stream.")
        source_duration = float(info["format"].get("duration", 0))
        if not math.isfinite(source_duration) or source_duration <= 0:
            raise ValueError("The selected footage has no usable duration.")
        source_audio = any(s["codec_type"] == "audio" for s in info["streams"])
        source_identity = (str(source), source.stat().st_size, source.stat().st_mtime_ns)
    signature = json.dumps([1, style, prompt, seconds, width, height, fps, source_identity], ensure_ascii=False)
    digest = hashlib.sha256(signature.encode()).hexdigest()
    directory = Path(work_dir).resolve() / ("chapters-" + digest[:16])
    directory.mkdir(parents=True, exist_ok=True)
    output = Path(output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    engine = None if source else _checkpoint()
    photos = sorted((HERE / "scenery").glob("*.jpg")) if style == "normal" else []
    if style == "normal" and not (source or photos or engine):
        raise RuntimeError("The bundled scenery is missing. Restore Yogatik's scenery folder or choose local footage.")
    chapters = []
    beats = [s.strip() for s in re.split(r"(?:[.!?。！？]\s*|[\n;]+)", prompt) if s.strip()] or [prompt]
    chapter_ceiling = int(os.environ.get("YOGATIK_LONG_VIDEO_CHAPTER_SECONDS", "180" if source else "60"))
    duration_per_chapter = min(max(1, chapter_ceiling), max(2, seconds // 4))
    count = math.ceil(seconds / duration_per_chapter)
    encoder = ["-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-threads", "4",
               "-pix_fmt", "yuv420p", "-video_track_timescale", str(fps * 1000)]
    for index, start in enumerate(range(0, seconds, duration_per_chapter)):
        duration = min(duration_per_chapter, seconds - start)
        frames = duration * fps
        path = directory / f"chapter-{index:05d}.mp4"
        chapters.append(path)
        current = f"Scene {index + 1} of {count}"
        report = lambda elapsed: on_progress(90 * (start + min(elapsed, duration)) / seconds, current)
        report(0)
        if path.is_file():
            try:
                if _video_ok(_probe(ffprobe, path), frames, width, height):
                    continue
            except (subprocess.SubprocessError, KeyError, ValueError):
                pass
        if source:
            args = ["-stream_loop", "-1", "-ss", f"{start % source_duration:.8f}", "-i", str(source),
                    "-map", "0:v:0", "-vf", f"fps={fps},scale={width}:{height}:force_original_aspect_ratio=decrease,"
                    f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"]
        else:
            beat_index = min(len(beats) - 1, index * len(beats) // count)
            beat = beats[beat_index]
            seed = int.from_bytes(hashlib.sha256(f"{digest}/{index}".encode()).digest()[:4], "big")
            themes = themes_for(beat) or themes_for(prompt)
            theme = themes[index % len(themes)] if themes else list(THEMES)[index % len(THEMES)]
            ai_image = directory / f"art-{index:05d}.png"
            if engine and not ai_image.exists():
                look = "photorealistic documentary photograph" if style == "normal" else "hand-painted animated film still"
                angle = ("wide establishing shot", "close-up detail", "low angle view", "overhead view")[index % 4]
                request = _generate_image(engine, f"{look}, {angle}, {beat[:900]}", seed, ai_image)
                while True:
                    on_progress(90 * start / seconds, current + " · Generating local artwork")
                    try:
                        next(request)
                    except StopIteration:
                        break
                    except (OSError, ValueError, KeyError, RuntimeError) as error:
                        engine = None
                        print(f"Local artwork unavailable, using offline scenery: {error}", file=sys.stderr, flush=True)
                        break
            image = ai_image if ai_image.is_file() else _photo(photos, themes, index)
            is_new_beat = index == 0 or beat_index != (index - 1) * len(beats) // count
            args = _scene_args(directory, image, theme, seed, index, frames, width, height, fps, beat if is_new_beat else "")
        _encode(ffmpeg, [*args, "-frames:v", str(frames), *encoder], path, directory, report)
        if not _video_ok(_probe(ffprobe, path), frames, width, height):
            raise RuntimeError(f"{current} contains fewer frames than requested. Resume to render it again.")
    playlist = directory / "chapters.ffconcat"
    playlist.write_text("ffconcat version 1.0\n" + "".join(f"file '{p.name}'\n" for p in chapters), encoding="ascii")
    audio_input = source if source_audio else directory / "ambience.wav"
    if not source_audio and not audio_input.is_file():
        root = (110, 131, 147, 165)[int(digest[:4], 16) % 4]
        expression = (f"0.065*sin(2*PI*{root}*t)*(0.64+0.36*cos(2*PI*t/16))"
                      f"+0.033*sin(2*PI*{root*1.5}*t)*(0.56+0.44*cos(2*PI*t/8))"
                      f"+0.025*sin(2*PI*{root*2}*t)*(0.5-0.5*cos(2*PI*t/32))")
        _encode(ffmpeg, ["-f", "lavfi", "-i", f"aevalsrc={expression}:s=24000:d=32",
                         "-c:a", "pcm_s16le"], audio_input, directory,
                lambda _: on_progress(90, "Preparing ambient score"))
    # Verify a sibling file before publishing the user-visible export.
    candidate = output.with_name(f".{output.stem}-{uuid.uuid4().hex}.mp4")
    try:
        args = ["-f", "concat", "-safe", "1", "-i", str(playlist), "-stream_loop", "-1", "-i", str(audio_input),
                "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac",
                "-b:a", "128k" if source_audio else "64k", "-t", str(seconds), "-movflags", "+faststart"]
        _encode(ffmpeg, args, candidate, directory,
                lambda t: on_progress(90 + 9 * min(1, t / seconds), "Assembling MP4"))
        metadata = _probe(ffprobe, candidate)
        audio = next((s for s in metadata["streams"] if s["codec_type"] == "audio"), {})
        if (not _video_ok(metadata, seconds * fps, width, height)
                or abs(float(metadata["format"].get("duration", 0)) - seconds) > .1
                or abs(float(audio.get("duration", 0)) - seconds) > .15):
            raise RuntimeError("The assembled video or audio did not match the requested duration.")
        os.replace(candidate, output)
    finally:
        candidate.unlink(missing_ok=True)
    return output
