"""Run a resumable desktop video job independently of the Electron window."""

import json
import os
import sys
import time
from pathlib import Path


class PauseRequested(Exception):
    pass


def write_state(directory, state):
    target = directory / "state.json"
    temporary = directory / f"state-{os.getpid()}.tmp"
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(state, stream, ensure_ascii=False)
        stream.flush()
        os.fsync(stream.fileno())
    # Windows can briefly deny replacement while Electron reads the old file.
    for attempt in range(6):
        try:
            temporary.replace(target)
            return
        except PermissionError:
            if attempt == 5:
                raise
            time.sleep(0.05)


def acquire_worker_lock(stream):
    """The kernel releases this lock even if the worker or machine stops."""
    try:
        if os.name == "nt":
            import msvcrt
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except (BlockingIOError, PermissionError):
        return False


def run_job(directory):
    job = json.loads((directory / "job.json").read_text(encoding="utf-8"))
    state = json.loads((directory / "state.json").read_text(encoding="utf-8"))
    if state["status"] not in ("queued", "running"):
        return

    pause_file = directory / "pause"
    state.update(status="running", stage="Preparing render", pid=os.getpid(), error=None)

    def report(percent, stage):
        if pause_file.exists():
            raise PauseRequested()
        state.update(progress=min(99, max(0, percent)), stage=stage)
        write_state(directory, state)

    try:
        report(state["progress"], state["stage"])
        # Bundled Windows embeddable Python can omit the script's directory
        # from sys.path. The renderer is installed beside this worker.
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from long_render import render
        output = Path(job["output"])
        render(job, directory, output, report)
        if not output.is_file() or output.stat().st_size == 0:
            raise RuntimeError("The renderer finished without producing an MP4.")
        state.update(status="completed", progress=100, stage="Video ready")
    except PauseRequested:
        state.update(status="paused", stage="Paused at a render checkpoint")
    except Exception as error:
        state.update(status="failed", stage="Render failed", error=str(error) or type(error).__name__)
    state["pid"] = None
    write_state(directory, state)


if __name__ == "__main__":
    job_directory = Path(sys.argv[1]).resolve()
    with (job_directory / "worker.lock").open("a+b") as lock:
        if acquire_worker_lock(lock):
            run_job(job_directory)
