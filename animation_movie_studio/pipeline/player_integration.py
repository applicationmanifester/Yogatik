'''
animation-movie-studio / pipeline / player_integration.py

Bridges pipeline export completion directly to the inbuilt Electron player
via the IPC bridge.  No separate HTML canvas player is needed — your desktop
app already has one.

Responsibilities:
  • Notify the IPC bridge / Electron frontend that a new movie is ready
  • Emit player-ready events (loadMovie, playMovie, playerStatus)
  • Validate output file exists before notifying the player
  • Support multiple deliverable formats (MP4 primary, MOV/MKV/WebM variants)
  • Graceful degradation if Electron is not running (log-only mode)
'''

from __future__ import annotations

import json
import os
import shutil
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class PlayerNotification:
    '''Payload sent to the IPC bridge when a movie is ready to play.'''

    movie_name: str
    primary_path: str
    duration_seconds: float | None = None
    width: int = 1920
    height: int = 1080
    fps: int = 30
    variants: dict[str, str] = field(default_factory=dict)
    delivered_at: str = field(default_factory=_utc_now)
    source: str = 'pipeline'

    def to_dict(self) -> dict[str, Any]:
        return {
            'movie_name': self.movie_name,
            'primary_path': self.primary_path,
            'duration_seconds': self.duration_seconds,
            'width': self.width,
            'height': self.height,
            'fps': self.fps,
            'variants': self.variants,
            'delivered_at': self.delivered_at,
            'source': self.source,
        }


class PlayerIntegrationError(Exception):
    '''Raised when player notification fails.'''


class PlayerIntegration:
    '''
    Hooks pipeline export completion into the inbuilt Electron player.

    Two notification channels are supported:
      1. IPC bridge via Node.js child process (preferred — talks to Electron)
      2. Fallback log file (always works, for manual player load)
    '''

    def __init__(
        self,
        ipc_bridge_path: str | Path | None = None,
        notification_log: str | Path | None = None,
        auto_play: bool = True,
    ) -> None:
        self.ipc_bridge_path = Path(ipc_bridge_path) if ipc_bridge_path else None
        self.notification_log = Path(notification_log) if notification_log else None
        self.auto_play = auto_play
        self._last_notification: PlayerNotification | None = None

        # Default notification log next to the bridge if not specified
        if self.notification_log is None and self.ipc_bridge_path is not None:
            self.notification_log = (
                self.ipc_bridge_path.parent / 'player_notifications.jsonl'
            )

    # ------------------------------------------------------------------
    # Public API — called by pipeline after successful export
    # ------------------------------------------------------------------
    def notify_movie_ready(
        self,
        movie_name: str,
        primary_path: str | Path,
        *,
        duration_seconds: float | None = None,
        width: int = 1920,
        height: int = 1080,
        fps: int = 30,
        variants: dict[str, str] | None = None,
    ) -> PlayerNotification:
        '''
        Notify the inbuilt Electron player that a movie is ready to load.

        Returns the PlayerNotification that was dispatched.
        Raises PlayerIntegrationError if all channels fail.
        '''
        primary_path = str(Path(primary_path).resolve())
        variants = variants or {}

        # Validate the primary file exists before telling the player
        if not Path(primary_path).is_file():
            raise PlayerIntegrationError(
                f'Primary movie file not found: {primary_path}'
            )

        notification = PlayerNotification(
            movie_name=movie_name,
            primary_path=primary_path,
            duration_seconds=duration_seconds,
            width=width,
            height=height,
            fps=fps,
            variants=variants,
        )

        errors: list[str] = []

        # Channel 1: IPC bridge via Node.js subprocess (talks to Electron)
        if self.ipc_bridge_path is not None:
            try:
                self._notify_via_ipc_bridge(notification)
            except Exception as exc:  # noqa: BLE001 — we want to fall through
                errors.append(f'ipc_bridge: {exc}')

        # Channel 2: Persistent notification log (fallback, always works)
        if self.notification_log is not None:
            try:
                self._notify_via_log(notification)
            except Exception as exc:  # noqa: BLE001
                errors.append(f'notification_log: {exc}')

        if errors and not self._last_notification:
            raise PlayerIntegrationError('; '.join(errors))

        self._last_notification = notification
        return notification

    def get_last_notification(self) -> PlayerNotification | None:
        '''Return the most recently dispatched notification, if any.'''
        return self._last_notification

    # ------------------------------------------------------------------
    # Internal channels
    # ------------------------------------------------------------------
    def _notify_via_ipc_bridge(self, notification: PlayerNotification) -> None:
        '''
        Send a loadMovie command to the IPC bridge Node.js process.
        The bridge forwards it to Electron's renderer via ipcMain.
        '''
        if self.ipc_bridge_path is None or not self.ipc_bridge_path.exists():
            raise PlayerIntegrationError('IPC bridge path not configured or missing')

        payload = {
            'action': 'loadMovie',
            'auto_play': self.auto_play,
            'movie': notification.to_dict(),
            'timestamp': _utc_now(),
        }

        node_cmd = shutil.which('node') or 'node'
        # Invoke the bridge with a JSON payload on stdin; it writes back ack.
        proc = subprocess.run(
            [node_cmd, str(self.ipc_bridge_path), '--player-event'],
            input=json.dumps(payload),
            capture_output=True,
            text=True,
            timeout=15,
        )

        if proc.returncode != 0:
            raise PlayerIntegrationError(
                f'IPC bridge exited {proc.returncode}: {proc.stderr.strip()}'
            )

    def _notify_via_log(self, notification: PlayerNotification) -> None:
        '''
        Append the notification to a JSONL log file.  The Electron renderer
        can poll this file, or a user can manually load the path.
        Always works even if Electron is not running.
        '''
        log_path = Path(self.notification_log)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(notification.to_dict(), separators=(',', ':'))
        with log_path.open('a', encoding='utf-8') as fh:
            fh.write(line + '\n')


__all__ = ['PlayerIntegration', 'PlayerNotification', 'PlayerIntegrationError']