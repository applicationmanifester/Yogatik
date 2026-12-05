# Yogatik Animation Production Roadmap

## Product target

Build a dependable creator workflow for short, directed animation projects: plan a story, lock a cast and visual language, approve shots, generate and revise footage, edit sound and picture, and export a reproducible project. The target is studio-like **control, review, and iteration** for small productions. It is not a promise of Disney, Pixar, or DreamWorks image quality; those studios combine experienced artists, custom character/rig/lighting/render systems, and large production infrastructure.

## Current foundation

- Yogatik's video renderer accepts a story bible, recurring character designs, reference images, shot directions, transitions, narration, dialogue, and soundtrack inputs.
- The desktop app can inspect a local ComfyUI instance and run supported Wan/Hunyuan video workflows. The renderer can fall back to illustrated animation when no temporal model is usable; it reports that distinction.
- Animation Studio now stores a versioned portable project with a logline, visual direction, character design bible, reference provenance, shot notes, order, duration, and approval state.
- Projects autosave in IndexedDB, survive app reloads, support a local project picker, and can be imported/exported as `.yogatik-animation.json` files.
- Approved shot plans can be handed to the existing `video_render` tool, with character locks, selected cast, shot direction, reference images, and continuity notes mapped to the renderer. Individual approved shots can be rendered as takes, previewed, downloaded, and reviewed with available model/seed provenance and renderer quality notes.
- Animation Studio surfaces the desktop ComfyUI connection state and installed video workflow capabilities, and identifies when the studio is running in browser-only mode.
- Storyboard shots can be previewed as a timed animatic with reference frames, story beats, and camera notes before video generation.
- Character and storyboard references can be embedded in the project for offline review and passed into reference-conditioned shot generation; the project records reference provenance notes.
- Recorded dialogue tracks can side-chain duck music and ambience during the Animation Studio canvas export, with browser codec decoding and an audio-capable WebM fallback.

## Milestones and acceptance gates

### M1 — Dependable local production foundation

**Build:** model/node/VRAM capability report; workflow preflight; explicit queued/running/cancelled/failed states; actionable errors; verified output files and media; resumable render queue.

**Exit gate:** a clean desktop install can connect to ComfyUI, identify a supported workflow before rendering, cancel safely, and recover a completed output after app restart. No model mismatch silently produces a misleading success.

### M2 — Persistent story and asset bible

**Build:** reusable project library; character turnarounds and expression sheets; locked palette/costume/silhouette; reference ownership/source notes; reusable locations and props; thumbnail review and version history.

**Exit gate:** reopening a project restores all approved references and notes, and each generated shot can point to a specific approved character/location asset revision.

### M3 — Director-controlled preproduction

**Build:** beat sheet, storyboard cards, animatic, shot timing, lens/framing, screen direction, dialogue timing, and review comments. Allow users to revise the low-cost animatic before rendering.

**Exit gate:** an entire short can be reviewed for story clarity and pacing without invoking video generation; edits to one beat update only dependent shots.

### M4 — Controlled shot generation and continuity

**Build:** per-shot model/workflow selection; first/last-frame conditioning; pose, depth, edge, and motion controls when the chosen workflow supports them; selectable takes; continuity-frame chains; shot locking; targeted rerender; no silent fallback.

**Exit gate:** a multi-shot benchmark keeps the approved character design, wardrobe, screen direction, and action intent within a published review rubric; a failed shot can be rerendered without changing approved neighbors.

### M5 — Editorial and sound finishing

**Build:** true non-linear timeline with clip trims and overlays; music, dialogue, ambience, effects, subtitles, transitions, color, audio ducking, loudness meters, frame-accurate sync, and export presets.

**Exit gate:** a short exports to requested aspect ratio/frame rate with no audio drift, clipped dialogue, missing frames, or broken captions; the edit can be reopened and revised.

### M6 — Production pipeline and interchange

**Build:** asset/shot versioning, review/approval history, job queue, render cache, crash recovery, optional worker machines, and OpenUSD interchange for authored 3D scenes/assets.

**Exit gate:** a team can hand off a project, reproduce any approved shot revision, and render jobs on supported worker hardware without losing provenance.

### M7 — Measured pilot and quality bar

**Build:** a repeatable benchmark package and a reviewed 60–90 second pilot covering recurring characters, dialogue, camera changes, effects, music, and at least three shots. Score story clarity, acting, continuity, image quality, audio, editability, and rerender cost with artists and viewers.

**Exit gate:** publish the benchmark, acceptance scores, known limits, hardware/model requirements, and before/after clips. Increase the bar through review rather than marketing claims.

## Technical decisions

- Treat ComfyUI as a versioned generation backend behind a stable Yogatik shot contract. Keep user-authored workflows intact; translate only validated inputs and keep the selected workflow/model visible in shot metadata.
- Make the project file the source of truth. Store large images, audio, and video as media assets with stable identifiers instead of expiring `blob:` URLs. Persist generation seed, prompt, model, workflow version, and source references for every take.
- Separate generated footage from authored 2D/3D animation. Label each output honestly and never claim a still-image or Canvas fallback is equivalent to temporal character animation.
- Prioritize human review and targeted revision. Automatic generation should produce editable candidates and clear warnings, not silently decide final story or performance.
- For real-world characters, use references only when the creator has permission or a suitable license, keep source/rights notes with the asset, and avoid suggesting that browsing alone grants the right to reproduce a protected character.

## Current implementation boundary

The current slice implements portable project persistence, character and shot planning, embedded references, a timed storyboard animatic, shot approval, per-shot take generation and review, a ComfyUI readiness panel, audio recording/playback/ducking/mixing, and a direct handoff to Yogatik's existing local ComfyUI-first renderer. It does not yet implement a real multi-track video editor, a resumable render queue, exact continuity guarantees, full 3D rigs, studio lighting/render infrastructure, or the pilot-quality acceptance gate. Those are separate milestones and require iterative artist review plus model/hardware validation.
