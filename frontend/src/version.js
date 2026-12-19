/**
 * App Versioning & Release Updates Registry for Yogatik
 * Tracks current version, build metadata, and itemized release updates/changelog.
 */

export const APP_VERSION = '69.0.0'
export const BUILD_DATE = 'December 2026'
export const APP_CODENAME = 'Yogatik 69.0.0 — NVIDIA Video & Cross-Platform Release'

const SEEN_VERSION_KEY = 'yogatik:seen_version'

export function hasSeenCurrentVersion() {
  try {
    return localStorage.getItem(SEEN_VERSION_KEY) === APP_VERSION
  } catch { return false }
}

export function markCurrentVersionAsSeen() {
  try {
    localStorage.setItem(SEEN_VERSION_KEY, APP_VERSION)
  } catch { /* ignore */ }
}

export const APP_RELEASES = [
  {
    "version": "69.0.0",
    "title": "Yogatik 69.0.0: NVIDIA Video & Cross-Platform Release",
    "date": "December 19, 2026",
    "codename": "NVIDIA Video & Cross-Platform Release",
    "isLatest": true,
    "highlights": [
      ["NVIDIA Cosmos3 Nano video", "Use the shared NVIDIA key for text-to-video or storyboard image-to-video generation in Animation Studio."],
      ["Separate director and video models", "Choose a shared chat LLM for shot direction and a provider-specific video model for rendered footage."],
      ["Animation render reliability", "Cancel video renders, step through integer frames, and preserve muted audio settings."],
      ["Cross-platform version sync", "Align web, desktop, standalone browser, Android, and iOS at 69.0.0."]
    ],
    "sections": [
      {
        "category": "Animation Studio",
        "items": [
          { "title": "NVIDIA Cosmos3 Nano Video", "description": "Generate short text-to-video and storyboard-image-to-video clips using the saved NVIDIA key shared with main chat." },
          { "title": "Independent Video Provider Selection", "description": "Select the text Director LLM separately from the video generator and its model catalog." },
          { "title": "Reliable Render Controls", "description": "Cancel cloud renders and use current project state for timeline frame-step shortcuts." }
        ]
      },
      {
        "category": "Cross-Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Set web, desktop, standalone browser, Android, and iOS metadata to 69.0.0." }
        ]
      }
    ]
  },
  {
    "version": "68.0.0",
    "title": "Yogatik 68.0.0: Cross-Platform Release",
    "date": "December 19, 2026",
    "codename": "Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      [
        "Animation Engine Reliability",
        "Preserve zero-valued transforms and opacity, isolate physics state, resolve collisions consistently, and export moving physics frames."
      ],
      [
        "Shared Provider Setup",
        "Use the main chat provider and model in Animation Studio, show shared key availability, and send approved shots through the video renderer."
      ],
      [
        "Compact Chat and Platforms UI",
        "Reduce collapsed header space and prevent newer GitHub releases from replacing the configured platforms version."
      ]
    ],
    "sections": [
      {
        "category": "Animation Studio",
        "items": [
          {
            "title": "Reliable Playback and Export",
            "description": "Keep project physics isolated from saved state and render deterministic moving frames into video exports."
          },
          {
            "title": "Use Shared LLM Providers",
            "description": "Reuse the configured main chat provider/model and saved API key for story direction and video rendering."
          }
        ]
      },
      {
        "category": "Cross-Platform Release",
        "items": [
          {
            "title": "Version Synchronization",
            "description": "Set web, desktop, standalone browser, Android, and iOS metadata to 68.0.0."
          }
        ]
      }
    ]
  },
  {
    "version": "67.1.0",
    "title": "Yogatik 67.1.0: Animation Studio Reliability",
    "date": "December 19, 2026",
    "codename": "Animation Studio Reliability",
    "isLatest": false,
    "highlights": [
      [
        "Release History Reliability",
        "Fix the malformed release list entry that could leave an empty version option on the platforms page."
      ],
      [
        "Cross-Platform Release",
        "Align web, desktop, standalone browser, Android, and iOS metadata at 67.1.0."
      ]
    ],
    "sections": [
      {
        "category": "Release Reliability",
        "items": [
          {
            "title": "Version History",
            "description": "Keep release history entries valid so version selectors render and navigate consistently."
          }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          {
            "title": "Synchronize Version 67.1.0",
            "description": "Build the web app, desktop, standalone browser, Android, and iOS packages from one release."
          }
        ]
      }
    ]
  },
    {
  "version": "67.0.0",
  "title": "Yogatik 67.0.0: Animation Studio",
  "date": "December 18, 2026",
  "codename": "Animation Studio",
  "isLatest": false,
  "highlights": [
    [
      "LLM-Assisted Animation Studio",
      "Create storyboards and shot plans with a configured LLM provider, then edit layers and keyframes in the canvas timeline."
    ],
    [
      "Provider-Based Video Generation",
      "Use configured cloud providers for generated video; local video model architectures are no longer offered."
    ],
    [
      "Cross-Platform Release",
      "Align web, desktop, browser, Android, and iOS at 67.0.0."
    ]
  ],
  "sections": [
    {
      "category": "Animation Studio",
      "items": [
        {
          "title": "Plan with Your LLM Provider",
          "description": "Turn a production brief into editable scenes and shot plans through a configured provider."
        },
        {
          "title": "Edit the Timeline",
          "description": "Arrange layers, keyframes, timing, and motion in the canvas animation editor."
        }
      ]
    },
    {
      "category": "Platform Release",
      "items": [
        {
          "title": "Synchronize Version 67.0.0",
          "description": "Build the web app, desktop, standalone browser, Android, and iOS packages from one release."
        }
      ]
    }
  ]
},
  {
    "version": "66.0.0",
    "title": "Yogatik 66.0.0: Adaptive Model Controls",
    "date": "December 16, 2026",
    "codename": "Adaptive Model Controls",
    "isLatest": false,
    "highlights": [
      ["Responsive Context Meter", "Fit context and live token estimates to the composer window."],
      ["Model and Reasoning Controls", "Choose reasoning depth, browse all model modalities, and show or hide retired models."],
      ["Low-VRAM Video Rendering", "Select hybrid rendering on small GPUs, lower 4 GB clip settings, and explain rejected black output."],
      ["Cross-Platform Release", "Align web, desktop, browser, Android, and iOS at 66.0.0."]
    ],
    "sections": [
      {
        "category": "Model Controls",
        "items": [
          { "title": "Fit Context Usage to the Window", "description": "Keep token estimates compact and responsive in the chat composer." },
          { "title": "Choose Reasoning Depth", "description": "Expose model-supported reasoning effort levels in the composer." },
          { "title": "Browse the Complete Model Catalog", "description": "Include non-chat modalities and provide a retired-model visibility toggle." }
        ]
      },
      {
        "category": "Local Video Reliability",
        "items": [
          { "title": "Adapt Video Mode to GPU Memory", "description": "Use hybrid motion on unknown and 6 GB-and-under GPUs, with smaller settings on 4 GB hardware." },
          { "title": "Explain Invalid Video Output", "description": "Reject black clips and suggest recovery options without saving unusable footage." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Synchronize Version 66.0.0", "description": "Build the web app, desktop, standalone browser, Android, and iOS packages from one release." }
        ]
      }
    ]
  },
  {
    "version": "65.0.0",
    "title": "Yogatik 65.0.0: Cross-Platform Release",
    "date": "December 15, 2026",
    "codename": "Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Unified Release Version", "Align web, desktop, standalone browser, Android, and iOS metadata at 65.0.0."],
      ["Desktop and Mobile Builds", "Publish the Windows, macOS, Linux, Android, and iOS builds from the 65.0.0 release."]
    ],
    "sections": [
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 65.0.0." }
        ]
      }
    ]
  },
  {
    "version": "64.1.0",
    "title": "Yogatik 64.1.0: Video Generation & Stability",
    "date": "December 15, 2026",
    "codename": "Video Generation & Stability",
    "isLatest": false,
    "highlights": [
      ["Local Video Generation", "Add LTX-2 inference, VRAM-aware rendering, and model cleanup."],
      ["Audio and Tool Reliability", "Add voice profiles and repair schema and missing-file recovery."],
      ["Cross-Platform Release", "Align web, desktop, browser, Android, and iOS at 64.1.0."]
    ],
    "sections": [
      {
        "category": "Video Generation & Stability",
        "items": [
          { "title": "Improve Local Video Generation", "description": "Add the experimental LTX-2 pipeline and VRAM-aware rendering defaults." },
          { "title": "Improve Audio and Tool Recovery", "description": "Add character voice shaping and repair schema and missing-file recovery." },
          { "title": "Publish Cross-Platform Builds", "description": "Align release metadata and build desktop, browser, Android, and iOS packages at 64.1.0." }
        ]
      }
    ]
  },
  {
    "version": "63.5.0",
    "title": "Yogatik 63.5.0: Cross-Platform Release",
    "date": "December 14, 2026",
    "codename": "Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Release Version Sync", "Align current version metadata across the web app, desktop, standalone browser, Android, and iOS."],
      ["Desktop and Browser Packages", "Build the current release for Windows, macOS, and Linux."],
      ["Mobile Packages", "Build Android and iOS packages with matching release versions."]
    ],
    "sections": [
      {
        "category": "Cross-Platform Release",
        "items": [
          { "title": "Synchronize Current Versions", "description": "Align current version metadata across the web app, desktop, standalone browser, Android, and iOS at 63.5.0." },
          { "title": "Publish Desktop and Browser Builds", "description": "Build release packages for Windows, macOS, and Linux." },
          { "title": "Publish Mobile Builds", "description": "Build Android and iOS packages for the 63.5.0 release." }
        ]
      }
    ]
  },
  {
    "version": "63.4.0",
    "title": "Yogatik 63.4.0: Cross-Platform Release",
    "date": "December 14, 2026",
    "codename": "Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Release Version Sync", "Align current version metadata across the web app, desktop, standalone browser, Android, and iOS."],
      ["Desktop and Browser Packages", "Build the current release for Windows, macOS, and Linux."],
      ["Mobile Packages", "Build Android and iOS packages with matching release versions."]
    ],
    "sections": [
      {
        "category": "Cross-Platform Release",
        "items": [
          { "title": "Synchronize Current Versions", "description": "Align current version metadata across the web app, desktop, standalone browser, Android, and iOS at 63.4.0." },
          { "title": "Publish Desktop and Browser Builds", "description": "Build release packages for Windows, macOS, and Linux." },
          { "title": "Publish Mobile Builds", "description": "Build Android and iOS packages for the 63.4.0 release." }
        ]
      }
    ]
  },
  {
    "version": "63.3.0",
    "title": "Yogatik 63.3.0: Cross-Platform Refresh",
    "date": "December 14, 2026",
    "codename": "Cross-Platform Refresh",
    "isLatest": false,
    "highlights": [
      ["Release Version Sync", "Align current version metadata across the web app, desktop, standalone browser, Android, and iOS."],
      ["Desktop and Browser Packages", "Build the current release for Windows, macOS, and Linux."],
      ["Mobile Packages", "Build Android and iOS packages with matching release versions."]
    ],
    "sections": [
      {
        "category": "Cross-Platform Release",
        "items": [
          { "title": "Synchronize Current Versions", "description": "Align the web, desktop, browser, Android, and iOS version metadata at 63.3.0." },
          { "title": "Publish Desktop and Browser Builds", "description": "Build release packages for Windows, macOS, and Linux." },
          { "title": "Publish Mobile Builds", "description": "Build Android and iOS packages for the 63.3.0 release." }
        ]
      }
    ]
  },
  {
    "version": "63.2.0",
    "title": "Yogatik 63.2.0: Cross-Platform Release",
    "date": "December 14, 2026",
    "codename": "Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Desktop and Browser Builds", "Publish refreshed Yogatik desktop and standalone browser apps for Windows, macOS, and Linux."],
      ["Mobile Builds", "Publish refreshed Android and iOS packages."],
      ["Platform Version Sync", "Align the web app, desktop, browser, Android, and iOS versions at 63.2.0."]
    ],
    "sections": [
      {
        "category": "Cross-Platform Release",
        "items": [
          { "title": "Build Desktop and Browser Apps", "description": "Publish Yogatik and Yogatik Browser packages for Windows, macOS, and Linux." },
          { "title": "Build Mobile Apps", "description": "Publish Android and iOS packages with synchronized version metadata." },
          { "title": "Refresh Download Pages", "description": "Sync release manifests and platform download pages with the 63.2.0 assets." }
        ]
      }
    ]
  },
  {
    "version": "63.1.0",
    "title": "Yogatik 63.1.0: Video Pipeline Reliability",
    "date": "December 14, 2026",
    "codename": "Video Pipeline Reliability",
    "isLatest": false,
    "highlights": [
      ["Low-VRAM Temporal Models", "Detect LTX, FramePack, SkyReels, Pyramid Flow, Matrix-Game, and MotionCtrl when choosing full-motion on small GPUs."],
      ["Distributed Rendering", "Allow valid remote workers to render without local diffusion and document the worker API contract."],
      ["Audio and Task Safety", "Clean non-finite PCM samples and reject invalid concurrency instead of silently dropping tasks."],
      ["Cross-Platform Release", "Align web, desktop, browser, Android, and iOS metadata at 63.1.0."]
    ],
    "sections": [
      {
        "category": "Video Pipeline Reliability",
        "items": [
          { "title": "Recognize All Installed Temporal Models", "description": "Use full-motion mode when any supported temporal model is installed, including LTX, FramePack, SkyReels, Pyramid Flow, Matrix-Game, and MotionCtrl." },
          { "title": "Enable Worker-Only Rendering", "description": "Permit distributed HTTP(S) workers when local diffusion is unavailable, with a documented request and response contract." },
          { "title": "Validate Audio and Parallel Work", "description": "Replace invalid audio samples with silence and reject nonpositive task concurrency rather than returning incomplete results." },
          { "title": "Fix Local Video Option Defaults", "description": "Pass performance defaults through the tool schema and handler so they are defined and configurable." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 63.1.0." }
        ]
      }
    ]
  },
  {
    "version": "63.0.0",
    "title": "Yogatik 63.0.0: Fast Local Video Pipeline",
    "date": "December 14, 2026",
    "codename": "Fast Local Video Pipeline",
    "isLatest": false,
    "highlights": [
      ["Fast Local Diffusion", "Warm local diffusion automatically, use discrete GPUs when available, and apply faster generation defaults."],
      ["Multi-Model Video", "Add current temporal model presets, 4 GB full-motion support, distributed workers, and concise multi-shot scenes."],
      ["Audio and Render Pipeline", "Add offscreen rendering, bounded parallel tasks, -14 LUFS normalization, and character voice shaping."],
      ["Cross-Platform Release", "Align web, desktop, browser, Android, and iOS metadata at 63.0.0."]
    ],
    "sections": [
      {
        "category": "Local Video Generation",
        "items": [
          { "title": "Warm Diffusion and Use the Best GPU", "description": "Start local diffusion when the runtime is ready and ask Electron to prefer a high performance GPU." },
          { "title": "Generate Full-Motion Clips on Small GPUs", "description": "Allow temporal models to use full-motion mode on 4 GB GPUs, use prompt fallbacks, and avoid silent Canvas2D substitution when diffusion is unavailable." },
          { "title": "Add Temporal Model Presets and Distributed Workers", "description": "Expose AnimateDiff-Lightning, LTX, Wan 2.2, FramePack, SkyReels, Pyramid Flow, Matrix-Game, and MotionCtrl presets with round-robin clip dispatch." },
          { "title": "Improve Video Speed and Audio", "description": "Use fast-step, LCM, attention, cache, interpolation, and precision options; add offscreen canvas rendering, task concurrency, LUFS normalization, and voice shaping." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 63.0.0." }
        ]
      }
    ]
  },
  {
    "version": "62.0.0",
    "title": "Yogatik 62.0.0: Cross-Platform Release",
    "date": "December 14, 2026",
    "codename": "Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Version Alignment", "Synchronize the web, desktop, standalone browser, Android, and iOS releases at 62.0.0."]
    ],
    "sections": [
      {
        "category": "Platform Release",
        "items": [
          { "title": "Cross-Platform Version", "description": "Align desktop, browser, Android, iOS, and web release metadata at 62.0.0." }
        ]
      }
    ]
  },
  {
    "version": "61.0.0",
    "title": "Yogatik 61.0.0: Cross-Platform Release Validation",
    "date": "December 14, 2026",
    "codename": "Cross-Platform Release Validation",
    "isLatest": false,
    "highlights": [
      ["Mobile Release Validation", "Check Android and iOS app versions against the release tag before building."],
      ["Cross-Platform Version", "Synchronize web, desktop, browser, Android, and iOS metadata at 61.0.0."]
    ],
    "sections": [
      {
        "category": "Release Reliability",
        "items": [
          { "title": "Validate Mobile App Versions", "description": "Stop Android and iOS release jobs before packaging if the embedded app version does not match the release tag." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 61.0.0." }
        ]
      }
    ]
  },
  {
    "version": "60.0.0",
    "title": "Yogatik 60.0.0: Key Sync, Video Stability & App Reliability",
    "date": "December 12, 2026",
    "codename": "Key Sync, Video Stability & App Reliability",
    "isLatest": false,
    "highlights": [
      ["App Shell Reliability", "Restore state used by usage, provider sync, model selection, and fallback preference flows."],
      ["Provider Key Sync", "Persist the cloud backup choice reliably, sync existing keys when enabled, and report when a key stays local."],
      ["Small-GPU Video Stability", "Use full-precision DDIM at a tested 384x384, 8-frame profile on 4 GB GPUs; reject invalid or black output."],
      ["Cross-Platform Release", "Synchronize web, desktop, browser, Android, and iOS metadata at 60.0.0."]
    ],
    "sections": [
      {
        "category": "Reliability",
        "items": [
          { "title": "Restore App State Hooks", "description": "Keep usage updates, provider syncing, model selection, verification, and fallback preferences connected to their React state." },
          { "title": "Guard Image Media URLs", "description": "Accept only string URLs before checking schemes or rendering untrusted image and sticker results." }
        ]
      },
      {
        "category": "Provider Sync",
        "items": [
          { "title": "Reliable Key Backup Toggle", "description": "Write the visible setting and sync gate together, then back up existing keys when the user enables automatic sync." },
          { "title": "Visible Sync Results", "description": "Show whether keys were restored, backed up, or remain local, including custom providers." }
        ]
      },
      {
        "category": "Video Generation",
        "items": [
          { "title": "Stable Local Video Profile", "description": "Use full precision, linear DDIM, and bounded render settings on GPUs with 4 GB VRAM or less; reject invalid or black frames." },
          { "title": "Image Fallback and Validation", "description": "Retry unstable fp16 image renders in full precision and reject blank images instead of returning them as successful results." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 60.0.0." }
        ]
      }
    ]
  },
  {
    "version": "59.1.0",
    "title": "Yogatik 59.1.0: Chat & Workspace Improvements",
    "date": "December 12, 2026",
    "codename": "Chat & Workspace Improvements",
    "isLatest": false,
    "highlights": [
      ["Clearer Chat Names", "Give conversation titles more room in the sidebar and remove the duplicate folder badge beside each chat."],
      ["Workspace Tabs", "Keep Explorer, Search, and Changes in dedicated tabs while preserving each view's state."],
      ["Better File Search", "Search filenames or file contents, see clear result states, and open matches at the relevant line."],
      ["macOS Browser Builds", "Publish standalone Yogatik Browser ZIPs for both Apple Silicon and Intel Macs."],
      ["Cross-Platform Release", "Synchronize web, desktop, browser, Android, and iOS release metadata at 59.1.0."]
    ],
    "sections": [
      {
        "category": "Workspace Navigation",
        "items": [
          { "title": "Readable Conversation Titles", "description": "Use sidebar space for the chat title instead of repeating folder information beside the chat." },
          { "title": "Dedicated Workspace Tabs", "description": "Open Explorer, Search, and Changes in separate tabs and keep their state available." },
          { "title": "Filename and Content Search", "description": "Filter by file name or search inside files, then navigate directly to the matching line." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Apple Silicon Browser Archive", "description": "Build and publish both arm64 and x64 standalone browser ZIPs for macOS." },
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 59.1.0." }
        ]
      }
    ]
  },
  {
    "version": "59.0.0",
    "title": "Yogatik 59.0.0: Video Render Guardrails & Cross-Platform Stability",
    "date": "December 11, 2026",
    "codename": "Video Render Guardrails & Cross-Platform Stability",
    "isLatest": false,
    "highlights": [
      ["Video Render Validation", "Reject non-finite video output and completely black clips with an actionable error instead of saving an unusable MP4."],
      ["macOS Browser Packaging", "Build the standalone browser as a ZIP on hosted macOS runners to avoid the observed DMG detach failure."],
      ["Cross-Platform Version", "Synchronize web, desktop, browser, Android, and iOS release metadata at 59.0.0."]
    ],
    "sections": [
      {
        "category": "Video Reliability",
        "items": [
          { "title": "Reject Invalid Video Output", "description": "Check AnimateDiff latents before decoding and reject completely black frames so failed generations are not reported as successful clips." },
          { "title": "Actionable Render Errors", "description": "Report when the local model produces non-finite values or unusable black frames." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "macOS Browser Build", "description": "Package Yogatik Browser as a ZIP on the macOS CI runner to avoid the observed hdiutil DMG eject failure." },
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 59.0.0." }
        ]
      }
    ]
  },
  {
    "version": "58.0.0",
    "title": "Yogatik 58.0.0: Native AnimateDiff & Local Video Reliability",
    "date": "December 11, 2026",
    "codename": "Native AnimateDiff & Local Video Reliability",
    "isLatest": false,
    "highlights": [
      ["Built-in Local Video", "Run local AnimateDiff video generation through Yogatik's Diffusers engine without external workflow dependencies."],
      ["Faster Low-VRAM Renders", "Use a compact 384px, 8-step AnimateDiff fast profile and reuse loaded pipelines to reduce work per scene."],
      ["Reliable Local Setup", "Pin worker readiness checks to the selected loopback port and preserve model download progress and actionable errors."],
      ["Cross-Platform Release", "Synchronize web, desktop, browser, Android, and iOS version metadata at 58.0.0."]
    ],
    "sections": [
      {
        "category": "Video Generation",
        "items": [
          { "title": "Built-in AnimateDiff Engine", "description": "Generate text-to-video clips with the local PyTorch and Diffusers worker, without an external workflow server." },
          { "title": "Low-VRAM Fast Profile", "description": "Fit short AnimateDiff clips to smaller GPUs, use fewer inference steps, and loop a generated clip to cover longer scenes." },
          { "title": "Native Workflow Graphs", "description": "Keep Yogatik's own local node-graph workflow format for image and video generation." }
        ]
      },
      {
        "category": "Local Runtime Reliability",
        "items": [
          { "title": "Worker Startup", "description": "Probe the local diffusion worker on the port selected for that process, including when the default port is occupied." },
          { "title": "Model Setup Feedback", "description": "Show download progress and surface the model or runtime error returned by the local worker." },
          { "title": "Safe Image Results", "description": "Handle missing or non-string image URLs without crashing tool-result rendering." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Update web, desktop, standalone browser, Android, and iOS metadata to 58.0.0." }
        ]
      }
    ]
  },
  {
    "version": "57.0.0",
    "title": "Yogatik 57.0.0: Sticky Model Selection & Command Palette Polish",
    "date": "December 11, 2026",
    "codename": "Sticky Model Selection & Command Palette Polish",
    "isLatest": false,
    "highlights": [
      ["Sticky Model Choice", "Carry the active conversation's provider and model into new chats, including choices made in a fresh draft."],
      ["Fastest Model Picker", "Keep the measured fastest-model choice across new chats without adding a benchmark delay to every chat start."],
      ["Command Palette", "Align results to a consistent full-width layout and clarify search and keyboard controls."],
      ["Cross-Platform Release", "Synchronize web, desktop, browser, Android, and iOS version metadata at 57.0.0."]
    ],
    "sections": [
      {
        "category": "Chat & Navigation",
        "items": [
          { "title": "Sticky Model Selection", "description": "New chats use the most recently active conversation's provider and model; the explicit fastest-model picker also becomes the default." },
          { "title": "Command Palette Layout", "description": "Use aligned full-width results, a clearly inset search field, and grouped keyboard hints." }
        ]
      },
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Update the web app, desktop app, standalone browser, Android, and iOS to 57.0.0." }
        ]
      }
    ]
  },
  {
    "version": "56.0.0",
    "title": "Yogatik 56.0.0: Cross-Platform Release & Platform Sync",
    "date": "December 10, 2026",
    "codename": "Cross-Platform Release & Platform Sync",
    "isLatest": false,
    "highlights": [
      ["Cross-Platform Release", "Align the web app, desktop app, standalone browser, Android, and iOS at version 56.0.0."],
      ["Platform Sync", "Update version references across all platform entry points (web, desktop, browser, mobile, platforms page)."],
      ["Release Alignment", "Align release tag, service worker cache, and platform manifest to v56.0.0."]
    ],
    "sections": [
      {
        "category": "Platform Release",
        "items": [
          { "title": "Version Synchronization", "description": "Synchronize web, desktop, standalone browser, Android, and iOS metadata at 56.0.0." },
          { "title": "Platform Manifest", "description": "Update version references across all platform entry points." }
        ]
      }
    ]
  },
  {
    "version": "55.0.0",
    "title": "Yogatik 55.0.0: Workspace Tools & Video Pipeline Updates",
    "date": "December 10, 2026",
    "codename": "Workspace Tools & Video Pipeline Updates",
    "isLatest": false,
    "highlights": [
      ["Workspace Search and File Tools", "Improve local search and filesystem read, write, and edit workflows."],
      ["Local Video Routing", "Improve built-in video-model discovery and reuse engine status across scene generation."],
      ["Cross-Platform Release", "Align the web app, desktop app, standalone browser, Android, and iOS at version 55.0.0."]
    ],
    "sections": [
      {
        "category": "Workspace Tools",
        "items": [
          { "title": "Search and Filesystem", "description": "Improve workspace search and local file read, write, and edit tool behavior." }
        ]
      },
      {
        "category": "Video Generation",
        "items": [
          { "title": "Local Model Discovery", "description": "Recognize downloaded AnimateDiff motion adapters and reuse local-engine status across scene renders." },
          { "title": "Clearer Frame Interpolation", "description": "Label sparse still-frame interpolation accurately and use ComfyUI's image endpoint for its still-image fallback." }
        ]
      }
    ]
  },
  {
    "version": "53.0.0",
    "title": "Yogatik 53.0.0: Hybrid Video Generation & Cross-Platform Release",
    "date": "December 9, 2026",
    "codename": "Hybrid Video Generation & Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Built-in Diffusion Routing", "Generate scene art and temporal clips through Yogatik Local Diffusion, including installations without ComfyUI."],
      ["Hybrid Low-VRAM Video", "Use generated scene keyframes and camera motion for standard shots, reserving AnimateDiff for hero motion on smaller GPUs."],
      ["AnimateDiff Cadence and Caching", "Keep 16-frame clips at their intended frame rate and reuse model pipelines across continuation shots."],
      ["Cross-Platform Release", "Synchronize web, desktop, standalone browser, Android, and iOS metadata at version 53.0.0."]
    ],
    "sections": [
      {
        "category": "Video Generation",
        "items": [
          { "title": "Built-in Local Models", "description": "Use the bundled Diffusers runtime for generated scene images and local temporal clips." },
          { "title": "Low-VRAM Hybrid Mode", "description": "Compose generated keyframes with camera motion and limit expensive temporal inference to selected hero shots." },
          { "title": "Frame Cadence and Reuse", "description": "Keep AnimateDiff output at its requested frame rate and reuse loaded pipelines between clips." }
        ]
      },
      {
        "category": "Chat and Animation Studio",
        "items": [
          { "title": "Conversation Selection", "description": "Make the full conversation row select the corresponding chat." },
          { "title": "Timeline Input", "description": "Keep keyframe drag state consistent across redraws and touch input." }
        ]
      }
    ]
  },
  {
    "version": "51.0.0",
    "title": "Yogatik 51.0.0: Animation Studio & Native Temporal Video",
    "date": "December 9, 2026",
    "codename": "Animation Studio & Native Temporal Video",
    "isLatest": false,
    "highlights": [
      ["Animation Studio Workspace", "Add a dedicated studio window with improved timeline editing, image layers, canvas presets, and clearer local render controls."],
      ["Native Temporal Video", "Route local video generation to AnimateDiff/Wan text-to-video and SVD image-to-video, with reference chaining for longer scenes."],
      ["Local Engine Reliability", "Return actionable Python inference errors, handle occupied ports, and allow long temporal renders to finish."],
      ["Rust Desktop Acceleration", "Build and package the native Rust sidecar separately for Windows, macOS, and Linux."],
      ["Agent & Key Sync Fixes", "Return cloud key pull results consistently and prevent sub-agents from recursively delegating work."]
    ],
    "sections": [
      {
        "category": "Animation Studio & Video",
        "items": [
          { "title": "Dedicated Studio Window", "description": "Edit animation projects in a separate window with improved canvas and timeline controls." },
          { "title": "Temporal Model Routing", "description": "Choose Yogatik Local Diffusion or ComfyUI and route AnimateDiff, Wan, and SVD to compatible pipelines." },
          { "title": "Stable Local Rendering", "description": "Keep worker failures on the HTTP response, explain model errors, and chain short SVD windows across longer scenes." }
        ]
      },
      {
        "category": "Runtime & Agent Reliability",
        "items": [
          { "title": "Native Rust Sidecar in Desktop Builds", "description": "Build the optimized native accelerator on the matching Windows, macOS, or Linux runner before packaging." },
          { "title": "Cloud Key Sync and Agent Isolation", "description": "Return consistent pull results and disable recursive delegation tools for child agents." }
        ]
      }
    ]
  },
  {
    "version": "49.0.0",
    "title": "Yogatik 49.0.0: Multi-GPU, Autonomous Local Setup & Malformed-JSON Repair",
    "date": "December 8, 2026",
    "codename": "Multi-GPU, Autonomous Local Setup & Malformed-JSON Repair",
    "isLatest": false,
    "highlights": [
      ["Multi-GPU Local Compute: ", "Enumerates and utilizes all available GPUs across built-in Local Diffusion, ComfyUI, and Ollama."],
      ["Autonomous Local Runtime Setup: ", "Added local_runtime_setup so any LLM can install the Python .venv, start the server, and download models."],
      ["Resilient Video Render: ", "Added tryParseRelaxedJson and field recovery in video_render so malformed LLM scene JSON is repaired automatically."]
    ],
    "sections": [
      {
        "category": "Desktop & AI Runtime",
        "items": [
          { "title": "Multi-GPU Support", "description": "Added multi-GPU enumeration, balanced device_map loading, and OLLAMA_SCHED_SPREAD=1 across localDiffusionServer.py, localDiffusionDaemon.cjs, comfyDaemon.cjs, and ollamaDaemon.cjs." },
          { "title": "Autonomous Runtime & Model Setup", "description": "Added local_runtime_setup tool so LLMs can install the .venv runtime, start Local Diffusion, and download HuggingFace models." },
          { "title": "Video Render JSON Repair", "description": "Repaired trailing commas, Python literals, single quotes, and truncated braces in video_render scene inputs." }
        ]
      }
    ]
  },
  {
    "version": "48.0.0",
    "title": "Yogatik 48.0.0: Unrestricted Tools & Agents",
    "date": "December 8, 2026",
    "codename": "Unrestricted Tools & Agents",
    "isLatest": false,
    "highlights": [
      ["Unrestricted Tool Access: ", "Removed MAX_TOOLS_PER_REQUEST truncation, skill/agent tool allowlist filtering, and DEFAULT_DISABLED so every LLM sees all registered tools."],
      ["Unrestricted Agent Delegation: ", "Removed delegation budgets, round limits, and child-agent tool restrictions across spawn_agents, crew_orchestrator, and multi-LLM orchestration."]
    ],
    "sections": [
      {
        "category": "Tools & Agents",
        "items": [
          { "title": "Full Tool Exposure", "description": "Set MAX_TOOLS_PER_REQUEST to Infinity so every registered tool (video_render, media, FS, terminal, MCP) is available to every LLM." },
          { "title": "Unrestricted Skills & Agents", "description": "Removed active skill/agent allowlist filtering in agent.js and agentToolPermissions.js." },
          { "title": "Unbounded Orchestration", "description": "Removed delegation budgets and tool restrictions in spawnAgents.js, crewRunner.js, agentIsolation.js, and multiLlmOrchestrator.js." }
        ]
      }
    ]
  },
  {
    "version": "47.3.0",
    "title": "Yogatik 47.3.0: Desktop Launch, 2-Row Header & Parallel FS",
    "date": "December 8, 2026",
    "codename": "Desktop Launch, 2-Row Header & Parallel FS",
    "isLatest": false,
    "highlights": [
      ["Desktop Startup & Folder Picker", "Fixed Electron dialog import so post-install auto-launch and folder picking work reliably."],
      ["2-Row Header & Parallel FS", "Organized top-right controls into 2 clean rows and added parallel fs_search_replace and outline reads."]
    ],
    "sections": [
      {
        "category": "Desktop & Workspace",
        "items": [
          { "title": "Main Process & Folder Picker", "description": "Imported dialog in main.cjs so app.whenReady() registers all IPCs and opens the window." },
          { "title": "2-Row Header Controls", "description": "Grouped top-right utilities into 2 horizontal rows with unclipped Favorite Locations." },
          { "title": "Vast-Codebase FS Tools", "description": "Added parallel fs_batch_write, fs_batch_edit, fs_search_replace, and signatures_only outline reads." }
        ]
      }
    ]
  },
  {
    "version": "47.2.0",
    "title": "Yogatik 47.2.0: Chat Toolbar & Folder Picker",
    "date": "December 8, 2026",
    "codename": "Chat Toolbar & Folder Picker",
    "isLatest": false,
    "highlights": [
      [
        "Reliable Folder Picker",
        "Keep the per-chat working-folder menu visible and usable at the edge of the window."
      ],
      [
        "Clearer Chat Controls",
        "Remove the persistent edition badge and arrange chat actions into clear, dedicated rows."
      ],
      [
        "Cross-Platform Version Sync",
        "Align web, desktop, browser, Android, and iOS metadata at 47.2.0."
      ]
    ],
    "sections": [
      {
        "category": "Workspace & Navigation",
        "items": [
          { "title": "Chat Action Rows", "description": "Keep workspace columns, activity, and folder controls together in a dedicated lower row." },
          { "title": "Working Folder Picker", "description": "Keep per-chat folder controls visible at window edges and allow long folder lists to scroll." }
        ]
      }
    ]
  },
  {
    "version": "47.1.0",
    "title": "Yogatik 47.1.0: Live Calls & Creative Studio",
    "date": "December 8, 2026",
    "codename": "Live Calls & Creative Studio",
    "isLatest": false,
    "highlights": [
      ["Creative Studio Reliability", "Improve video production controls, audio generation, and render workflow reliability."],
      ["Live Call Coordination", "Improve live orchestration, session state, and audio interaction handling."],
      ["Cross-Platform Version Sync", "Align web, desktop, browser, Android, and iOS version metadata at 47.1.0."]
    ],
    "sections": [
      {
        "category": "Creative Studio",
        "items": [
          { "title": "Video and Audio Workflow", "description": "Improve video production controls, generated audio, and render handoff reliability." }
        ]
      },
      {
        "category": "Live Calls",
        "items": [
          { "title": "Session Coordination", "description": "Improve live orchestration, session state, and audio interaction handling." }
        ]
      }
    ]
  },
  {
    "version": "47.0.0",
    "title": "Yogatik 47.0.0: Detached Terminal & Cross-Platform Release",
    "date": "December 8, 2026",
    "codename": "Detached Terminal & Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Dedicated Terminal Window", "Open the shared per-chat terminal in its own desktop window without shrinking the chat."],
      ["Live Shared Output", "Watch commands stream in the terminal window and switch its timeline with the active chat."],
      ["Cross-Platform Version Sync", "Align web, desktop, browser, Android, and iOS version metadata at 47.0.0."]
    ]
  },
  {
    "version": "46.0.0",
    "title": "Yogatik 46.0.0: Filesystem Reliability & Cross-Platform Release",
    "date": "December 8, 2026",
    "codename": "Filesystem Reliability & Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Safer File Changes", "Reject stale writes and protect Git metadata during copy, move, and recursive delete operations."],
      ["Better Search & Listings", "Honor case and context search options, expose paged listing metadata, and preserve depth-zero file searches."],
      ["Cross-Platform Version Sync", "Align web, desktop, browser, Android, and iOS app metadata at 46.0.0."]
    ]
  },
  {
    "version": "45.4.0",
    "title": "Yogatik 45.4.0: UI/UX Polish & Cross-Platform Release",
    "date": "December 8, 2026",
    "codename": "UI/UX Polish & Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Header & Popover Fixes", "Fixed folder popover clipping and header wrapping when side panels are open."],
      ["Provider & Sidebar Polish", "Fixed unconfigured provider green-dot status, onboarding hero spacing, and footer link wrapping."]
    ],
    "sections": [
      {
        "category": "UI & UX Improvements",
        "items": [
          { "title": "Folder Popover & Header", "description": "Anchored folder picker cleanly and kept header controls aligned on one row." },
          { "title": "Provider Status Accuracy", "description": "Only show green connected status when an API key or local provider is ready." }
        ]
      }
    ]
  },
  {
    "version": "45.3.0",
    "title": "Yogatik 45.3.0: API Sync Reliability",
    "date": "December 7, 2026",
    "codename": "API Sync Reliability",
    "isLatest": false,
    "highlights": [
      ["Cloud Sync Rules", "Allow owner-scoped encrypted vault metadata updates in Firestore."],
      ["Safe Sync Failures", "Report read and write failures clearly and never overwrite cloud data after a failed read."],
      ["Cross-Platform Version Sync", "Align web, desktop, browser, Android, and iOS release metadata at 45.3.0."]
    ]
  },
  {
    "version": "45.2.0",
    "title": "Yogatik 45.2.0: Desktop Startup & Cross-Platform Release",
    "date": "December 7, 2026",
    "codename": "Desktop Stability & Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Electron Main-Process Fix", "Fixed speakTts and generateMusic scope in ttsDaemon.cjs and musicDaemon.cjs for clean desktop startup."],
      ["Synchronized 45.2.0", "Aligned web, desktop, standalone browser, Android, and iOS release metadata at 45.2.0."]
    ],
    "sections": [
      {
        "category": "Desktop & Cross-Platform Release",
        "items": [
          { "title": "Daemon Module Scope", "description": "Moved speakTts and generateMusic to module scope before module.exports." },
          { "title": "Version Sync 45.2.0", "description": "Updated all platform manifests, packages, and release workflows to 45.2.0." }
        ]
      }
    ]
  },
  {
    "version": "45.1.0",
    "title": "Yogatik 45.1.0: Web Bundle Stability, CSP & Layout Fixes",
    "date": "December 7, 2026",
    "codename": "Web Stability, CSP & Layout Release",
    "isLatest": false,
    "highlights": [
      ["Clean Chunk Splitting", "Resolved Rollup circular dependency between vendor-react and vendor-other for reliable web startup."],
      ["CSP & Layout Fixes", "Removed runtime CSP overwrite blocking local Ollama/LLM proxy and removed stray root FeaturePanel."]
    ],
    "sections": [
      {
        "category": "Stability & Cross-Platform Release",
        "items": [
          { "title": "Vite Chunk Isolation", "description": "Grouped react, react-dom, scheduler, and use-sync-external-store cleanly in vendor-react." },
          { "title": "CSP & UI Shell", "description": "Kept index.html / Firebase Hosting CSP intact and removed leaked root FeaturePanel below chat." }
        ]
      }
    ]
  },
  {
    "version": "45.0.0",
    "title": "Yogatik 45.0.0: Cross-Platform Release",
    "date": "December 7, 2026",
    "codename": "Cross-Platform Release",
    "isLatest": false,
    "highlights": [
      ["Synchronized App Versions", "Align the web app, desktop app, standalone browser, Android, and iOS release metadata at 45.0.0."],
      ["Updated Platform Downloads", "Point platform download pages at the 45.0.0 release assets once each build is published."]
    ],
    "sections": [
      {
        "category": "Cross-Platform Release",
        "items": [
          { "title": "Version Alignment", "description": "Keep web, desktop, browser, Android, and iOS version metadata in sync." },
          { "title": "Release Downloads", "description": "Use the matching release tag for desktop, browser, and mobile builds." }
        ]
      }
    ]
  },
  {
    "version": "44.0.0",
    "title": "Yogatik 44.0.0: Generalist 30 fps Video & ComfyUI Continuity",
    "date": "December 7, 2026",
    "codename": "Generalist 30 fps Video & ComfyUI Continuity",
    "isLatest": false,
    "highlights": [
      ["30 fps CFR Continuity Pipeline", "Enforce constant 30 fps timestamps, RIFE/minterpolate frame interpolation, last-frame ComfyUI conditioning, and deterministic seeds across shots."],
      ["Generalist Video Modes", "Create cinematic, documentary, anime, explainer, or source-clip videos from any prose script, screenplay, or storyboard with adaptive GPU/Ken Burns rendering and burnt-in SRT subtitles."],
      ["Audio Continuity & Mastering", "Add equal-power music crossfades, sidechain speech ducking, EBU R128 loudness normalization, and true-peak limiting across multi-scene renders."]
    ],
    "sections": [
      {
        "category": "Video & ComfyUI Pipeline",
        "items": [
          { "title": "30 fps Constant Frame Rate", "description": "Eliminate dropped/duplicated frames, double-encoding, and timestamp drift across ComfyUI and FFmpeg 9.1 exports." },
          { "title": "Visual Continuity & Transitions", "description": "Chain last-frame references, LoRA locks, camera-motion constraints, SSIM boundary validation, and optional xfade dissolves." },
          { "title": "Generalist Creation Modes", "description": "Support temporal video diffusion, single-frame ComfyUI + supersampled Ken Burns motion, source-clip slicing, and narrative prose script parsing." },
          { "title": "Synchronized Audio & Subtitles", "description": "Maintain timeline-accurate dialogue cues, sidechain-ducked beds, -16 LUFS normalization, and optional burnt-in SRT subtitles." }
        ]
      }
    ]
  },
  {
    "version": "43.0.0",
    "title": "Yogatik 43.0.0: Animation Studio Workflow",
    "date": "December 6, 2026",
    "codename": "Animation Studio Workflow",
    "isLatest": false,
    "highlights": [
      ["Standalone Studio Window", "Open Animation Studio in a dedicated desktop window, with a popup window on the web."],
      ["Timeline Editing", "Fit the full project, adjust timeline zoom, and scrub without accidentally changing keyframes."],
      ["Safer Creative Workflow", "Undo or redo edits, use playback shortcuts, and connect or start ComfyUI from the studio."]
    ],
    "sections": [
      {
        "category": "Animation Studio",
        "items": [
          { "title": "Dedicated Workspace", "description": "Open the studio in its own desktop window with a browser popup fallback." },
          { "title": "Timeline Zoom and Fit", "description": "Fit the full project duration or zoom into detailed keyframe work." },
          { "title": "Editing Safety", "description": "Undo and redo project edits, and drag the playhead without toggling keyframes." },
          { "title": "ComfyUI Connection", "description": "Choose a local installation or start ComfyUI from the render readiness panel." }
        ]
      }
    ]
  },
  {
    "version": "42.0.0",
    "title": "Yogatik 42.0.0: Agentic Multi-LLM Release",
    "date": "December 6, 2026",
    "codename": "Agentic Multi-LLM Release",
    "isLatest": false,
    "highlights": [
      ["Bounded Agent Delegation", "Let each selected model use tools and delegate specialist work with a shared per-turn budget and recursion guard."],
      ["Multi-Model Coordination", "Share lead-model evidence with reviewers and show per-model progress, results, and failures."],
      ["Cross-Platform Release", "Synchronize web, desktop, browser, Android, and iOS metadata and downloads at 42.0.0."]
    ],
    "sections": [
      {
        "category": "Orchestration & Release",
        "items": [
          { "title": "Tool-Enabled Model Runs", "description": "Selected candidates can use tools and bounded specialist agents when tools are enabled." },
          { "title": "Synchronized Platform Builds", "description": "Align web, desktop, browser, Android, and iOS version metadata at 42.0.0." },
          { "title": "Updated Download Pages", "description": "Point platform downloads and version labels to the v42.0.0 release." }
        ]
      }
    ]
  },
  {
    "version": "40.2.0",
    "title": "Yogatik 40.2.0: Live Token Usage & Release Sync",
    "date": "December 6, 2026",
    "codename": "Live Token Usage & Release Sync",
    "isLatest": false,
    "highlights": [
      ["Live Context & Token Usage", "Show a live context estimate and distinguish provider-reported input/output usage from estimates."],
      ["Provider Error Clarity", "Explain missing keys, access denials, and temporary provider outages while avoiding duplicate hosted Ollama CORS probes."],
      ["Multi-Platform Release", "Synchronize web, desktop, standalone browser, Android, and iOS build metadata at 40.2.0."]
    ],
    "sections": [
      {
        "category": "Reliability & Release",
        "items": [
          { "title": "Provider Usage Visibility", "description": "Display estimated context use separately from exact or partial token counts returned by model providers." },
          { "title": "Provider Diagnostics", "description": "Give actionable key and model access errors and reduce noisy hosted-browser requests to local Ollama." },
          { "title": "Synchronized Builds", "description": "Align the web, desktop, browser, Android, and iOS version metadata and download pages at 40.2.0." }
        ]
      }
    ]
  },
  {
    "version": "40.1.0",
    "title": "Yogatik 40.1.0: Composer Layout & Release Sync",
    "date": "December 6, 2026",
    "codename": "Composer Layout & Release Sync",
    "isLatest": false,
    "highlights": [
      ["Compact Composer", "Keep persona, RAG, and Multi-LLM controls together while placing review, voice, and send actions below the message field."],
      ["Multi-Platform Release Sync", "Align web, desktop, standalone browser, Android, and iOS version metadata at 40.1.0."],
      ["Release Pages", "Update platform and download pages to the 40.1.0 release." ]
    ],
    "sections": [
      {
        "category": "Release Improvements",
        "items": [
          { "title": "Compact Composer", "description": "Keep persona, RAG, and Multi-LLM controls together, with review, voice, and send actions beneath the message field." },
          { "title": "Synchronized Downloads", "description": "Align the web, desktop, standalone browser, Android, and iOS version metadata and release links at 40.1.0." }
        ]
      }
    ]
  },
  {
    "version": "40.0.0",
    "title": "Yogatik 40.0.0: Animation Studio Production",
    "date": "December 5, 2026",
    "codename": "Animation Studio Production",
    "isLatest": false,
    "highlights": [
      ["Animation Studio", "Plan characters and shots, keep portable projects, preview timed animatics, and review generated takes."],
      ["ComfyUI Shot Workflow", "Inspect desktop ComfyUI readiness, render approved takes, cancel jobs, and retain completed output."],
      ["Reference and Audio Finishing", "Embed character/storyboard references and mix dialogue-aware audio with ducked music and ambience."]
    ],
    "sections": [
      {
        "category": "Creative Production",
        "items": [
          { "title": "Portable Animation Projects", "description": "Save and share character bibles, storyboard references, shot plans, and take history." },
          { "title": "Shot Review and Render Control", "description": "Preview timed storyboards, inspect ComfyUI readiness, render approved shots, and cancel safely." },
          { "title": "Audio Finishing", "description": "Record and mix tracks with dialogue-aware music and ambience ducking." }
        ]
      }
    ]
  },
  {
    "version": "39.0.0",
    "title": "Yogatik 39.0.0: Coordinated Animation, Video & Audio",
    "date": "December 5, 2026",
    "codename": "Creative Media Production",
    "isLatest": false,
    "highlights": [
      ["ComfyUI Video and Audio", "Connect local ComfyUI motion workflows and generated audio tracks to a single narrated video render."],
      ["Generated Soundtracks", "Create original soundtrack prompts with the local MusicGen or Stable Audio service, mixed and ducked under narration."],
      ["Reliable Media Export", "Preview and reuse saved ComfyUI audio/video assets in the integrated media pipeline."]
    ],
    "sections": [
      {
        "category": "Creative Media",
        "items": [
          { "title": "ComfyUI Video and Audio", "description": "Combine ComfyUI video workflows and audio-generation outputs in the video composer." },
          { "title": "Generated Soundtracks", "description": "Generate prompted music locally and mix it with voice narration and transition effects." }
        ]
      }
    ]
  },
  {
    "version": "38.0.0",
    "title": "Yogatik 38.0.0: ComfyUI Video & Reliable Model Orchestration",
    "date": "December 5, 2026",
    "codename": "ComfyUI Video & Reliable Model Orchestration",
    "isLatest": false,
    "highlights": [
      ["Local ComfyUI Video", "Connect Yogatik to a local ComfyUI server and use its installed workflows for prompt-driven video generation."],
      ["More Reliable Multi-LLM Runs", "Run selected models concurrently across provider capacity, show per-model status, and keep completed answers when another run fails."],
      ["Chat-Level Controls", "Keep model and persona choices scoped to each conversation, with clear provider and model selection." ]
     ]
  },
  {
    "version": "37.0.0",
    "title": "Yogatik 37.0.0: Animation Production & Flexible Model Runs",
    "date": "December 4, 2026",
    "codename": "Animation Production & Flexible Model Runs",
    "isLatest": false,
    "highlights": [
      [
        "Long-Form Animation",
        "Render stories as ordered, resumable parts with recurring cast references, expressive action beats, and chained motion clips."
      ],
      [
        "Flexible Motion Generation",
        "Choose local ComfyUI or optionally use queued Fal Kling generation, with provider status, cancellation, and visible quality notes."
      ],
      [
        "Coordinated Model Runs",
        "Run selected models concurrently when provider capacity allows and retain completed answers while other runs finish."
      ]
    ],
    "sections": [
      {
        "category": "Animation Production",
        "items": [
          { "title": "Long-Form Animation", "description": "Render stories as ordered, resumable parts with recurring cast references, expressive action beats, and chained motion clips." },
          { "title": "Flexible Motion Generation", "description": "Choose local ComfyUI or optionally use queued Fal Kling generation, with provider status, cancellation, and visible quality notes." }
        ]
      },
      {
        "category": "Model Coordination",
        "items": [
          { "title": "Coordinated Model Runs", "description": "Run selected models concurrently when provider capacity allows and retain completed answers while other runs finish." }
        ]
      }
    ]
  },
  {
    "version": "36.3.0",
    "title": "Yogatik 36.3.0: Model Activity & Research",
    "date": "December 3, 2026",
    "codename": "Model Activity & Research",
    "isLatest": false,
    "highlights": [
      [
        "Live Model Runs",
        "See each model’s role, status and tool calls in Thinking & actions."
      ],
      [
        "Search Evidence",
        "Carry search outcomes and source excerpts through synthesis, with separate messages for empty searches and unreadable pages."
      ],
      [
        "Responsive Queues",
        "Resume queued calls when provider capacity becomes available and cancel queued waits when the turn stops."
      ]
    ]
  },
  {
    "version": "36.2.0",
    "title": "Yogatik 36.2.0: Adaptive Orchestration & Model Catalogs",
    "date": "December 3, 2026",
    "codename": "Adaptive Orchestration & Model Catalogs",
    "isLatest": false,
    "highlights": [
      [
        "Provider Catalogs",
        "Refresh individual provider catalogs, browse all returned Claude model pages, and see when provider credentials are needed."
      ],
      [
        "Responsive Orchestration",
        "Choose models in a dialog that fits narrow screens and see progress as models complete."
      ],
      [
        "Adaptive Scheduling",
        "Queue calls to the same provider, run different providers concurrently, and preserve completed answers when synthesis fails."
      ]
    ]
  },
  {
    "version": "36.1.0",
    "title": "Yogatik 36.1.0: Live Search & Native Tool Reliability",
    "date": "December 3, 2026",
    "codename": "Live Search & Native Tool Reliability",
    "isLatest": false,
    "highlights": [
      [
        "Live Search Reliability",
        "Route browser search through the proxy allowlist and remove rate-limited RSS and repository-search fallbacks from general tech news."
      ],
      [
        "Visible Proxy Errors",
        "Return CORS headers on proxy errors so authentication failures, blocked hosts, and upstream outages can be reported clearly."
      ],
      [
        "Native NVIDIA Tool Calls",
        "Enable native function calling for documented Nemotron 3.5 and Qwen 3.5 NIM model endpoints."
      ]
    ]
  },
  {
    "version": "36.0.0",
    "title": "Yogatik 36.0.0: Chat Workspace & Orchestration Refresh",
    "date": "December 3, 2026",
    "codename": "Chat Workspace & Orchestration Refresh",
    "isLatest": false,
    "highlights": [
      [
        "Chat Composer Layout",
        "Moved orchestration controls into the composer toolbar and clarified the writing and send area."
      ],
      [
        "Safer Multi-Model Tools",
        "Passes tool, search, image, and workspace context through orchestration while limiting parallel tool execution to one model."
      ],
      [
        "Responsive Modules",
        "Improved picker and shared panel spacing across chat, settings, agents, billing, and diagnostics."
      ],
      [
        "Desktop, Browser & Mobile",
        "Aligned app metadata and release pages at version 36.0.0."
      ]
    ]
  },
  {
    "version": "35.1.0",
    "title": "Yogatik 35.1.0: Platform Release",
    "date": "December 3, 2026",
    "isLatest": false,
    "highlights": [
      "Updated Yogatik web, desktop, browser, and mobile applications to version 35.1.0",
      "Refreshed platform release metadata and builds"
    ],
    "sections": []
  },
  {
    "version": "35.0.0",
    "title": "Yogatik 35.0.0: Multi-LLM Orchestration UX, Full Tool Access & Real-Time Synthesis",
    "date": "December 3, 2026",
    "isLatest": false,
    "highlights": [
      "Multi-LLM Orchestration UX: Real-time per-model progress chips, synthesis phase spinner, and streaming model attribution in chat",
      "Full Tool Access in Orchestration: spawn_agents, crew_orchestrator, web_search, code_execute, fs_*, terminal_run, browser_control all available per model",
      "No Forced Limits: Removed forced disable of spawn_agents/crew_orchestrator — shared agentPool budget protects providers instead",
      "Real-Time Synthesis: Streaming model attribution with per-token model labels, synthesis phase indicator, per-model latency display"
    ],
    "sections": [
      {
        "category": "🧠 Multi-LLM Orchestration",
        "items": [
          {
            "title": "Per-Model Progress Chips",
            "description": "Live status per model: streaming (animated pulse), done (with latency), failed, pending — all visible during orchestration."
          },
          {
            "title": "Synthesis Phase Indicator",
            "description": "Animated spinner with completed/total count shows when judge model merges responses."
          }
        ]
      },
      {
        "category": "🛠️ Full Tool Access",
        "items": [
          {
            "title": "spawn_agents & crew_orchestrator Unlocked",
            "description": "Removed forced disable. Each orchestrated model can delegate to specialist sub-agents and run multi-agent workflows."
          },
          {
            "title": "Shared agentPool Budget",
            "description": "Global concurrency ceiling (default 16) protects providers from rate-limit storms across all models and sub-agents."
          }
        ]
      }
    ]
  },
  {
    "version": "34.3.0",
    "title": "Yogatik 34.3.0: Torrent Anti-Stall, Safe Peer Recycling & TCP+uTP Reachability",
    "date": "December 3, 2026",
    "isLatest": false,
    "highlights": [
      "Safe Peer Recycling: Only drops choked 0 B/s wires when replacement peers are queued, preventing partial swarms (64%–80%) from shrinking to 0 peers",
      "Tracker Rate-Limit Protection & TCP+uTP Reachability: Backed off background tracker re-announces to 5m and restored uTP+TCP fallback for NAT-restricted seeders",
      "Multi-Platform 34.3.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "⚡ Torrent Completion & Swarm Stability",
        "items": [
          {
            "title": "Queue-Guarded Peer Recycling",
            "description": "Preserves live connections on small or partial swarms unless queued replacement peers are available."
          },
          {
            "title": "Tracker Backoff & NAT Reachability",
            "description": "Respects 5-minute tracker announce intervals and enables TCP+uTP fallback to reach firewalled seeders."
          }
        ]
      }
    ]
  },
  {
    "version": "33.1.0",
    "title": "Yogatik 33.1.0: TCP Fast-Path Torrent Engine & Multi-Platform Release",
    "date": "December 2, 2026",
    "isLatest": false,
    "highlights": [
      "TCP Fast-Path BitTorrent Engine: Disabled uTP (utp: false) so WebTorrent connects directly over TCP without 5s UDP timeouts or LEDBAT throttling",
      "Aggressive Stalled-Peer Recycling & Swarm Capacity: Raised connection ceiling to 500, expanded upload reciprocation slots (10–16), and added 15s auto-recycling for choked and <1 KB/s trickling wires",
      "Multi-Platform 33.1.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "⚡ Torrent Speed & Swarm Optimization",
        "items": [
          {
            "title": "TCP-First Peer Connections",
            "description": "Removed UDP uTP bottleneck so IPv4 peers connect immediately via TCP with TCP_NODELAY."
          },
          {
            "title": "15s Stalled-Wire Recycling & 500 Conns",
            "description": "Drops choked and <1 KB/s trickling wires faster while increasing upload slots for better tit-for-tat reciprocation."
          }
        ]
      }
    ]
  },
  {
    "version": "33.0.0",
    "title": "Yogatik 33.0.0: ACP Drivers, Git Checkpoints, Remote WebSocket & Developer Suite",
    "date": "December 2, 2026",
    "isLatest": false,
    "highlights": [
      "Local CLI & ACP v1/v2 Drivers: Persistent bidirectional pipes, permission replies, and isolated profiles across opencode, kiro, pi, cursor, acp, claude, codex, and grok",
      "Portable Handoffs, Queue vs Steer & Prompt Stash: Cross-provider context handoffs, mid-turn queue/steer mode toggle, and per-chat prompt stash",
      "Git Checkpoints, Worktree Threads & Diff Review: Hidden refs/yogatik/checkpoints snapshots, Split/Unified diff search, inline review chips, and .yogatik/config.json project actions",
      "Remote Control, Browser Picker & Self-Triage: RFC-6455 /ws, 24h Guest Links, HTTP /mcp server, masked request_secret prompts, Browser DOM element picker, Ctrl/Cmd+Shift+S snapshots, and CLI triage",
      "Multi-Platform 33.0.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🚀 Major Platform & Agent Upgrades",
        "items": [
          {
            "title": "ACP Drivers, Git Checkpoints & Diff Review",
            "description": "Bidirectional ACP v1/v2 engines, hidden Git ref checkpoints, worktree thread management, and Split diff review with inline comment chips."
          },
          {
            "title": "Remote Control, Privacy & Triage",
            "description": "Upgraded WebSocket/Guest Links/HTTP MCP server, masked secret prompts, Browser element picker & viewport presets, terminal replay, and AI self-triage."
          }
        ]
      }
    ]
  },
  {
    "version": "32.3.0",
    "title": "Yogatik 32.3.0: Torrent Anti-Freeze & High-Speed Swarm Tuning",
    "date": "December 2, 2026",
    "isLatest": false,
    "highlights": [
      "Eliminated Torrent UI Freezes: Removed 12s tracker storms on active swarms, made file deletion async, throttled block callbacks, fixed flex scrolling, and hid modal-only controls in standalone windows",
      "Faster P2P Throughput: Upgraded RAM chunk cache to 1024 slots, raised web-seed concurrency to 32, focused upload reciprocation slots to 8, and accelerated stalled-peer recycling to 15s",
      "Multi-Platform 32.3.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "⚡ Torrent Speed & Stability",
        "items": [
          {
            "title": "Responsive Standalone Downloader",
            "description": "Fixed event-loop stalls, async file deletion, scroll container flex sizing, and standalone window buttons."
          },
          {
            "title": "High-Throughput Swarm Engine",
            "description": "Increased cache to 1024 slots, streamlined Tier-1 trackers, and tuned upload/recycle parameters for faster downloads."
          }
        ]
      }
    ]
  },
  {
    "version": "32.2.0",
    "title": "Yogatik 32.2.0: Fixed React Error #310 Hooks Crash in App.jsx",
    "date": "December 2, 2026",
    "isLatest": false,
    "highlights": [
      "React #310 Crash Fix: Removed nested useCallback calls inside makeOnEdit and makeOnResume in App.jsx and verified zero react-hooks/rules-of-hooks or no-undef errors across frontend/src",
      "Multi-Platform 32.2.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🐛 Stability Fix",
        "items": [
          {
            "title": "Eliminated Conditional Hooks Crash (#310)",
            "description": "Removed makeOnEdit/makeOnResume hook factories called inside message rendering so hook order remains strictly invariant across renders."
          }
        ]
      }
    ]
  },
  {
    "version": "32.1.0",
    "title": "Yogatik 32.1.0: Fixed Electron IPC Handler Registration for Torrent & Daemons",
    "date": "December 2, 2026",
    "isLatest": false,
    "highlights": [
      "Torrent IPC Fix: Replaced dynamic import() with synchronous require() in Electron main.cjs and registered torrent:* handlers immediately so torrent:add and torrent:list never fail with 'No handler registered'",
      "Isolated Startup Registrations: Wrapped every setImmediate IPC registration in safeReg() so one module error never blocks Browser, Ollama, ComfyUI, Music, TTS, Cast, or Video Studio IPC",
      "Multi-Platform 32.1.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🐛 Desktop IPC & Torrent Fix",
        "items": [
          {
            "title": "Guaranteed Torrent & Daemon IPC Registration",
            "description": "Switched main.cjs daemon loaders from async import() inside app.asar to synchronous require() and registered torrent:* alongside toolWindows before any window loads."
          }
        ]
      }
    ]
  },
  {
    "version": "32.0.0",
    "title": "Yogatik 32.0.0: Major Stability, Torrent Window & Resilient Release Suite",
    "date": "December 2, 2026",
    "isLatest": false,
    "highlights": [
      "Full Stability & Crash Fixes: Fixed App.jsx TDZ initialization, missing React/ReactDOM imports, and ActivityPanel named export so Thinking & actions opens cleanly",
      "Torrent Dedicated Window & Live Sync: Fixed Electron tool-window registration, pop-out state forwarding, Base32 magnet matching, and instant swarm broadcasts",
      "Direct Provider Execution & Cleaner UI: Removed client-side circuit breaker blocking, fixed clipped composer/sidebar controls, and streamlined the header",
      "Resilient CI Release Uploads: Added per-asset retry logic in electron-release.yml to recover from transient GitHub upload connection drops",
      "Multi-Platform 32.0.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🚀 Release 32.0.0 Highlights",
        "items": [
          {
            "title": "Crash-Free Startup & Panels",
            "description": "Resolved TDZ, missing React imports, and ActivityPanel export mismatches across Web and Electron."
          },
          {
            "title": "Native Torrent Pop-Out & Swarm Sync",
            "description": "Dedicated Torrent Downloader window opens reliably with instant transfer updates."
          },
          {
            "title": "Resilient Release Pipeline",
            "description": "Added per-file retry logic to GitHub release asset uploads across Windows, macOS, and Linux."
          }
        ]
      }
    ]
  },
  {
    "version": "31.4.0",
    "title": "Yogatik 31.4.0: ActivityPanel Export Fix, Torrent Pop-Out Window & Live Swarm Sync",
    "date": "December 2, 2026",
    "isLatest": false,
    "highlights": [
      "Thinking & Actions Panel Fix: Restored named ActivityPanel export in ActivityPanel.jsx so opening the panel never crashes",
      "Dedicated Torrent Window Fix: Registered tool windows synchronously on startup, routed window popouts properly, and preserved entered magnet/folder params",
      "BitTorrent Swarm Sync: Added Base32 magnet duplicate detection and immediate list broadcasts on metadata, pause, resume, and remove",
      "Multi-Platform 31.4.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🐛 Stability & Desktop Fixes",
        "items": [
          {
            "title": "Fixed Thinking & Actions Render Crash",
            "description": "Exported ActivityPanel as both named and default export to match App.jsx lazy loading."
          },
          {
            "title": "Fixed Torrent Dedicated Window & Live Sync",
            "description": "Registered toolWindows IPC early, routed pop-out actions cleanly, and broadcast live torrent state changes immediately."
          }
        ]
      }
    ]
  },
  {
    "version": "31.3.0",
    "title": "Yogatik 31.3.0: Always Show Selected Folder Name in Header",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Header Folder Indicator: Always displays the active folder name in the header folder button even when it matches the chat title",
      "Multi-Platform 31.3.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "✨ UI Polish",
        "items": [
          {
            "title": "Explicit Folder Name Display",
            "description": "Removed the title-matching override so the selected working folder name always remains visible in the header pill."
          }
        ]
      }
    ]
  },
  {
    "version": "31.2.0",
    "title": "Yogatik 31.2.0: Complete React Import & TDZ Startup Fixes",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Missing React Imports Fixed: Added useDeferredValue, startTransition, and ReactDOM imports in App.jsx after full no-undef ESLint verification",
      "Startup TDZ Fix: Verified zero initialization-order or undefined symbol errors across App.jsx",
      "Clean Composer & Direct Provider Routing: Includes v31.0/v31.1 UI polish and direct provider execution without client circuit-breaker blocks",
      "Multi-Platform 31.2.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🐛 Stability & Build Verification",
        "items": [
          {
            "title": "Restored Missing Imports in App.jsx",
            "description": "Imported useDeferredValue, startTransition, and ReactDOM to resolve startup ReferenceError crashes."
          }
        ]
      }
    ]
  },
  {
    "version": "31.1.0",
    "title": "Yogatik 31.1.0: Startup TDZ Crash Fix, Clean Composer & Direct Provider Routing",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Startup Render Fix: Resolved the 'Cannot access Du before initialization' TDZ crash by reordering handleLoadLocalModel after regenerate in App.jsx",
      "Direct Provider Execution: Removed client-side circuit breaker and token-bucket rate limiter blocking so requests reach providers cleanly",
      "Streamlined Composer & Header UI: Fixed placeholder clipping, removed duplicate composer/header controls, and compacted vertical spacing",
      "Multi-Platform 31.1.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🐛 Stability & UI Fixes",
        "items": [
          {
            "title": "Eliminated Startup TDZ Crash",
            "description": "Moved handleLoadLocalModel declaration after refreshModels and regenerate so production bundles initialize without ReferenceError."
          },
          {
            "title": "Cleaner Composer & Actionable Error Cards",
            "description": "Fixed clipped placeholder text, removed duplicate controls, and surfaced concise technical previews with Auto-Pick Model recovery."
          }
        ]
      }
    ]
  },
  {
    "version": "31.0.0",
    "title": "Yogatik 31.0.0: Clean Composer, Streamlined Header & Reliable Provider Routing",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Direct Provider Execution: Removed client-side circuit breaker and token-bucket rate limiter blocking so requests reach providers cleanly",
      "Streamlined Composer & Header UI: Fixed placeholder clipping, removed duplicate composer/header controls, and compacted vertical spacing",
      "Improved Error Diagnostics: Surfaced one-line technical error previews and one-click Auto-Pick Model recovery across all provider errors",
      "Multi-Platform 31.0.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "✨ UI, Reliability & Provider Routing",
        "items": [
          {
            "title": "Unblocked Provider Execution",
            "description": "Removed client-side circuit breaker cooldown blocks and bucket throttling in llm.js."
          },
          {
            "title": "Cleaner Composer, Sidebar & Header",
            "description": "Fixed clipped textarea placeholder and sidebar selector alignment, deduplicated header/composer controls, and tightened composer spacing."
          },
          {
            "title": "Actionable Error Cards",
            "description": "Added concise error previews in Technical Diagnostics and made Auto-Pick Model available on all execution errors."
          }
        ]
      }
    ]
  },
  {
    "version": "30.3.0",
    "title": "Yogatik 30.3.0: Last-Message Edit/Undo, No Canned Replies & Nudge Resilience",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Last-Message Edit & Undo: Edit or undo only your last message to retype mistakes, with a toast Undo action to restore the removed turn",
      "Removed Canned Auto-Replies: Prompts like 'continue' now route directly to the AI model instead of returning hardcoded reflex text",
      "Empty-Retry Nudge Resilience: Active agent nudge retries no longer exit early on empty responses",
      "Multi-Platform 30.3.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "✨ Chat & Agent UX",
        "items": [
          {
            "title": "Last-Message Edit & Undo",
            "description": "Fixed MessageBubble memoization for onEdit, restricted editing to the last user message, and added an Undo toast action to restore rewound turns."
          },
          {
            "title": "Direct Model Routing for Continuations",
            "description": "Removed reflexEngine auto-replies from normal chat and continuation prompts so 'continue' always reaches the model."
          }
        ]
      }
    ]
  },
  {
    "version": "30.2.0",
    "title": "Yogatik 30.2.0: Resilient 10x Agent Retry & Backoff",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "10x Agent Stall-Recovery Retries: Increased MAX_NUDGE_RETRIES to 10 with +5s progressive backoff per retry (5s, 10s, 15s, ..., 50s) and instant AbortSignal cancellation",
      "Multi-Platform 30.2.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "⚡ Agent Reliability",
        "items": [
          {
            "title": "10x Nudge Retries with +5s Progressive Backoff",
            "description": "Agent stall recovery now retries up to 10 times with a +5s increasing delay after each attempt and live countdown status."
          }
        ]
      }
    ]
  },
  {
    "version": "30.1.0",
    "title": "Yogatik 30.1.0: Desktop Startup, Firestore Key Sync & Agent Recovery",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Desktop Startup & CSP Fix: Restored registerDisplayMediaHandler export and Vite/WASM-compatible CSP directives in electron/security.cjs",
      "Firestore API Key Sync & Regression Guards: Updated firestore.rules for apiKeys/profile/subcollections with automated regression tests",
      "Multi-Platform 30.1.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "🛡️ Stability & Security",
        "items": [
          {
            "title": "Electron Startup & Export Integrity Guard",
            "description": "Fixed missing registerDisplayMediaHandler export in security.cjs and added electronSecurity.test.js to prevent missing main-process exports."
          },
          {
            "title": "Firestore Key Sync & Rules Guard",
            "description": "Fixed /users/{userId} update rules for apiKeys/profile and subcollections, backed by firestoreRules.test.js."
          }
        ]
      }
    ]
  },
  {
    "version": "30.0.0",
    "title": "Yogatik 30.0.0: Agent Stall Recovery & Multi-Platform Suite",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Autonomous Agent Stall Recovery: Detects transitional prose announcements (e.g. 'Now proceeding with...') and auto-nudges the model to emit the next tool calls instead of stopping mid-workflow",
      "Multi-Platform 30.0.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "⚡ Agent Reliability & Execution",
        "items": [
          {
            "title": "Transitional Prose Intent Detection & Auto-Nudge",
            "description": "Updated hasUnexecutedToolIntent and nudgeIntoAction so models that announce next steps in visible prose without emitting tool calls are automatically nudged to continue."
          }
        ]
      }
    ]
  },
  {
    "version": "29.0.0",
    "title": "Yogatik 29.0.0: Hireco Career Integration & Cognitive Pipeline",
    "date": "December 1, 2026",
    "isLatest": false,
    "highlights": [
      "Hireco Career Integration (hireco_jobs & MCP Server): Search 30,000+ live Hireco tech jobs, score resume/skill match %, inspect ATS links, and track applications locally or via Hireco API",
      "yogatik://hireco Deep Links: Launch Yogatik directly from Hireco job cards to tailor resumes, draft cover letters, or apply with browser automation",
      "Multi-Platform 29.0.0 Release: Synchronized builds across Web, Desktop (Windows/macOS/Linux), Yogatik Browser, and Mobile (Android/iOS)"
    ],
    "sections": [
      {
        "category": "💼 Hireco Career & Job Search Integration",
        "items": [
          {
            "title": "hireco_jobs Built-in Tool & stdio MCP Server",
            "description": "Added hireco_jobs (search, match, get, stats, track) plus scripts/hireco-mcp-server.mjs for direct integration with https://hireco-jobs.web.app/."
          },
          {
            "title": "yogatik://hireco Deep-Link Workflow",
            "description": "Open any Hireco job directly in Yogatik Desktop via yogatik://hireco?jobId=...&intent=tailor|apply."
          }
        ]
      }
    ]
  },
  {
    "version": "28.0.0",
    "title": "Yogatik 28.0.0: Universal Document Reading & Creation Skills",
    "date": "November 27, 2026",
    "isLatest": false,
    "highlights": [
      "Layout-Aware & Hybrid PDF Reading: Reconstructs lines, paragraphs, and tabular columns from PDF coordinates, extracts metadata/outline, supports startPage/endPage pagination, and runs per-page OCR fallback on scanned pages",
      "Expanded Multi-Format Extractors & doc_read: Added support for Excel (.xlsx/.xls/.xlsm/.xlsb/.ods) with Markdown tables & sheet filtering, Word/RTF/ODT (.docx lists/headers/footnotes/comments, .odt, .rtf), PowerPoint (.pptx paragraph grouping, tables, .odp), EPUB, and images (.png/.jpg/.jpeg/.webp/.svg)",
      "Markdown Outlining & 9 New Document Skills: Added Markdown heading outlining to fs_outline/fs_smart_read plus dedicated reading and creation skills & workflows for PDFs, Excel, Word, PowerPoint, Markdown, and images"
    ],
    "sections": [
      {
        "category": "📄 Document Reading & Creation",
        "items": [
          {
            "title": "Upgraded PDF, Office, Ebook & Image Readers",
            "description": "Layout-aware PDF extraction with per-page OCR fallback, Markdown-table Excel reading, paragraph-grouped PPTX slides, RTF/ODT/ODP/EPUB support, and workspace image reading via doc_read."
          },
          {
            "title": "Reading & Creation Skills Suite",
            "description": "Added 9 preset & catalog skills for reading and authoring PDFs, Excel workbooks, Word docs, PowerPoint decks, Markdown, diagrams, and images."
          }
        ]
      }
    ]
  },
  {
    "version": "27.0.0",
    "title": "Yogatik 27.0.0: Multi-Format 2D Animation Studio",
    "date": "November 27, 2026",
    "isLatest": false,
    "highlights": [
      "Aspect-Ratio Format Presets: Render 16:9 widescreen, 9:16 vertical Shorts/Reels/TikTok, 1:1 square, 4:3, and 21:9 cinema animations",
      "6 Rendering Styles & 5 New Environments: Neon, Cartoon, Blueprint, Retro CRT, Sketch, and Flat styles across Underwater, City, Sunset, Forest, and Chalkboard backdrops",
      "Expanded Themes & Transitions: Added Cyberpunk, Pastel, Retro, Forest, Crimson, and Gold themes plus Slide, Wipe, and Zoom scene transitions"
    ],
    "sections": [
      {
        "category": "🎬 Multi-Format 2D Animation",
        "items": [
          {
            "title": "Formats, Styles & Environments",
            "description": "Generate vertical 9:16, square 1:1, or widescreen 16:9/21:9 animations in Neon, Cartoon, Blueprint, or Retro styles across 10 animated environments."
          }
        ]
      }
    ]
  },
  {
    "version": "26.0.0",
    "title": "Yogatik 26.0.0: On-Device Video Generation & Voice-Over Upgrades",
    "date": "November 27, 2026",
    "isLatest": false,
    "highlights": [
      "Chunked Voice-Over & Exact Subtitles: Sentence/clause splitting for Kokoro-82M, natural pauses, exact measured subtitle cues, and per-scene voice/speed overrides",
      "Speech Loudness Normalization & Upbeat Bed: Active-RMS speech normalization with soft-knee peak limiting plus a new upbeat procedural soundtrack",
      "Visual Themes, Cross-Dissolves & New Scenes: 6 built-in themes (dark, light, ocean, emerald, sunset, midnight), split & steps scenes, and true inter-scene cross-dissolves"
    ],
    "sections": [
      {
        "category": "🎬 On-Device Video & Voice-Over",
        "items": [
          {
            "title": "Multi-Speaker & Long-Form Narration",
            "description": "Long narrations are chunked cleanly for Kokoro-82M, normalized for consistent loudness, and synced to exact measured subtitle cues."
          },
          {
            "title": "Themes, Split & Steps Layouts",
            "description": "Render videos with 6 visual themes, side-by-side split media/bullet slides, numbered step flows, and smooth cross-dissolve transitions."
          }
        ]
      }
    ]
  },
  {
    "version": "25.0.0",
    "title": "Yogatik 25.0.0: Native Rust Accelerator, Live Object Detection & Speech/Token Polish",
    "date": "November 27, 2026",
    "isLatest": false,
    "highlights": [
      "Native Rust Accelerator (yogatik-accel): Bundled optimized Rust stdio sidecar for Desktop with native AUDIO, DHASH, ROUTE, TOKENS, TOPK, and NMS kernels",
      "Live Object Detection Polish: Automatic WebGPU-to-WASM fallback for DETR/CLIP, bounding-box normalization, and temporal smoothing + hysteresis",
      "Speech Recognition & Token I/O: Noise-floor gating, Whisper hallucination filtering, continuous multi-sentence dictation, and accurate Input/Output token tracking"
    ],
    "sections": [
      {
        "category": "⚡ Native Rust Performance",
        "items": [
          {
            "title": "yogatik-accel Sidecar & Bridge",
            "description": "Compiled release Rust binary bundled via Electron extraResources with persistent stdio IPC and transparent JS fallbacks on Web/Mobile."
          }
        ]
      },
      {
        "category": "👁️ Vision, Speech & Tokens",
        "items": [
          {
            "title": "Steady Object HUD & WebGPU Fallback",
            "description": "Added DETR/CLIP WebGPU-to-WASM fallback, [0,1] box normalization, and temporal EMA smoothing in LiveView."
          },
          {
            "title": "Speech & Input/Output Token Accuracy",
            "description": "Filtered Whisper silence hallucinations, fixed continuous dictation buffering, and fixed Ollama/Anthropic token tracking without tool-result double-counting."
          }
        ]
      }
    ]
  },
  {
    "version": "24.0.0",
    "title": "Yogatik 24.0.0: Paperclip Agent Control Plane, Org Chart, Budgets & Heartbeats",
    "date": "November 27, 2026",
    "isLatest": false,
    "highlights": [
      "Paperclip Control Plane (Org Chart & Roles): Define reporting hierarchies (reportsTo), standing instructions, and department roles across Yogatik agents",
      "Per-Agent Budgets & Governance Approvals: Enforce USD spend caps on sub-agent/crew/heartbeat runs with auto-pause and a human-in-the-loop Approvals inbox",
      "Autonomous Heartbeats & Persistent Goal Board: Schedule or manually pulse agent check-ins over goal-aligned Kanban tasks with an immutable audit trail"
    ],
    "sections": [
      {
        "category": "🏢 Paperclip Control Plane",
        "items": [
          {
            "title": "Org Chart & Standing Instructions",
            "description": "Hierarchical agent reporting lines with cycle detection and role-level standing instructions injected into spawn_agents and crew_orchestrator runs."
          },
          {
            "title": "Budgets, Heartbeats & Approvals Inbox",
            "description": "Real-time per-agent spend accounting, scheduled heartbeat pulses, goal-linked persistent tasks, and governance approval gates."
          }
        ]
      }
    ]
  },
  {
    "version": "23.1.0",
    "title": "Yogatik 23.1.0: Chatbox Local Permissions Mode Selector & Console Hygiene",
    "date": "November 26, 2026",
    "isLatest": false,
    "highlights": [
      "Chatbox Local Permissions Selector: Toggle Request Review, Default, Auto, and Turbo modes directly from the composer bar",
      "Persistent Mode Enforcement: Permissions broker enforces per-mode rules for file writes, terminal commands, and recursive deletes",
      "Console & Network Hygiene: Cleaned up CSP meta directive, eliminated API favicon 404 probes, and added Ollama CORS probe cooldown"
    ],
    "sections": [
      {
        "category": "🛡️ Permissions & Composer",
        "items": [
          {
            "title": "Inline Local Permissions Mode Selector",
            "description": "Switch between Request Review, Default, Auto, and Turbo modes directly in the chatbox composer without opening Settings."
          },
          {
            "title": "Broker Enforcement & Audit Trail",
            "description": "Enforces permissionMode in permissions.js with fail-closed defaults and recursive delete protection even in Turbo mode."
          }
        ]
      }
    ]
  },
  {
    "version": "23.0.0",
    "title": "Yogatik 23.0.0: Live Point-and-Ask, WebGPU-to-WASM Speech Fallback & Multimodal HUD Polish",
    "date": "November 26, 2026",
    "isLatest": false,
    "highlights": [
      "Live Point-and-Ask & Transcript Composer: Tap any detected Object HUD bounding box to ask or read text about it, plus type messages directly in the Transcript drawer",
      "Multimodal Live Vision Fix & WebGPU-to-WASM Fallback: Fixed array userMessage crash in agent.js and added automatic CPU/WASM fallback for Whisper STT when GPUDevice.createBuffer fails",
      "Object HUD & Cockpit Polish: Per-class NMS deduplication, single unified telestration layer, interactive top status pills, keyboard shortcuts (M/C/V/Esc), and segmented tab styling"
    ],
    "sections": [
      {
        "category": "🎙️ Live Multimodal & Vision",
        "items": [
          {
            "title": "Point-and-Ask Object HUD",
            "description": "Tap any detected object bounding box to highlight it and trigger scoped Ask or Read Text prompts directly in the live session."
          },
          {
            "title": "WebGPU-to-WASM Speech Fallback",
            "description": "Added an upfront GPUDevice createBuffer probe in gpu.js and automatic WASM fallback in whisper.js so on-device speech never crashes on constrained drivers."
          },
          {
            "title": "Transcript Drawer Tabs & Quick Composer",
            "description": "Upgraded filter tabs with live item counts, added one-click Copy Full Transcript, and added a bottom text composer for Silent Live and noisy rooms."
          }
        ]
      }
    ]
  },
  {
    "version": "22.1.0",
    "title": "Yogatik 22.1.0: Per-Tool Live Settlement, Terminal Abort/Stdin Reliability & Prompted-Mode Guardrails",
    "date": "November 26, 2026",
    "isLatest": false,
    "highlights": [
      "Per-Tool Live Settlement: Fast tools like fs_read settle immediately in ActivityPanel instead of staying stuck behind slower parallel tools",
      "Terminal Abort & Stdin EOF: Wired AbortSignal into terminal_run and closed stdin immediately in terminalSession so stalled commands never hang",
      "Prompted-Mode & Watchdog Guardrails: Flagged/stripped corrupted JSON fences and removed hardcoded non-LLM fallback replies"
    ],
    "sections": [
      {
        "category": "⚡ Agent Loop & Tool Reliability",
        "items": [
          {
            "title": "Per-Tool Live Settlement",
            "description": "Each tool in a parallel round settles its status and result as soon as it finishes rather than waiting for the slowest tool in Promise.all."
          },
          {
            "title": "Terminal Abort & Stdin EOF",
            "description": "Added AbortSignal racing to terminal_run and stdio: ['ignore', 'pipe', 'pipe'] in Electron terminalSession so interactive prompts never hang."
          },
          {
            "title": "Prompted-Mode & Watchdog Cleanup",
            "description": "Detected and stripped malformed backtick JSON prefixes and removed hardcoded non-LLM automatic fallback replies."
          }
        ]
      }
    ]
  },
  {
    "version": "22.0.0",
    "title": "Yogatik 22.0.0: On-Device Object Detection, Chromium Privacy Stack & PDF/Theme Polish",
    "date": "November 25, 2026",
    "isLatest": false,
    "highlights": [
      "On-Device Semantic Object Detection (`detect_objects`): Integrated DETR bounding-box detection, optional CLIP zero-shot classification, and Tesseract OCR into a unified lazy-loaded tool",
      "Chromium Privacy Stack in Yogatik Browser: Added Encrypted DNS (DoH + ECH), opt-in CSP injection, isolated container sessions, and per-origin storage audit & wipe",
      "PDF & Document Generation Polish: Eliminated PDF text distortion, sanitized typography/emojis, and enhanced web & documentation file creation",
      "Light & Dark Theme Synchronization: Completed contrast polish across app, tabs, and browser new tab, and streamlined the composer by removing the floating tool status panel",
      "Multi-Platform 22.0.0 Synchronized Suite: Synchronized release binaries across Web, Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)"
    ],
    "sections": [
      {
        "category": "👁️ On-Device Vision & Agent Guardrails",
        "items": [
          {
            "title": "Unified detect_objects Tool",
            "description": "Semantic object detection and counting with on-device DETR, optional CLIP zero-shot scene labelling, and optional OCR in a single pass."
          },
          {
            "title": "Hardened Agent Reflex, Guardrails & Browser Control",
            "description": "Improved agent reach, response watchdog, LLM transport, and security guardrails across web and desktop."
          }
        ]
      },
      {
        "category": "🛡️ Yogatik Browser Privacy Stack",
        "items": [
          {
            "title": "Encrypted DNS, Container Sessions & Storage Audit",
            "description": "Added DoH + ECH switches, isolated persist:container sessions, opt-in CSP injection, tracking parameter stripping, and per-origin cookie/storage wipe."
          }
        ]
      },
      {
        "category": "🎨 Theme, UI & PDF Export Polish",
        "items": [
          {
            "title": "Clean PDF Output & Synchronized Themes",
            "description": "Fixed PDF text distortion and typography sanitization, synchronized light/dark design tokens, and cleaned up composer layout."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Synchronized Suite v22.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "21.0.0",
    "title": "Yogatik 21.0.0: Deep Space Minimal & Acrylic Glass Redesign, Turbo Tab Sync & Enhanced Page-Context AI",
    "date": "November 22, 2026",
    "isLatest": false,
    "highlights": [
      "Deep Space Minimal & Acrylic Glass UI: Ground-up redesign of Yogatik Studio and Yogatik Browser with cosmic dark backgrounds (#080b11), 24px acrylic blur, luminous cyan/amber accents, and sleek bento grids",
      "Multi-Tab Sync & Tab Group Engine: Re-engineered tab lifecycle with zero-stall synchronous group management, horizontal + tab controls, and self-healing storage",
      "Responsive New Tab Dashboard: Ultra-light tabular clock with live seconds, integrated privacy shield status, and multi-engine universal Omnibox with Tab cycling",
      "Multi-Platform 21.0.0 Synchronized Suite: Synchronized release binaries across Web, Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)"
    ],
    "sections": [
      {
        "category": "🌌 Deep Space Acrylic Glass Design",
        "items": [
          {
            "title": "Glassmorphism & Luminous Depth",
            "description": "Acrylic frosted navigation, floating omnibox with SSL security lock, and luminous bottom active indicator bars."
          },
          {
            "title": "Bento Grid Dashboard & Universal Engine Switcher",
            "description": "Interactive search engine cycling across DuckDuckGo, Google, Perplexity AI, YouTube, and Bing with responsive bento quick dials."
          }
        ]
      },
      {
        "category": "⚡ Synchronized Tab Management",
        "items": [
          {
            "title": "Zero-Stall Tab Lifecycle",
            "description": "Fixed asynchronous ID synchronization to ensure instant tab creation via Ctrl+T, toolbar +, and group actions without storage corruption."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Synchronized Suite v21.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "20.0.0",
    "title": "Yogatik 20.0.0: Blazing-Fast Turbo P2P Swarm Engine & Synchronized Multi-Platform Suite",
    "date": "November 21, 2026",
    "isLatest": false,
    "highlights": [
      "Blazing-Fast Turbo P2P Torrent Downloader: Overhauled swarm engine with 300 global connections, rarest-first piece scheduling, and 512-slot chunk RAM cache eliminating disk I/O bottlenecks",
      "Tier-1 High-Speed Trackers & Low-Latency Sockets: Added 25+ curated global UDP, HTTP, and WebSocket trackers with Nagle algorithm disabled (setNoDelay) and TCP keepalive for instant piece pipelining",
      "On-Demand Swarm Boost & Stalled Peer Recycling: One-click and automated swarm refresh that re-announces to all trackers/DHT and purges idle choked connections to connect fresh seeders",
      "Multi-Platform 20.0.0 Synchronized Suite: Synchronized release binaries across Web, Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)"
    ],
    "sections": [
      {
        "category": "⚡ Blazing-Fast P2P Torrent Engine",
        "items": [
          {
            "title": "Turbo P2P Swarm Architecture",
            "description": "Expanded connection pooling to 300 concurrent peers with uTP, PEX, LSD, and UPnP/NAT-PMP port forwarding for maximum swarm saturation."
          },
          {
            "title": "Rarest-First Distribution & 512-Slot RAM Buffer",
            "description": "Switched to rarest-first piece scheduling to utilize all peers simultaneously, backed by a 512-slot chunk memory cache preventing disk write stalls."
          },
          {
            "title": "Zero-Latency Socket Optimization & Swarm Boost",
            "description": "TCP setNoDelay eliminates packet buffering delays on BitTorrent protocol messages, paired with active peer recycling and on-demand tracker re-announcements."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Synchronized Suite v20.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "19.0.0",
    "title": "Yogatik 19.0.0: Unified Crash Resilience, Universal Vision Grounding & Cross-Platform Engine",
    "date": "November 13, 2026",
    "isLatest": false,
    "highlights": [
      "Crash Resilience & Safe Error Boundaries: Implemented React error boundaries across all message nodes and panels with automatic crash recovery, zero-blank UI states, and graceful fallback rendering",
      "Universal Vision Grounding: Standardized 0–1000 coordinate grounding, Set-of-Mark (SoM) overlays, adaptive gamma shadow lifting, and universal context normalization across multimodal LLMs",
      "Hardened Token Tracking & Context Telemetry: Accurate live token tracking, streaming usage breakdowns, and proactive compact history workflows across local and cloud models",
      "Multi-Platform 19.0.0 Suite: Synchronized release binaries across Web, Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb with hardened FUSE2/sandbox configs), Android (.apk), and iOS (.ipa)"
    ],
    "sections": [
      {
        "category": "🛡️ Crash Resilience & Reliability",
        "items": [
          {
            "title": "React Error Boundary Crash Protection",
            "description": "SafeBranch Error Boundaries guard all rendered message nodes, tools, and visual components, capturing runtime anomalies and preventing cascade unmounts."
          },
          {
            "title": "Hardened Token Tracking & Context Telemetry",
            "description": "Cross-platform token calculation with TextEncoder fallback, multi-turn history budget analysis, and one-click compact history triggers."
          }
        ]
      },
      {
        "category": "👁️ Universal Vision & Grounding",
        "items": [
          {
            "title": "Set-of-Mark (SoM) Visual Context Package",
            "description": "Unified bounding box normalization (0–1000 integer coordinates) and high-resolution visual grounding compatible with Claude, GPT, Gemini, and open-source models."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Synchronized Suite v19.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb with hardened Ubuntu 22.04 LTS compatibility), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "18.0.0",
    "title": "Yogatik 18.0.0: Universal Model-Agnostic Vision Pipeline, Set-of-Mark Grounding & WebLLM Edge Reasoning",
    "date": "November 12, 2026",
    "isLatest": false,
    "highlights": [
      "Universal Model-Agnostic Vision: Standardized 0–1000 coordinate grounding, Set-of-Mark (SoM) visual overlays, high-resolution zoomed crops, and power-law gamma shadow/contrast enhancement across all multimodal LLMs",
      "Edge WebLLM Reasoning Models: Added direct in-browser zero-server execution for DeepSeek-R1-Distill-Qwen, Phi-3.5-mini-instruct, and Qwen2.5-Coder",
      "Universal Document & File Extraction: Enhanced multi-format parsing with UTF-8/UTF-16 BOM tolerance, subtitle/transcript parsing (SRT, VTT, NDJSON, RST, TeX), and structured spreadsheet streaming",
      "Multi-Platform 18.0.0 Suite: Synchronized release binaries across Web, Windows, macOS, Linux, Android, and iOS with 100% Free Unrestricted Pro"
    ],
    "sections": [
      {
        "category": "👁️ Universal Vision & Grounding",
        "items": [
          {
            "title": "Universal Model-Agnostic Vision Pipeline",
            "description": "Standardized image pre-processing with EXIF auto-orientation, alpha channel flattening, dimension normalization (1024–1568px), and adaptive power-law gamma shadow lifting for dark screenshots."
          },
          {
            "title": "Set-of-Mark (SoM) & Normalized Coordinates",
            "description": "Automatic visual grounding overlaying numbered markers ([1], [2]) and passing normalized [0-1000] integer bounding boxes as ground-truth context to any vision LLM."
          }
        ]
      },
      {
        "category": "⚡ Local AI & File Intelligence",
        "items": [
          {
            "title": "Edge WebLLM Reasoning Suite",
            "description": "Expanded local in-browser model registry with DeepSeek-R1, Phi-3.5, and Qwen2.5-Coder for private client-side execution."
          },
          {
            "title": "Universal Document & Data Extraction",
            "description": "Unified document parser supporting multi-encoding BOMs, structured spreadsheets, subtitles, LaTeX, and high-accuracy OCR fallback."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Synchronized Suite v18.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "17.0.0",
    "title": "Yogatik 17.0.0: Intelligent Vision, High-Precision OCR & Multi-Platform Core",
    "date": "November 12, 2026",
    "isLatest": false,
    "highlights": [
      "Format-Aware Image Compression: Canvas 2D image processing with hardware-accelerated willReadFrequently, GIF animation/transparency preservation, and zero-dimension safety guards",
      "Robust Multi-Model OCR: Enhanced optical character recognition and document data extraction across scanned files, PDFs, and high-resolution images",
      "Resilient LLM Streaming: Fixed template evaluation ordering for native local Ollama models and robust multi-block Anthropic tool response extraction",
      "Multi-Platform 17.0.0 Suite: Synchronized release binaries across Web, Windows, macOS, Linux, Android, and iOS with 100% Free Unrestricted Pro"
    ],
    "sections": [
      {
        "category": "👁️ Vision & Document Intelligence",
        "items": [
          {
            "title": "Hardware-Accelerated Image Pre-Processing",
            "description": "Canvas 2D image reading operates with willReadFrequently context, preventing GPU readback stalls, and preserves animated GIFs and transparent PNGs intact."
          },
          {
            "title": "Connected Component Object Detection",
            "description": "Standalone fast pure-pixel object detection and connected-component analysis with bounding boxes for diagrams and UI screenshots."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Synchronized Suite v17.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "15.0.0",
    "title": "Yogatik 15.0.0: Adaptive Screen-Responsive Chat & Multi-Platform Suite",
    "date": "October 26, 2026",
    "isLatest": false,
    "highlights": [
      "Adaptive Fluid Chat Responses: Chat window responses dynamically expand to occupy full available width on wide/ultrawide displays when side panels are closed",
      "Unified Responsive Composer: Perfectly centered and aligned persona bar, context usage meter, suggestions, and input controls matching message width",
      "Multi-Platform 15.0.0 Synchronized Suite: Coordinated release binaries across Web, Windows, macOS, Linux, Android, and iOS",
      "Clean Console & Stability: Resolved all import TDZs and silenced background Ollama connection polling on Web"
    ],
    "sections": [
      {
        "category": "🎨 UI & Responsive Experience",
        "items": [
          {
            "title": "Adaptive Full-Width Chat Canvas",
            "description": "Messages fluidly adapt up to 1740px on large viewports when panels are tucked away, and gracefully slim down when side panels are docked."
          },
          {
            "title": "Centered Symmetrical Controls",
            "description": "Composer buttons, token meters, model switchers, and queued message banners maintain crisp horizontal alignment with the chat column."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Binaries v15.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "14.0.0",
    "title": "Yogatik 14.0.0: Free Unrestricted Pro & Open Community Development",
    "date": "October 26, 2026",
    "isLatest": false,
    "highlights": [
      "100% Free Unrestricted Pro for Everyone: Filesystem access, native terminal & shell execution, browser automation, sub-agents, and zero ads unlocked for all users without payment",
      "Voluntary Development Charity: Replaced mandatory paywalls with voluntary developer support donations via UPI, Card, and PayPal",
      "Zero Restrictions Architecture: Removed all trial expiration gates and locks across both web and native desktop environments",
      "Multi-Platform 14.0.0 Synchronized Suite: Coordinated release binaries across Web, Windows, macOS, Linux, Android, and iOS"
    ],
    "sections": [
      {
        "category": "✨ Unrestricted Pro Tier",
        "items": [
          {
            "title": "Zero-Cost Pro Access",
            "description": "Every user now has immediate, permanent access to all Pro features with no credit card or payment required."
          },
          {
            "title": "Voluntary Charity Donations",
            "description": "Optional development support via UPI Autopay, Card, and PayPal to fund server costs and open-source models."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Binaries v14.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "13.0.0",
    "title": "Yogatik 13.0.0: Next-Gen AI Agentic Assistant, Unified Live Studio & Multi-Platform Core",
    "date": "October 19, 2026",
    "isLatest": false,

    "highlights": [
      "Live Cockpit Redesign: Unified command bar, streamlined top status strip, secondary controls sheet, and dedicated artifact rail with full keyboard navigation",
      "Live Capture Quality: Camera torch support, hardware-true digital zoom (1-4x), stride-sampled focus scoring (sharpest-of-3 frames), and real-time battery/thermal monitoring",
      "Yogatik Browser Security Stack: Encrypted DNS (DoH + ECH), conservative CSP injection, cookie container tabs, and origin storage audit & wipe",
      "Post-Call Recap & Action Items: Post-call brief card with executive summaries, todo action items, artifacts created, and persistent session recap",
      "Unified Multi-Platform Suite: Seamless synchronization and standalone desktop, browser, and mobile builds (Windows, macOS, Linux, Android, iOS)"
    ],
    "sections": [
      {
        "category": "🎙️ Live Studio & Vision Cockpit",
        "items": [
          {
            "title": "Single-Bar Live Cockpit",
            "description": "Ergonomic command bar at the base of the viewport with secondary controls cleanly housed in an accessible sheaf dialog."
          },
          {
            "title": "Hardware-True Digital Zoom & Torch",
            "description": "Zoom plan that applies inside the grab canvas so vision models and OCR inspect magnified details directly, plus low-light torch detection."
          },
          {
            "title": "Sharpest-of-3 Auto-Focus",
            "description": "Laplacian variance stride sampling captures the sharpest frame over a 350ms window to eliminate motion blur and refocus noise."
          }
        ]
      },
      {
        "category": "🛡️ Standalone AI Browser & Privacy",
        "items": [
          {
            "title": "DNS over HTTPS (DoH) & ECH",
            "description": "Strict encrypted DNS queries with Cloudflare & Google fallbacks and Encrypted Client Hello preventing ISP-level SNI snooping."
          },
          {
            "title": "Container Tabs & Storage Audit",
            "description": "Isolated cookie sessions per container and granular origin storage inspection with targeted origin wipe capabilities."
          }
        ]
      },
      {
        "category": "📱 Multi-Platform Releases",
        "items": [
          {
            "title": "Desktop & Mobile Binaries v13.0.0",
            "description": "Synchronized release binaries for Windows (.exe), macOS (.dmg/.zip), Linux (.AppImage/.deb), Android (.apk), and iOS (.ipa)."
          }
        ]
      }
    ]
  },
  {
    "version": "12.4.0",
    "title": "Yogatik 12.4.0: Native Android & iOS Mobile Apps, Mobile Download Hub & Version Sync",
    "date": "October 3, 2026",
    "isLatest": false,
    "highlights": [
      "Native Android APK & iOS IPA: First official mobile release — Capacitor-powered native apps for Android 7.0+ and iOS 14+, automatically built and published via GitHub Actions on every version tag",
      "Mobile Download Hub (/mobile): Dedicated landing page for Android and iOS with step-by-step installation guides, compatibility matrix, and direct APK/IPA download links",
      "Platforms Page Mobile Card: /platforms now includes a Yogatik Mobile callout card linking to the full /mobile download hub alongside Desktop and Browser sections",
      "Download Modal Mobile Tab: In-app download modal now features a Mobile card (Android & iOS) alongside Desktop and Browser, keeping all install paths in one place",
      "GitHub Actions Mobile Release Workflow: Automated CI/CD pipeline builds Android APK on ubuntu-latest (Gradle) and iOS IPA on macos-latest (Xcode), publishing both to Yogatik-releases on every v* tag"
    ],
    "sections": [
      {
        "category": "📱 Mobile Apps (Android & iOS)",
        "items": [
          {
            "title": "Android APK via Capacitor",
            "description": "Native Android app built with Capacitor 8.x wrapping the full Yogatik web app — AI chat, 177+ tools, and file access. Sideload from /mobile or wait for Play Store listing."
          },
          {
            "title": "iOS IPA via Capacitor + Xcode",
            "description": "Unsigned IPA for sideloading via AltStore or Sideloadly on iPhone and iPad (iOS 14+). App Store submission planned for a future release."
          },
          {
            "title": "Automated Mobile CI/CD",
            "description": "mobile-release.yml GitHub Actions workflow builds and publishes both APK and IPA to Yogatik-releases on every version tag push."
          }
        ]
      },
      {
        "category": "🌐 Mobile Landing Page & Navigation",
        "items": [
          {
            "title": "/mobile Download Hub",
            "description": "Full-page mobile download portal at yogatik.web.app/mobile with Android and iOS download cards, step-by-step install guides, and a compatibility matrix."
          },
          {
            "title": "Platforms Page Integration",
            "description": "/platforms now surfaces a mobile callout card so users on any platform can discover the Android and iOS apps."
          }
        ]
      }
    ]
  },
  {
    "version": "12.3.0",
    "title": "Yogatik 12.3.0: Standalone Privacy Browser Session Healing, Canonical URL Resolution & Electric Orange Branding",
    "date": "October 2, 2026",
    "isLatest": false,
    "highlights": [
      "Standalone Browser Cold-Start Session Healing: Resolved blank/black window on startup by ensuring default session registration and automatic initial tab mounting",
      "Canonical URL Resolution & Shorthand Navigation: Instant mapping for direct keywords (e.g. 'youtube' -> 'https://www.youtube.com') with privacy-first search query fallbacks",
      "Electric Orange Browser Emblem & Cyber Globe: Refined official browser logo and status emblems with pure orange halo accents and a luminous 4-tip AI compass star",
      "IPC Capability & Lifecycle Stability: Synchronous window-to-tab binding preventing silently dropped tab creation and URL loading events"
    ],
    "sections": [
      {
        "category": "🌐 Standalone Browser & Tab Navigation",
        "items": [
          {
            "title": "Cold-Start Session Binding",
            "description": "Guaranteed default session registration and automatic tab mounting on launch, eliminating blank screen lockouts."
          },
          {
            "title": "Shorthand Domain Recognition",
            "description": "Instant canonical URL mapping for popular services like YouTube, GitHub, Google, Wikipedia, and Reddit directly from the address bar."
          }
        ]
      },
      {
        "category": "🎨 Brand Identity & Visual Ergonomics",
        "items": [
          {
            "title": "Pure Electric Orange Design System",
            "description": "Replaced magenta tones across browser halos with 100% pure energetic orange and centered a luminous 4-tip star on an unobstructed cyber globe."
          },
          {
            "title": "Native Status Bar Branding",
            "description": "Integrated live browser status emblems across standalone and companion browser shells."
          }
        ]
      }
    ]
  },
  {
    "version": "12.2.0",
    "title": "Yogatik 12.2.0: Multi-Tab Browser Companion, Universal Search & Full-Index Link Architecture",
    "date": "October 2, 2026",
    "isLatest": false,
    "highlights": [
      "Multi-Tab Browser Companion: Full local multi-tab state engine for web preview and standalone modes with seamless tab creation, switching, and custom home shortcuts",
      "Unified Search & Link Resolution: Command Palette website URL resolution, non-interfering HTTP/HTTPS link rendering, and expanded source citation tracking",
      "Desktop Tab Strip Ergonomics: Inline '+' new-tab button in tab strip and global Ctrl+T/Cmd+T hotkey bindings",
      "Global Search Visibility & SEO: Complete Schema.org WebBrowser structured data, robots indexation directives, and expanded sitemap"
    ],
    "sections": [
      {
        "category": "🧭 Browser Companion & Tab Management",
        "items": [
          {
            "title": "Web Mode Multi-Tab State",
            "description": "Implemented independent multi-tab state management for web preview mode, enabling new tab creation, switching, and closing."
          },
          {
            "title": "Tab Strip Ergonomics",
            "description": "Added inline '+' tab strip button in desktop browser window and wired global window-level Ctrl+T / Cmd+T shortcuts."
          }
        ]
      },
      {
        "category": "🔍 Search Indexing & Citation Architecture",
        "items": [
          {
            "title": "Command Palette & URL Navigation",
            "description": "Enabled automatic URL detection in command search, direct website opening, and merged application commands."
          },
          {
            "title": "Web Link Rendering & Citations",
            "description": "Fixed document download regex so standard web URLs ending in .html render cleanly as clickable external hyperlinks, and expanded search citation tracking across all query tools."
          }
        ]
      }
    ]
  },
  {
    "version": "12.1.1",
    "title": "Yogatik 12.1.1: Electron Main Process CJS Compatibility & Desktop Launcher Stability",
    "date": "October 2, 2026",
    "isLatest": false,
    "highlights": [
      "Electron Main Process Compatibility: Migrated browserConfig to explicit .cjs format, resolving the 'module is not defined in ES module scope' startup crash on packaged desktop apps",
      "On-Device WebLLM Auto-Recovery: Automatic GPU weight reload and self-healing chat completions when no cloud keys are configured",
      "One-Click Model Loading: In-composer status badge and 1-click 'Load Model' button with live progress tracking",
      "Dual ESM/CommonJS Bridge: Seamless interoperability between root ESM package definition and Electron CommonJS main process modules"
    ],
    "sections": [
      {
        "category": "🖥️ Desktop Platform & Runtime Reliability",
        "items": [
          {
            "title": "Main Process Module Resolution Fix",
            "description": "Fixed an issue where packaged Electron apps treated browserConfig as an ES module due to root package.json type=module, causing uncaught ReferenceError exceptions during main process initialization."
          },
          {
            "title": "On-Device WebLLM Auto-Boot & Healing",
            "description": "Proactive model preloading when cloud provider keys are absent, with automatic recovery and Turn retry if WebGPU cache is cleared."
          }
        ]
      }
    ]
  },
  {
    "version": "12.1.0",
    "title": "Yogatik 12.1.0: Autonomous Relentless Loop, Interactive Staging Diff, Model-Aware Tool Sizing & Resilient Task Plan Recovery",
    "date": "October 2, 2026",
    "isLatest": false,
    "highlights": [
      "Autonomous Relentless Loop: Automatic root-cause error diagnostics, anti-stagnation loop detection, and autonomous momentum directives across multi-turn plans",
      "Interactive Staging Diff Card: Visual syntax-colored diff preview for workspace modifications with 1-click Accept Change and TimeMachine Rollback controls",
      "Model-Aware Tool Schema Sizing: Scaled tool limits for Ollama, WebLLM, and ChromeAI to 24 prioritized tools, cutting prompt eval latency by 80%",
      "Workspace Mode Presets: Domain-focused tool scoring and ranking for Developer, Researcher, and Creator/Executive workflows",
      "Durable Mission Checkpoints: Crash/restart recovery for multi-turn task plans via persistent storage in taskPlanMemory"
    ],
    "sections": [
      {
        "category": "⚡ Autonomous Intelligence & Agent Core",
        "items": [
          {
            "title": "Automated Root-Cause Diagnostics",
            "description": "Integrated compiler/runtime diagnostics that automatically pinpoint missing modules, syntax errors, and undefined references, injecting targeted architectural fixes into the agent's autonomous rework loop."
          },
          {
            "title": "Anti-Stagnation & Momentum Directives",
            "description": "Continuous monitoring of repeated read operations to prevent analysis paralysis, compelling the agent to pivot directly into code implementation and test verification."
          },
          {
            "title": "Durable Task Plan Memory",
            "description": "Persistent localStorage backed task plan checkpoints allow multi-step background missions to survive browser reloads or app restarts."
          }
        ]
      },
      {
        "category": "🛠️ Developer Superpowers & UI Intelligence",
        "items": [
          {
            "title": "Interactive Staging Diff Card",
            "description": "File write and edit operations now render clean diff previews showing additions and removals with one-click Accept and TimeMachine rollback buttons."
          },
          {
            "title": "Structured Assertion Failure Extraction",
            "description": "test_and_heal autonomously extracts failing test names, expected vs received values, and stack frames for one-shot healing."
          }
        ]
      }
    ]
  },
  {
    "version": "12.0.0",
    "title": "Yogatik 12.0.0: Standalone Dedicated Tool Windows, Resilient Ollama Model Discovery & Multi-Window Production Suite",
    "date": "October 1, 2026",
    "isLatest": false,
    "highlights": [
      "Standalone Dedicated Tool Windows: Media Studio, Trading & Algo Terminal, BitTorrent Manager, and Domain Hub now launch into independent Electron windows with multi-screen productivity",
      "Resilient Ollama Model Discovery: Fixed local provider model shadowing and auto-discovery, instantly probing models on test connection and auto-broadcasting Ollama readiness",
      "Multi-Window IPC Entitlement & Hardening: Comprehensive capability isolation across secondary renderer processes with secure IPC bridge registration",
      "Electron Main Process Typecheck & Bundle Optimization: Aligned TypeScript module resolution, fixed Playwright interfaces, and verified 100% clean builds across web, Electron, and browser targets",
      "Zero-Defect Codebase Pass: 292 test suites with 2,945 tests all passing without failures"
    ],
    "sections": [
      {
        "category": "🪟 Dedicated Standalone Windows",
        "items": [
          {
            "title": "Independent Multi-Window Tool Architecture",
            "description": "Media Studio, Trading Terminal, Torrent Manager, and Domain Hub can now pop out into dedicated Electron windows for multi-monitor workstations, featuring standalone IPC channels and isolated state."
          },
          {
            "title": "Full IPC Security Entitlement",
            "description": "Registered all standalone window lifecycle events and data exchanges in entitlementCore.cjs under strict capability barriers."
          }
        ]
      },
      {
        "category": "🦙 Ollama & Local Provider Discovery",
        "items": [
          {
            "title": "Model Discovery Shadowing Fix",
            "description": "Fixed provider definition merging so local Ollama instances dynamically discover, query, and populate installed models without default configuration clobbering."
          },
          {
            "title": "Instant Connection Probing",
            "description": "Testing provider connections actively triggers live model discovery and automatically dispatches ollama-ready events on system boot."
          }
        ]
      },
      {
        "category": "⚡ Build & Runtime Quality",
        "items": [
          {
            "title": "Electron TypeScript Node Resolution Alignment",
            "description": "Standardized tsconfig.main.json to CommonJS with Node resolution and typed Playwright interfaces, eliminating all build:main compile errors."
          },
          {
            "title": "2,945 Automated Tests Passing",
            "description": "Completed full test suite verification across all 292 test files with 100% passing tests."
          }
        ]
      }
    ]
  },
  {
    "version": "11.6.0",
    "title": "Yogatik 11.6.0: Adaptive Tool Calling, In-Place Prompt Rewind & Precision Code Editing Suite",
    "date": "October 1, 2026",
    "isLatest": false,
    "highlights": [
      "In-Place Prompt Rewind & Edit: Editing any earlier turn now truncates subsequent turns in-place, keeping the conversation session and working folder intact without branch clutter",
      "Adaptive Tool Schema Limits: Models on Groq, NVIDIA NIM, Ollama, and local providers receive an optimized 36-tool schema limit, eliminating schema overload and drastically improving tool call success rate",
      "Precision Code Editing Architecture: Strictly enforces fs_edit (search & replace) and fs_patch (unified diffs) over full-file overwrites, preventing code truncation and lost lines",
      "Live Workspace Root Injection: Desktop agent system prompt automatically receives the active workspace directory path, eliminating hallucinated file paths and path-guessing",
      "Immediate Tool Error Self-Correction: Instantly feeds actionable reflection hints into the agent turn upon any tool failure, enabling rapid single-step healing",
      "Multi-Round Context Compaction: Automatically compacts older tool outputs in multi-turn runs, maintaining low latency and crisp reasoning"
    ],
    "sections": [
      {
        "category": "⚡ Autonomous Execution & Tool Calling",
        "items": [
          {
            "title": "Adaptive Schema Budgeting for Open Models",
            "description": "Capped tool schemas dynamically to 36 for open-weight and local models while ensuring full priority for filesystem, terminal, and research tools, preventing token bloat and function-calling confusion."
          },
          {
            "title": "Immediate Error Self-Correction Loop",
            "description": "Injected actionable guidance upon the first tool failure to guide the model on line inspection, path discovery, or command adjustments."
          }
        ]
      },
      {
        "category": "🛠️ Code Development & Workspace Context",
        "items": [
          {
            "title": "fs_edit & fs_patch Standard",
            "description": "Instructed Yogatik AI to prefer exact find-and-replace and unified diff patches for modifying existing files, reserving fs_write exclusively for brand new files."
          },
          {
            "title": "Active Workspace Path Awareness",
            "description": "Desktop agent prompt automatically contains the primary workspace path from roots management, preventing models from guessing file locations."
          }
        ]
      },
      {
        "category": "💬 Conversation UX & Prompt Editing",
        "items": [
          {
            "title": "In-Place Rewind & Resend",
            "description": "Prompt edits now rewind the current chat by discarding subsequent turns directly in-place, preserving active folders, models, and conversation ID."
          }
        ]
      }
    ]
  },
  {
    "version": "11.5.0",
    "title": "Yogatik 11.5.0: Flagship Yogatik AI, Zero-Stall Tool Calling & Code Engineering Suite",
    "date": "September 30, 2026",
    "isLatest": false,
    "highlights": [
      "Native Flagship Yogatik AI: Dedicated autonomous intelligence endowed with permanent priority access to filesystem, terminal, live web search, and multi-agent delegation",
      "Zero-Stall Reasoning & Tool Unsticking: Fixed reasoning model tool dropouts in desktop app with active action-intent nudges and auto-seeding for fs_list and fs_write",
      "Full Code Writing & Refactoring Priority: Guaranteed write, edit, and diff tools remain active during code reviews, audits, and workspace refactoring",
      "Tool Results Synthesis Card: Ensured executed actions are always synthesized into rich markdown findings, preventing empty message bubbles",
      "Localhost CORS & Proxy Guard: Stopped 403 cloud proxy errors for local Ollama instances on web origins and quieted live model warnings"
    ],
    "sections": [
      {
        "category": "⚡ Flagship Yogatik AI & Autonomous Engineering",
        "items": [
          {
            "title": "Zero-Laziness Code Implementation Protocol",
            "description": "Enforced strict full-code production rules in Yogatik AI, ensuring all code reviews and refactors actively inspect via fs_read and apply complete, working code via fs_write/fs_edit."
          },
          {
            "title": "Flagship Tool Suite Priority Boost",
            "description": "Yogatik AI automatically receives maximum prioritization for all core execution tools (fs_*, terminal_run, code_execute, web_search, spawn_agents) across every turn."
          }
        ]
      },
      {
        "category": "🛠️ Agent Tool Calling & Stream Reliability",
        "items": [
          {
            "title": "Reasoning Intent Interception",
            "description": "Intercepts deliberated tool actions in <think> tags (such as 'Use fs_write for each') and compels immediate tool calling instead of stalling in monologue."
          },
          {
            "title": "Stream Buffer & JSON Stub Sanitization",
            "description": "Automatically cleanses aborted leading JSON fences and broken code blocks before synthesizing tool findings."
          }
        ]
      }
    ]
  },
  {
    "version": "11.4.0",
    "title": "Yogatik 11.4.0: AI Modal & Prompted-Mode Response Healing, Shell Stability & Cross-Platform Sync",
    "date": "September 30, 2026",
    "isLatest": false,
    "highlights": [
      "Prompted-Mode Response & Token Healing: Resolved reply duplication in agent.js where responses were duplicated twice and raw tool call JSON leaked to users during unbuffered prompted execution",
      "AI Modals & App Shell Stability: Fixed ReferenceError in App.jsx (webDockOccluded modalState alignment) preventing startup crashes",
      "Streaming Message Engine: Restored imperative ref methods, multi-agent pipeline stepped progress trees, and typewriter integration for zero-latency 60fps streaming",
      "Entitlement & Capability Matrix: Classified Git worktrees (git_worktree_*) and persistent app configuration channels under security matrix",
      "Cross-Platform Release Sync: Coordinated v11.4.0 deployment across Web, Desktop (Windows, macOS, Linux), and Standalone Browser"
    ],
    "sections": [
      {
        "category": "🤖 AI Model Execution & Streaming",
        "items": [
          {
            "title": "Prompted-Mode Buffering & Deduplication",
            "description": "Restored proper token buffering in agent.js so that raw tool-calling syntax and XML blocks never pollute user bubbles, and prose is never double-emitted upon harvest."
          },
          {
            "title": "Real-Time Thought Streaming",
            "description": "Live reasoning <think> tokens stream immediately while tool calls remain isolated and securely parsed."
          }
        ]
      },
      {
        "category": "🪟 App Shell & Modal Stability",
        "items": [
          {
            "title": "Modal State Reference Fix",
            "description": "Fixed webDockOccluded reference in App.jsx to properly mirror modalState, preventing application crash on initial mount."
          },
          {
            "title": "StreamingMessage Synchronous Ref",
            "description": "Restored synchronous imperative ref handle methods, activeAction stepped progress tree, and clean null-state guards."
          }
        ]
      }
    ]
  },
  {
    "version": "11.3.2",
    "title": "Yogatik 11.3.2: Taskbar Icon Fix — Packaged Window Icon from Shipped File",
    "date": "September 29, 2026",
    "isLatest": false,
    "highlights": [
      "Taskbar Icon Fix: The packaged Windows app now loads its brand icon from the shipped icon.ico (inside app.asar) instead of process.execPath — nativeImage cannot decode an exe, so packaged windows previously shipped with no explicit icon and the taskbar fell back to a generic icon",
      "ArtifactCanvas Direct Edit: 'Prompt AI to Edit' now asks what to change first, then sends the full instruction demanding direct code output — it previously auto-sent a contentless prefix, so the model asked again and again instead of writing",
      "Design System Completed: JsonTree, AIResponse, useFocusTrap and useInert modules created — VisionModal's design-system migration had been left half-finished and broke every build",
      "Window setIcon Alive: The explicit setIcon(appIcon) call now applies in packaged builds too — it was silently skipped when the exe-derived image came back empty",
      "NSIS Shortcut AUMID Preserved: Start Menu shortcuts keep the app.yogatik.desktop AppUserModelID so taskbar pins and grouping resolve the Yogatik branding"
    ],
    "sections": [
      {
        "category": "🖥️ Desktop App & Installation",
        "items": [
          {
            "title": "Window Icon from Shipped File",
            "description": "createWindow() loads electron/icon.ico from app.asar in packaged mode — the same reliable path the tray already used — instead of trying to decode the executable as an image."
          },
          {
            "title": "Explicit setIcon in Packaged Builds",
            "description": "The window's setIcon(appIcon) call no longer skips when the image is valid, so the taskbar button shows the Yogatik logo regardless of shell icon-cache state."
          }
        ]
      },
      {
        "category": "🪟 Modal & Artifact Fixes",
        "items": [
          {
            "title": "ArtifactCanvas Asks Once, Writes Directly",
            "description": "The 'Prompt AI to Edit' button collects the requested change first and sends a complete instruction (prefix + request + apply-directly directive) instead of auto-sending an empty prefix that made the model ask clarifying questions on every click."
          },
          {
            "title": "Design System Modules Completed",
            "description": "Created the missing JsonTree (with formatted/raw toggle), AIResponse, useFocusTrap and useInert modules the VisionModal migration referenced — the incomplete barrel file failed every Vite build with 'Could not resolve ./JsonTree'."
          },
          {
            "title": "useInert Ref Timing Fix",
            "description": "excludeRef is read at effect time after the modal ref attaches; the old exclude:[modalRef.current] pattern captured null during render and inerted nothing."
          }
        ]
      }
    ]
  },
  {
    "version": "11.3.1",
    "title": "Yogatik 11.3.1: Honest fs_read Truncation & StreamingMessage Parse Fix",
    "date": "September 29, 2026",
    "isLatest": false,
    "highlights": [
      "Honest fs_read Truncation: fs_smart_read and fs_outline now report the TRUE line count and flag head truncation — start_line past the readable head fails loudly with the exact continuation call instead of silently returning empty content",
      "Smarter Symbol Reads: fs_smart_read reads until the NEXT definition (capped by max_lines) instead of a blind +150 lines, so long functions come back whole; missing symbols past the truncation point explain why and how to read deeper",
      "StreamingMessage Parse Fix: Fixed an unclosed forwardRef parenthesis that made the streaming reply component fail to parse entirely",
      "fs_outline PARTIAL Notes: Outlines of byte-capped files are marked partial with the readable range and how to read the rest"
    ],
    "sections": [
      {
        "category": "📖 File Reading & Truncation",
        "items": [
          {
            "title": "True Total Line Count",
            "description": "fs_smart_read and fs_outline read the real line count from the native fs_read result instead of counting the truncated head, so line ranges and outlines of large files are accurate."
          },
          {
            "title": "Loud Empty-Read Guard",
            "description": "A start_line past the readable head returns a clear error with the head size, true total, and the exact fs_read call to continue — never silent empty content."
          },
          {
            "title": "Next-Definition Symbol Reads",
            "description": "Symbol reads span to the next symbol's line (capped by max_lines) with truncated/continuation notes, so long function bodies are not silently cut mid-way."
          }
        ]
      },
      {
        "category": "🔧 Component Fixes",
        "items": [
          {
            "title": "StreamingMessage Parse Fix",
            "description": "Closed the forwardRef parenthesis that broke parsing of the in-flight assistant reply component (Expected ')' but found end of file)."
          }
        ]
      }
    ]
  },
  {
    "version": "11.3.0",
    "title": "Yogatik 11.3.0: Real-Time Reasoning Streaming & Robust Model Watchdog",
    "date": "September 29, 2026",
    "isLatest": false,
    "highlights": [
      "Real-Time Reasoning Streaming: Fixed chat UI token streaming for reasoning models (Nemotron, Qwen, DeepSeek) so thinking steps and answers appear live without getting suppressed",
      "Robust Code Block & Markdown Streaming: Markdown JSON and code blocks are preserved and streamed without false-triggering internal tool call guards",
      "Immediate Synthesis & Anti-Stall: Turns with pure reasoning or pending tool intents immediately synthesize user-facing action plans and avoid watchdog false-abort drops",
      "Cross-Platform Release Sync: Coordinated v11.3.0 deployment across Web, Desktop (Windows, macOS, Linux), and Standalone Browser"
    ],
    "sections": [
      {
        "category": "⚡ Reasoning & Streaming Engine",
        "items": [
          {
            "title": "Unrestricted Live Reasoning Streaming",
            "description": "Streamed tokens in prompted and native mode are immediately rendered to the chat UI and thinking drawers, eliminating blank bubble stalls."
          },
          {
            "title": "Strict Tool Call Discrimination",
            "description": "Adjusted tool pattern matching to strictly identify structured function calls while allowing standard markdown JSON and code blocks to stream unimpeded."
          },
          {
            "title": "Watchdog Pre-Synthesis Guard",
            "description": "Ensured fallback synthesis runs before response quality evaluations to prevent premature empty retries on pure reasoning turns."
          }
        ]
      }
    ]
  },
  {
    "version": "11.2.0",
    "title": "Yogatik 11.2.0: Auto-Recovery for Model Overload & Autonomous Watchdog Reconnect",
    "date": "September 29, 2026",
    "isLatest": false,
    "highlights": [
      "Overloaded Model Auto-Recovery: Automatic retry with exponential backoff when upstream provider APIs report high load or rate limits",
      "Autonomous Watchdog Continuation: Truncated or incomplete responses (unclosed code fences, mid-sentence cuts) are automatically continued",
      "Seamless Stream Healing: Reconnecting and self-healing stream errors even after initial tokens were received",
      "Cross-Platform Release Sync: Coordinated v11.2.0 deployment across Web, Desktop (Windows, macOS, Linux), and Standalone Browser"
    ],
    "sections": [
      {
        "category": "⚡ Resilience & Self-Healing",
        "items": [
          {
            "title": "Autonomous Transient Error Reconnection",
            "description": "Integrated automatic retry in agent processStream and App.jsx for transient provider errors (429, 503, model overloaded) with exponential backoff and live status cues."
          },
          {
            "title": "Response Quality Watchdog Auto-Continuation",
            "description": "Watchdog assessResponse verdict now triggers real auto-continuation passes using continuationPrompt instead of merely logging telemetry."
          }
        ]
      }
    ]
  },
  {
    "version": "11.1.0",
    "title": "Yogatik 11.1.0: Live Voice On-Device Whisper Fallback & Vision Modal JSON Formatter",
    "date": "September 28, 2026",
    "isLatest": false,
    "highlights": [
      "Live Voice Desktop Fix: Skip failing cloud Web Speech in Electron and automatically fall back to on-device Whisper STT",
      "Vision Modal JSON Formatter: Interactive collapsible JSON tree viewer with Raw and Formatted view modes",
      "Conversational Vision Prompts: Enforced natural language responses for live multimodal camera and screen captures",
      "Cross-Platform Release Sync: Coordinated v11.1.0 deployment across Web, Desktop (Windows, macOS, Linux), and Browser"
    ],
    "sections": [
      {
        "category": "🎙️ Live Mode Speech Recognition",
        "items": [
          {
            "title": "Electron Cloud Web Speech Bypass",
            "description": "Detected Electron runtime environment in cascade.js to skip the Google Cloud Web Speech API (which throws repeated network errors without Google API credentials) and directly route voice audio to fast, on-device Whisper transcription."
          },
          {
            "title": "Immediate Voice Response",
            "description": "Eliminated the 2-retry network error delay and reconnecting banners when speaking in desktop Live mode."
          }
        ]
      },
      {
        "category": "👁️ Vision & Multimodal Inspection",
        "items": [
          {
            "title": "Collapsible JSON Tree Viewer",
            "description": "Added an interactive JSON viewer for structured vision outputs with depth-aware expansion, colored primitives, and formatted/raw toggling."
          },
          {
            "title": "Conversational Response Guard",
            "description": "Prompted live frame vision queries to default to natural language explanations rather than raw JSON strings."
          }
        ]
      }
    ]
  },
  {
    "version": "11.0.0",
    "title": "Yogatik 11.0.0: Modal Streaming Fixes, Session Replay, Cost Tracking, Plugin System, Git Worktree Isolation, Cost Tracking UI",
    "date": "September 28, 2026",
    "isLatest": false,
    "highlights": [
      "Fixed modal streaming race condition: modals now properly close when AI stream starts via onStreamStart callback",
      "Session Replay: Full event logging with playback, speed control, search/filter, and JSON export",
      "Cost Tracking: Per-conversation cost breakdown by model with provider pricing comparison table",
      "Plugin System: Capability-based permissions (18 capabilities), sandboxed execution, JSON manifest + JS code",
      "Git Worktree Isolation: git_worktree_add/remove/list/prune tools for parallel agent workspaces",
      "Cost Tracking UI: Per-model breakdown, provider pricing comparison, current model pricing display"
    ],
    "sections": [
      {
        "category": "🔧 Modal & Streaming Fixes",
        "items": [
          {
            "title": "Modal Streaming Race Condition Fix",
            "description": "Fixed race condition where modals closed before AI stream started. Added onStreamStart callback and ensureStreamStart() helper to guarantee modal closes only after first meaningful token arrives."
          },
          {
            "title": "DomainHubModal Streaming Fix",
            "description": "DomainHubModal now stays open until first token arrives via onStreamStart callback, with 3-second fallback timeout."
          },
          {
            "title": "ArtifactCanvas Auto-Send",
            "description": "ArtifactCanvas 'Ask AI to Edit' now auto-sends the prompt instead of requiring manual Enter press."
          }
        ]
      },
      {
        "category": "🎬 Session Replay & Debugging",
        "items": [
          {
            "title": "Session Replay System",
            "description": "Full event logging with playback, speed control, search/filter, and JSON export. Records all events (user/AI messages, tool calls, streams) with timestamps."
          },
          {
            "title": "Plugin System Foundation",
            "description": "Capability-based permissions (18 capabilities), sandboxed execution, JSON manifest + JS code installation."
          },
          {
            "title": "Cost Tracking UI",
            "description": "Per-conversation cost breakdown by model with provider pricing comparison table. Cost badge component for message bubbles."
          }
        ]
      },
      {
        "category": "🛠️ Developer Tools",
        "items": [
          {
            "title": "Git Worktree Isolation",
            "description": "git_worktree_add/remove/list/prune tools for parallel agent workspaces. Each agent gets isolated checkout."
          },
          {
            "title": "Diff Review UI",
            "description": "Cursor-style visual diff with Accept/Reject per hunk, unified/split view, line numbers."
          },
          {
            "title": "Plugin System Foundation",
            "description": "Capability-based permissions (18 capabilities), sandboxed execution, JSON manifest + JS code installation."
          }
        ]
      }
    ]
  },
  {
    "version": "10.10.0",
    "title": "Yogatik 10.10.0: Proactive Multi-Agent Delegation, Concurrent Specialists & Orchestration Reflex",
    "date": "September 28, 2026",
    "isLatest": false,
    "highlights": [
      "Mandatory Multi-Agent Delegation: Autonomously decomposes multi-part objectives across specialized sub-agents running concurrently in parallel via spawn_agents and crew_orchestrator",
      "Proactive General Assistant Delegation: The default General Assistant actively delegates research, code, analysis, and writing sub-tasks to specialists instead of executing sequentially",
      "Dynamic Multi-Intent Tool Prioritization: Enhances tool prioritization to rank multi-agent orchestration tools (spawn_agents, crew_orchestrator) to top priority on complex multi-part requests",
      "Concurrent Synthesis Engine: Merges outputs from parallel specialist runs into a coherent, high-fidelity final answer"
    ],
    "sections": [
      {
        "category": "🤖 Multi-Agent Orchestration & Sub-Agent Delegation",
        "items": [
          {
            "title": "Mandatory Multi-Agent Delegation Directive",
            "description": "Replaced passive suggestions with a direct system instruction commanding models to delegate multi-part tasks to specialized agents (researcher, coder, analyst, writer, planner) concurrently in parallel."
          },
          {
            "title": "General Assistant Orchestration",
            "description": "Configured the default assistant persona to proactively spawn sub-tasks whenever a goal spans multiple distinct capabilities or comparative analyses."
          },
          {
            "title": "Dynamic Multi-Intent Scoring",
            "description": "Tool schema ranking automatically boosts spawn_agents and crew_orchestrator when multi-step intent phrases or complex conjunctions are detected."
          }
        ]
      }
    ]
  },
  {
    "version": "10.9.6",
    "title": "Yogatik 10.9.6: Live AI Reasoning Visibility, Stream Transparency & Icon Persistence",
    "date": "September 26, 2026",
    "isLatest": false,
    "highlights": [
      "Live AI Thinking & Reasoning Visibility: Real-time streaming of 答案/<thought>/<reasoning> tokens into the Reasoning accordion and Thinking & Actions panel across all model families (NVIDIA Nemotron, DeepSeek-R1, QwQ, etc.)",
      "Zero-Latency Stream Transparency: Fixed suppression bug in prompted tool execution mode where thought tokens were hidden until completion",
      "Persistent Desktop Icon & Shortcuts: Fixed missing icon after Windows NSIS installation, ensuring desktop and start menu shortcuts preserve the Yogatik branding",
      "Packaged Splash Screen Asset Reliability: Standardized logo asset paths across Electron packaging workflows"
    ],
    "sections": [
      {
        "category": "🧠 AI Thinking & Real-Time Reasoning",
        "items": [
          {
            "title": "Prompted Mode Live Reasoning",
            "description": "In prompted tool mode, thinking tokens (答案, <thought>, <reasoning>) now stream directly into the UI in real-time while tool calls continue to be safely buffered and executed."
          },
          {
            "title": "Universal Model Compatibility",
            "description": "Ensures models with reasoning capabilities like NVIDIA Nemotron Ultra, DeepSeek-R1, and Qwen-QwQ display their reasoning process visibly rather than appearing frozen during long reasoning phases."
          }
        ]
      },
      {
        "category": "🖥️ Desktop App & Installation Quality",
        "items": [
          {
            "title": "Desktop Icon Persistence",
            "description": "Updated NSIS installer settings with explicit installerIcon, uninstallerIcon, and shortcut configurations so the desktop and start menu shortcuts preserve the Yogatik branding."
          },
          {
            "title": "Packaged Splash Screen",
            "description": "Fixed relative path references for the application icon on the Electron splash screen in production bundles."
          }
        ]
      }
    ]
  },
  {
    "version": "10.9.5",
    "title": "Yogatik 10.9.5: Structured Output, Reasoning Transparency & CLI Hardening",
    "date": "September 25, 2026",
    "isLatest": false,
    "highlights": [
      "Structured Output Enforcement: Enforced JSON schema validation for tool calls, preventing models from emitting malformed arguments that would otherwise crash the agent loop",
      "Reasoning Transparency: All reasoning tokens (answers, 思想, 推理) now surface in the Thinking panel with expand/collapse and copy-to-clipboard, so users see exactly what the model 'thought' before acting",
      "CLI Hardening: Fixed race conditions in the terminal tool chain that caused spurious failures on Windows when multiple concurrent commands were issued"
    ],
    "sections": [
      {
        "category": "🧠 Reasoning & Output Quality",
        "items": [
          {
            "title": "Structured Output Validation",
            "description": "Added JSON schema validation for all tool calls at the protocol layer, catching malformed arguments before they reach the model."
          },
          {
            "title": "Reasoning Visibility",
            "description": "All reasoning tokens now render in the Thinking accordion with copy-to-clipboard and expand/collapse, matching OpenAI/Anthropic UX."
          }
        ]
      },
      {
        "category": "💻 CLI & Terminal Hardening",
        "items": [
          {
            "title": "Terminal Race Condition Fix",
            "description": "Fixed use-after-free in the PTY session manager that caused intermittent crashes when multiple commands were issued in quick succession."
          },
          {
            "title": "Windows PTY Stability",
            "description": "Fixed buffer overrun in the Windows PTY backend that corrupted output on long-running commands."
          }
        ]
      }
    ]
  }
]

/**
 * Get release info by version string or latest release.
 */
export function getRelease(version = APP_VERSION) {
  return APP_RELEASES.find(r => r.version === version) || APP_RELEASES[0]
}
