"""
animation-movie-studio.pipeline

Feature-length animation movie pipeline using Yogatik's local generation engine.
"""

from .config import (
    MovieConfig,
    RenderTarget,
    ContainerSpec,
    ShotDefaults,
    Paths,
    DEFAULT_FEATURE_TARGETS,
)
from .models import Storyboard, Shot, Scene, Act, CharacterDesign, VoiceProfile, AudioCue
from .character_registry import ensure_starter_cast, build_starter_cast
from .character_consistency import CharacterRegistry, CharacterDesign as ConsistencyCharacterDesign
from .script_parser import (
    ScriptParser,
    ScriptBreakdown,
    Scene as ScriptScene,
    Shot as ScriptShot,
    StoryBeat,
    CharacterCue,
)
from .shot_generator import ShotGenerator
from .audio_pipeline import AudioPipeline
from .lip_sync import LipSyncBackend, LipSyncJob, LipSyncPipeline
from .frame_interpolator import (
    InterpolationBackend,
    InterpolationJob,
    FrameInterpolator,
)
from .upscaler import UpscaleBackend, UpscaleJob, VideoUpscaler
from .ambience_mixer import SoundCue as AmbienceSoundCue, SceneMix, AmbienceMixer
from .sequencer import Sequencer
from .movie_exporter import MovieExporter
from .ffmpeg_tools import FFmpegTools
from .render_queue import RenderQueue
from .distributed_render import (
    JobStatus,
    RenderJob as DistRenderJob,
    Worker,
    DistributedRenderQueue,
)
from .pipeline import MoviePipeline, build_default_storyboard
from .wan_engine import (
    WanEngine,
    WanEngineConfig,
    WanEngineResult,
)
from .video_model_manager import (
    VideoModelManager,
    VideoModelManagerConfig,
    VideoGenerateResult,
    VideoMode,
)

__all__ = [
    "MovieConfig",
    "RenderTarget",
    "ContainerSpec",
    "ShotDefaults",
    "Paths",
    "DEFAULT_FEATURE_TARGETS",
    "Storyboard",
    "Shot",
    "Scene",
    "Act",
    "CharacterDesign",
    "VoiceProfile",
    "AudioCue",
    "ensure_starter_cast",
    "build_starter_cast",
    "CharacterRegistry",
    "ConsistencyCharacterDesign",
    "ScriptParser",
    "ScriptBreakdown",
    "ScriptScene",
    "ScriptShot",
    "StoryBeat",
    "CharacterCue",
    "ShotGenerator",
    "AudioPipeline",
    "LipSyncBackend",
    "LipSyncJob",
    "LipSyncPipeline",
    "InterpolationBackend",
    "InterpolationJob",
    "FrameInterpolator",
    "UpscaleBackend",
    "UpscaleJob",
    "VideoUpscaler",
    "AmbienceSoundCue",
    "SceneMix",
    "AmbienceMixer",
    "Sequencer",
    "MovieExporter",
    "FFmpegTools",
    "RenderQueue",
    "JobStatus",
    "DistRenderJob",
    "Worker",
    "DistributedRenderQueue",
    "MoviePipeline",
    "build_default_storyboard",
    "WanEngine",
    "WanEngineConfig",
    "WanEngineResult",
    "VideoModelManager",
    "VideoModelManagerConfig",
    "VideoGenerateResult",
    "VideoMode",
]
