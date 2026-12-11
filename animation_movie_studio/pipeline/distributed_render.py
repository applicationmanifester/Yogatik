"""
animation-movie-studio / pipeline / distributed_render.py

Distributed shot rendering for feature-length animated films.

A 3-hour movie at 60fps = ~648,000 frames. Rendering this on a single GPU
would take weeks. This module distributes shots across:

  - Multiple GPUs on the same machine
  - Multiple machines on the local network
  - Optional cloud GPU instances

Design:
  - A coordinator assigns shots to workers
  - Workers pull render jobs, write outputs, and report status
  - All state persisted to jobs.json for resume across crashes/restarts
  - Checkpointing every N shots so a 3-day render can resume mid-way
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass, field, asdict
from enum import Enum
from pathlib import Path
from typing import Callable


class JobStatus(Enum):
    PENDING = "pending"
    ASSIGNED = "assigned"
    RENDERING = "rendering"
    COMPLETED = "completed"
    FAILED = "failed"
    RETRYING = "retrying"


@dataclass
class RenderJob:
    """A single shot to render."""
    id: str = field(default_factory=lambda: str(uuid.uuid4())[:8])
    shot_id: str = ""                     # references pipeline Shot.id
    scene_id: str = ""
    prompt: dict | None = None            # Model-agnostic render input
    output_path: str = ""
    status: JobStatus = JobStatus.PENDING
    assigned_worker: str | None = None
    attempts: int = 0
    max_attempts: int = 3
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    completed_at: float | None = None
    error_message: str | None = None
    depends_on: list[str] = field(default_factory=list)  # job IDs that must finish first


@dataclass
class Worker:
    """A render worker (GPU instance)."""
    id: str
    gpu_id: int = 0
    host: str = "localhost"               # "localhost" or remote IP
    port: int | None = None               # Optional worker service endpoint
    status: str = "idle"                  # idle, busy, offline
    current_job: str | None = None
    jobs_completed: int = 0
    jobs_failed: int = 0
    last_heartbeat: float = field(default_factory=time.time)


class DistributedRenderQueue:
    """
    Coordinator + worker for distributed shot rendering.

    Can run in coordinator mode (assigns jobs) or worker mode (pulls and renders).
    For single-machine multi-GPU, run one coordinator + N workers (one per GPU).
    """

    def __init__(
        self,
        state_dir: str | Path = "./render_state",
        coordinator_mode: bool = True,
        worker_id: str | None = None,
        gpu_id: int = 0,
        worker_port: int | None = None,
        poll_interval: float = 2.0,
    ):
        self.state_dir = Path(state_dir)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.jobs_path = self.state_dir / "jobs.json"
        self.workers_path = self.state_dir / "workers.json"
        self.coordinator_mode = coordinator_mode
        self.worker_id = worker_id or str(uuid.uuid4())[:8]
        self.gpu_id = gpu_id
        self.worker_port = worker_port
        self.poll_interval = poll_interval

        self._lock = threading.Lock()
        self._jobs: dict[str, RenderJob] = {}
        self._workers: dict[str, Worker] = {}
        self._running = False

        self._load_state()

        if coordinator_mode:
            self._register_worker("coordinator", gpu_id=0, host="localhost", port=worker_port)

    # ── State persistence ──
    def _load_state(self) -> None:
        if self.jobs_path.exists():
            try:
                data = json.loads(self.jobs_path.read_text(encoding="utf-8"))
                self._jobs = {k: RenderJob(**v) for k, v in data.items()}
                # Convert status strings back to enum
                for j in self._jobs.values():
                    if isinstance(j.status, str):
                        j.status = JobStatus(j.status)
            except Exception:
                self._jobs = {}
        if self.workers_path.exists():
            try:
                data = json.loads(self.workers_path.read_text(encoding="utf-8"))
                self._workers = {k: Worker(**v) for k, v in data.items()}
            except Exception:
                self._workers = {}

    def _save_state(self) -> None:
        with self._lock:
            jobs_data = {k: asdict(j) for k, j in self._jobs.items()}
            for v in jobs_data.values():
                v["status"] = v["status"].value if hasattr(v["status"], "value") else v["status"]
            self.jobs_path.write_text(json.dumps(jobs_data, indent=2), encoding="utf-8")

            workers_data = {k: asdict(w) for k, w in self._workers.items()}
            self.workers_path.write_text(json.dumps(workers_data, indent=2), encoding="utf-8")

    # ── Job management ──
    def add_job(self, job: RenderJob) -> None:
        with self._lock:
            self._jobs[job.id] = job
        self._save_state()

    def add_jobs(self, jobs: list[RenderJob]) -> None:
        with self._lock:
            for j in jobs:
                self._jobs[j.id] = j
        self._save_state()

    def get_job(self, job_id: str) -> RenderJob | None:
        return self._jobs.get(job_id)

    def get_pending_jobs(self) -> list[RenderJob]:
        """Return jobs whose dependencies are satisfied and status is PENDING."""
        with self._lock:
            completed_ids = {
                jid for jid, j in self._jobs.items() if j.status == JobStatus.COMPLETED
            }
            pending = []
            for j in self._jobs.values():
                if j.status != JobStatus.PENDING:
                    continue
                if all(dep in completed_ids for dep in j.depends_on):
                    pending.append(j)
            return pending

    def assign_job(self, job_id: str, worker_id: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job.status != JobStatus.PENDING:
                return False
            job.status = JobStatus.ASSIGNED
            job.assigned_worker = worker_id
            job.attempts += 1
            job.started_at = time.time()
        self._save_state()
        return True

    def complete_job(self, job_id: str, output_path: str | None = None) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            job.status = JobStatus.COMPLETED
            job.completed_at = time.time()
            if output_path:
                job.output_path = output_path
        self._save_state()
        return True

    def fail_job(self, job_id: str, error_message: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return False
            job.attempts += 1
            if job.attempts >= job.max_attempts:
                job.status = JobStatus.FAILED
                job.error_message = error_message
            else:
                job.status = JobStatus.PENDING
                job.assigned_worker = None
                job.error_message = error_message
        self._save_state()
        return True

    # ── Worker management ──
    def _register_worker(self, worker_id: str, gpu_id: int, host: str, port: int) -> None:
        with self._lock:
            self._workers[worker_id] = Worker(
                id=worker_id,
                gpu_id=gpu_id,
                host=host,
                port=port,
                status="idle",
            )
        self._save_state()

    def heartbeat(self, worker_id: str) -> None:
        with self._lock:
            w = self._workers.get(worker_id)
            if w:
                w.last_heartbeat = time.time()
                w.status = "idle"
                w.current_job = None
        self._save_state()

    def get_available_workers(self) -> list[Worker]:
        with self._lock:
            now = time.time()
            available = []
            for w in self._workers.values():
                if w.status == "idle" and (now - w.last_heartbeat) < 30.0:
                    available.append(w)
            return available

    # ── Coordinator loop ──
    def run_coordinator(self, render_fn: Callable[[RenderJob], dict], stop_event: threading.Event | None = None) -> None:
        """
        Main coordinator loop. Assigns pending jobs to available workers.

        render_fn(job) -> dict with keys: status ("ok"/"error"), output_path (optional), error (optional)
        """
        self._running = True
        stop_event = stop_event or threading.Event()

        while not stop_event.is_set():
            with self._lock:
                pending = self.get_pending_jobs()
                available = self.get_available_workers()

            for job in pending:
                if stop_event.is_set():
                    break
                if not available:
                    break
                worker = available.pop(0)
                ok = self.assign_job(job.id, worker.id)
                if not ok:
                    continue

                # Render in a thread so coordinator can keep assigning
                threading.Thread(
                    target=self._render_and_report,
                    args=(job.id, worker.id, render_fn),
                    daemon=True,
                ).start()

            time.sleep(self.poll_interval)

        self._running = False

    def _render_and_report(self, job_id: str, worker_id: str, render_fn: Callable[[RenderJob], dict]) -> None:
        job = self.get_job(job_id)
        if not job:
            return

        # Mark rendering
        with self._lock:
            j = self._jobs.get(job_id)
            if j:
                j.status = JobStatus.RENDERING
        self._save_state()

        try:
            result = render_fn(job)
            if result.get("status") == "ok":
                self.complete_job(job_id, result.get("output_path"))
                with self._lock:
                    w = self._workers.get(worker_id)
                    if w:
                        w.jobs_completed += 1
                        w.current_job = None
            else:
                err = result.get("error", "Unknown render error")
                self.fail_job(job_id, err)
                with self._lock:
                    w = self._workers.get(worker_id)
                    if w:
                        w.jobs_failed += 1
                        w.current_job = None
        except Exception as e:
            self.fail_job(job_id, str(e))
            with self._lock:
                w = self._workers.get(worker_id)
                if w:
                    w.jobs_failed += 1
                    w.current_job = None

        with self._lock:
            w = self._workers.get(worker_id)
            if w:
                w.status = "idle"
                w.last_heartbeat = time.time()
        self._save_state()

    # ── Worker mode ──
    def run_worker(self, render_fn: Callable[[RenderJob], dict], stop_event: threading.Event | None = None) -> None:
        """
        Worker mode: polls coordinator for assigned jobs and renders them.

        In worker mode, this instance connects to a coordinator's state dir
        (shared filesystem or network share).
        """
        stop_event = stop_event or threading.Event()
        while not stop_event.is_set():
            with self._lock:
                # Find jobs assigned to this worker that are RENDERING
                my_jobs = [
                    j for j in self._jobs.values()
                    if j.assigned_worker == self.worker_id and j.status == JobStatus.RENDERING
                ]

            for job in my_jobs:
                if stop_event.is_set():
                    break
                try:
                    result = render_fn(job)
                    if result.get("status") == "ok":
                        self.complete_job(job.id, result.get("output_path"))
                    else:
                        self.fail_job(job.id, result.get("error", "Render failed"))
                except Exception as e:
                    self.fail_job(job.id, str(e))

            # Heartbeat so coordinator knows we're alive
            with self._lock:
                w = Worker(
                    id=self.worker_id,
                    gpu_id=self.gpu_id,
                    host="localhost",
                    port=self.worker_port,
                    status="idle",
                    current_job=None,
                    last_heartbeat=time.time(),
                )
                # Merge with existing to preserve stats
                existing = self._workers.get(self.worker_id)
                if existing:
                    w.jobs_completed = existing.jobs_completed
                    w.jobs_failed = existing.jobs_failed
                self._workers[self.worker_id] = w

            try:
                subprocess.run(
                    ["touch", str(self.state_dir / "heartbeat.tmp")],
                    capture_output=True,
                    timeout=5,
                )
            except Exception:
                pass

            time.sleep(self.poll_interval)

    def get_stats(self) -> dict:
        with self._lock:
            total = len(self._jobs)
            completed = sum(1 for j in self._jobs.values() if j.status == JobStatus.COMPLETED)
            failed = sum(1 for j in self._jobs.values() if j.status == JobStatus.FAILED)
            pending = sum(1 for j in self._jobs.values() if j.status == JobStatus.PENDING)
            rendering = sum(1 for j in self._jobs.values() if j.status == JobStatus.RENDERING)
            return {
                "total": total,
                "completed": completed,
                "failed": failed,
                "pending": pending,
                "rendering": rendering,
                "workers": len(self._workers),
            }


__all__ = [
    "JobStatus",
    "RenderJob",
    "Worker",
    "DistributedRenderQueue",
]
