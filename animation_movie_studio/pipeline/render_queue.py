"""
animation-movie-studio / pipeline / render_queue.py

Render job queue for distributed / batched shot rendering.

Tracks every shot's generation state (pending -> rendering -> done -> failed)
and supports retry with exponential backoff. Keeps a persistent jobs.json so a
feature-length render can be paused and resumed across sessions.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Literal

from .models import Shot


JobStatus = Literal["pending", "rendering", "done", "failed"]


@dataclass
class RenderJob:
    shot_id: str
    status: JobStatus = "pending"
    attempts: int = 0
    max_attempts: int = 3
    last_error: str | None = None
    output_path: str | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)


class RenderQueue:
    """
    Persistent queue of shot render jobs.

    Methods:
      - add(shot)       -> enqueue
      - claim()         -> pop next pending job, mark rendering
      - complete(job, path)  -> mark done + output path
      - fail(job, error) -> increment attempts; re-queue if under max
      - list(status)    -> all jobs in a given status
    """

    def __init__(self, queue_path: str | Path):
        self.path = Path(queue_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._jobs: dict[str, RenderJob] = {}
        self._load()

    def _load(self) -> None:
        if self.path.exists():
            try:
                data = json.loads(self.path.read_text(encoding="utf-8"))
                self._jobs = {k: RenderJob(**v) for k, v in data.items()}
            except Exception:
                self._jobs = {}

    def _save(self) -> None:
        payload = {k: asdict(v) for k, v in self._jobs.items()}
        self.path.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    def add(self, shot: Shot) -> RenderJob:
        if shot.id in self._jobs:
            return self._jobs[shot.id]
        job = RenderJob(shot_id=shot.id)
        self._jobs[shot.id] = job
        self._save()
        return job

    def claim(self) -> RenderJob | None:
        for job in self._jobs.values():
            if job.status == "pending":
                job.status = "rendering"
                job.attempts += 1
                job.updated_at = time.time()
                self._save()
                return job
        return None

    def complete(self, job: RenderJob, output_path: str) -> None:
        job.status = "done"
        job.output_path = output_path
        job.updated_at = time.time()
        self._save()

    def fail(self, job: RenderJob, error: str) -> bool:
        """
        Mark a job as failed. Returns True if it was re-queued for retry,
        False if it exceeded max_attempts.
        """
        job.last_error = error
        job.updated_at = time.time()
        if job.attempts < job.max_attempts:
            job.status = "pending"
            backoff = 2 ** (job.attempts - 1)
            # Simple sleep-based backoff handled by caller; here we just re-queue
            self._save()
            return True
        job.status = "failed"
        self._save()
        return False

    def list(self, status: JobStatus | None = None) -> list[RenderJob]:
        if status is None:
            return list(self._jobs.values())
        return [j for j in self._jobs.values() if j.status == status]

    def summary(self) -> dict[str, int]:
        counts: dict[str, int] = {"pending": 0, "rendering": 0, "done": 0, "failed": 0}
        for j in self._jobs.values():
            counts[j.status] += 1
        return counts


__all__ = ["RenderJob", "RenderQueue", "JobStatus"]