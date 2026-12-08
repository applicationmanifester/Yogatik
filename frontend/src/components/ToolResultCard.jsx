import React from 'react'
import {
  Wrench, Image, Code, CloudSun, Calculator, Languages, Youtube, Link,
  ScanLine, QrCode, FileText, AudioLines, Hash, Regex, ArrowLeftRight,
  Palette, Search, GitCompare, Ruler, MapPin, Rss, Eye, FileDown, Volume2,
  Telescope, FileSearch, Files, ExternalLink, Sliders,
  BookOpen, GraduationCap, MessageSquare, Archive, BookA, Library,
  Package, BookMarked, Banknote, Activity, Film, Sparkles, Copy, Check, Users, Clock,
  Briefcase, Share2, AlarmClock, Bell, Plug, Monitor, MousePointer, Compass, Laptop,
  AlertTriangle, ChevronDown, RotateCcw, TrendingUp
} from 'lucide-react'
import { getMedia } from '../db'
import { diagnoseError, logError } from '../errorLog'
import { sanitizeSvg } from '../sanitize'
import { listSnapshots, rollbackSnapshot } from '../workspaceTimeMachine'
import { ChartRenderer, DiagramRenderer, DataTableRenderer, MathRenderer } from './visualization'
import { fsWriteTool } from '../tools/localFs'
import { TradeConfirmationCard } from './TradeConfirmationCard'

// Standardised, friendly failure card: a plain-language line from diagnoseError
// plus a collapsible "View details" holding the raw error for debugging.
// Replaces the bare `result.error` dump (Phase-1 pain-point: "error messages
// are cryptic"). Kept as a small local component so every tool failure — no
// matter which branch produced it — renders the same way.
function ToolErrorCard({ Icon, tool, error }) {
  const [open, setOpen] = React.useState(false)
  const raw = typeof error === 'string' ? error : (error ? String(error) : 'Unknown error')
  const diagnosed = diagnoseError(raw)
  const d = diagnosed.type === "general" && /^(web_extract|web_search|deep_research)$/.test(tool)
    ? { category: "Web tool", title: tool === "web_extract" ? "Page could not be read" : "Search could not finish", suggestion: raw.slice(0, 240) }
    : diagnosed
  return (
    <div className="tool-result-card error" role="alert">
      <div className="tool-result-header"><Icon size={14} /> {tool} — {d.category || 'Failed'}</div>
      <p className="tool-error-friendly">{d.title}</p>
      <p className="tool-error-hint">{d.suggestion}</p>
      <button
        className="tool-error-toggle"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        {open ? 'Hide details' : 'View details'}
      </button>
      {open && (
        <div className="tool-error-details" style={{ position: 'relative' }}>
          <CopyButton text={raw} title="Copy error" style={{ position: 'absolute', top: 4, right: 4 }} />
          <pre style={{ margin: 0, overflowX: 'auto', whiteSpace: 'pre-wrap' }}>{raw}</pre>
        </div>
      )}
    </div>
  )
}

// Diagram-SVG sanitisation now lives in ../sanitize (sanitizeSvg), shared with
// any other externally-sourced markup sink.

// Reusable copy button with transient "copied" feedback (replaces 7 duplicated inline handlers)
export function CopyButton({ text, title = 'Copy', className = 'copy-btn', style, iconSize = 10, label }) {
  const [copied, setCopied] = React.useState(false)
  const onClick = async () => {
    try { await navigator.clipboard.writeText((text ?? '').toString()) } catch { return }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <button onClick={onClick} className={className} title={copied ? 'Copied' : title} style={style}>
      {copied ? <Check size={iconSize} /> : <Copy size={iconSize} />}
      {label ? ' ' + (copied ? 'Copied' : label) : ''}
    </button>
  )
}

export const TOOL_ICONS = {
  weather: CloudSun, image_generate: Image, code_execute: Code, video_render: Film,
  local_image_generate: Image, local_video_generate: Film, local_text_to_video: Film,
  calculator: Calculator, translate: Languages, youtube: Youtube,
  web_extract: Link, web_search: Search, deep_research: Telescope,
  doc_search: FileSearch, doc_list: Files, chart: Image, tts: Volume2,
  package_info: Package, gutenberg: BookMarked, geocode: MapPin,
  currency: Banknote, earthquake: Activity,
  wikipedia: BookOpen, scholar: GraduationCap, stackoverflow: Code,
  hackernews: MessageSquare, archive: Archive, dictionary: BookA, books: Library,
  ocr: ScanLine, qr_generate: QrCode, qr_read: QrCode,
  pdf_extract: FileText, stt: AudioLines, summarize: FileText,
  rss_feed: Rss, hash: Hash, regex: Regex, data_convert: ArrowLeftRight,
  color_palette: Palette, whois: Search, diagram: GitCompare,
  audio_edit: AudioLines, image_info: Eye, link_preview: Link, text_to_audio: Volume2,
  air_quality: Activity, grammar_check: FileText, js_execute: Code, memory: BookMarked,
  diff: GitCompare, unit_convert: Ruler, ip_lookup: MapPin,
  md_to_pdf: FileDown, diagram_render: GitCompare, code_format: Code,
  text_analytics: FileText, data_stats: Activity, keyword_extract: Search,
  entity_extract: BookOpen, query_refine: Sliders, doc_export: FileDown,
  sticker_generate: Sparkles, spawn_agents: Users, terminal_run: Code,
  timer: AlarmClock, alarm: AlarmClock, scheduler: AlarmClock,
  social_search: Share2, job_search: Briefcase, social_post_generator: MessageSquare,
  // MCP tools get the Plug icon
  mcp: Plug,
  screen_inspect: Monitor,
  desktop_action: MousePointer,
  browser_autopilot: Compass,
  background_task: Sparkles,
  background_task_spawn: Sparkles,
  zerodha_trade: TrendingUp,
  kite_trade: TrendingUp,
  paper_trade: TrendingUp,
  trade_indian_stock: TrendingUp,
  zerodha: TrendingUp,
  test_and_heal: Code,
  test_runner: Code,
}

function RenderNotes({ warning, warnings }) {
  const items = [...new Set([warning, ...(Array.isArray(warnings) ? warnings : [])].filter(Boolean))]
  if (!items.length) return null

  return (
    <div className="tool-detail" role="status" aria-label="Render notes" style={{ padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-secondary)' }}>
      <strong style={{ display: 'block', marginBottom: 4 }}>Render notes</strong>
      <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
        {items.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}
      </ul>
    </div>
  )
}

/**
 * A rendered video, playable now and after a reload.
 *
 * The blob: URL in the result dies with the page, so the bytes are also stored
 * in IndexedDB; on a restored message we make a fresh object URL from them and
 * revoke it on unmount.
 */
function RenderedVideo({ result }) {
  // If IndexedDB persistence failed (for example, a large long-form part hit
  // quota), keep using the live blob URL so the rendered result stays usable
  // until the page closes. Durable media IDs still reload from the media store.
  const [src, setSrc] = React.useState(result.video_url && (!result.video_url.startsWith('blob:') || !result.media_id) ? result.video_url : null)
  const [gone, setGone] = React.useState(false)

  React.useEffect(() => {
    if (!result.video_url?.startsWith('blob:')) return
    return () => URL.revokeObjectURL(result.video_url)
  }, [result.video_url])

  React.useEffect(() => {
    if (src && !src.startsWith('blob:')) return
    if (!result.media_id) return
    let url = null
    let cancelled = false
    getMedia(result.media_id).then((row) => {
      if (cancelled) return
      if (!row?.blob) { setGone(true); return }
      url = URL.createObjectURL(row.blob)
      setSrc(url)
    }).catch(() => setGone(true))
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url) }
  }, [result.media_id])

  const mb = result.bytes ? (result.bytes / 1048576).toFixed(1) : null

  return (
    <div className="tool-result-card">
      <div className="tool-result-header"><Film size={14} /> {result.part_number ? `Part ${result.part_number} of ${result.total_parts}` : 'Rendered Video'}</div>
      {src
        ? <video src={src} className="generated-video" controls playsInline preload="metadata" onError={() => {
            if (result.media_id) {
              getMedia(result.media_id).then(row => {
                if (row?.blob) setSrc(URL.createObjectURL(row.blob))
                else setGone(true)
              }).catch(() => setGone(true))
            } else {
              setGone(true)
            }
          }} />
        : <p className="tool-detail">{gone ? 'This video was cleared to make room for newer ones.' : 'Loading video…'}</p>}
      <p className="tool-prompt">
        {result.resolution} · {result.fps}fps · {result.duration_sec}s{mb ? ` · ${mb} MB` : ''}
        {result.narrated ? ' · narrated' : ''}
        {result.render_ms ? ` · encoded in ${(result.render_ms / 1000).toFixed(1)}s` : ''}
      </p>
      {src && (
        <a className="small-btn" href={src} download={result.filename}>
          <FileDown size={12} /> Download {result.filename?.endsWith('.mp4') ? 'MP4' : 'WebM'}
        </a>
      )}
      <RenderNotes warning={result.warning} warnings={result.warnings} />
      {result.note && <p className="tool-detail">{result.note}</p>}
      {result.visual_quality_note && <p className="tool-detail">{result.visual_quality_note}</p>}
    </div>
  )
}

function LongVideoPart({ part, open, onToggle }) {
  return (
    <div style={{ border: '1px solid var(--border-color, rgba(128,128,128,0.25))', borderRadius: 8, padding: 8 }}>
      <button type="button" className="small-btn" onClick={onToggle} aria-expanded={open}>
        {open ? 'Hide' : 'Open'} Part {part.part_number} · {Math.round(part.start_sec / 60)}:{String(Math.floor(part.start_sec % 60)).padStart(2, '0')} · {part.duration_sec}s
      </button>
      {open && <RenderedVideo result={part} />}
    </div>
  )
}

function LongVideoPlaylist({ parts }) {
  const videoRef = React.useRef(null)
  const [playing, setPlaying] = React.useState(false)
  const [partIndex, setPartIndex] = React.useState(0)
  const [src, setSrc] = React.useState(null)
  const [status, setStatus] = React.useState('Ready')
  const [error, setError] = React.useState('')

  React.useEffect(() => {
    if (!playing || !parts[partIndex]) return
    let cancelled = false
    let objectUrl = null
    setSrc(null)
    setStatus(`Loading part ${partIndex + 1} of ${parts.length}…`)
    const part = parts[partIndex]
    const load = part.video_url && (!part.video_url.startsWith('blob:') || !part.media_id)
      ? Promise.resolve({ url: part.video_url })
      : part.media_id
        ? getMedia(part.media_id).then(row => row?.blob ? { blob: row.blob } : null)
        : Promise.resolve(null)

    load.then(media => {
      if (cancelled) return
      if (!media) {
        setError(`Part ${partIndex + 1} is missing from local media storage.`)
        setStatus('Playback stopped')
        setPlaying(false)
        return
      }
      objectUrl = media.url || URL.createObjectURL(media.blob)
      setSrc(objectUrl)
      setStatus(`Part ${partIndex + 1} of ${parts.length}`)
    }).catch(reason => {
      if (cancelled) return
      setError(reason?.message || 'Could not load the next animation part.')
      setStatus('Playback stopped')
      setPlaying(false)
    })

    return () => {
      cancelled = true
      if (objectUrl?.startsWith('blob:')) URL.revokeObjectURL(objectUrl)
    }
  }, [playing, partIndex, parts])

  React.useEffect(() => {
    if (!playing || !src || !videoRef.current) return
    videoRef.current.play().catch(reason => {
      setError(reason?.message || 'Press play on the video to continue.')
      setStatus('Paused')
    })
  }, [playing, src])

  return (
    <div style={{ border: '1px solid var(--border-color, rgba(128,128,128,0.25))', borderRadius: 8, padding: 10, marginBottom: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
        <strong style={{ fontSize: 13 }}>Continuous film playback</strong>
        <span className="tool-detail" role="status">{status}</span>
      </div>
      {src && <video
        ref={videoRef}
        src={src}
        className="generated-video"
        controls
        playsInline
        preload="auto"
        onEnded={() => {
          if (partIndex + 1 < parts.length) setPartIndex(index => index + 1)
          else { setPlaying(false); setStatus('Film finished') }
        }}
        onError={() => {
          setError(`Could not decode part ${partIndex + 1}. Playback stopped.`)
          setStatus('Playback stopped')
          setPlaying(false)
        }}
      />}
      <button type="button" className="small-btn" onClick={() => {
        setError('')
        setPartIndex(0)
        setPlaying(true)
      }} disabled={playing}>
        {status === 'Film finished' ? 'Play again from start' : 'Play all parts in order'}
      </button>
      {error && <p className="tool-detail" role="alert">{error}</p>}
      <p className="tool-detail">Plays the saved parts in order. Use “Assemble and save one MP4” below to create one file with smoothed picture and audio joins.</p>
    </div>
  )
}

function RenderedLongVideo({ result }) {
  const [openPart, setOpenPart] = React.useState(null)
  const [assemblyStatus, setAssemblyStatus] = React.useState('')
  const [assembledFile, setAssembledFile] = React.useState(null)

  const assembleMovie = async () => {
    const mediaBridge = globalThis.window?.__YOGATIK_MEDIA__
    if (!mediaBridge?.joinGeneratedVideos) {
      setAssemblyStatus('Single-file assembly is available in the Yogatik desktop app.')
      return
    }
    setAssemblyStatus('Preparing rendered parts…')
    setAssembledFile(null)
    try {
      const inputs = []
      for (const [index, part] of result.parts.entries()) {
        setAssemblyStatus(`Preparing part ${index + 1} of ${result.parts.length}…`)
        const saved = part.media_id ? await getMedia(part.media_id) : null
        if (!saved?.blob) throw new Error(`Part ${index + 1} is missing from local media storage.`)
        let filePath = saved.meta?.storagePath
        if (!filePath && mediaBridge.saveGeneratedMedia) {
          const written = await mediaBridge.saveGeneratedMedia({
            bytes: new Uint8Array(await saved.blob.arrayBuffer()),
            mime: saved.mime || part.mime || 'video/mp4',
            filename: part.filename || `yogatik-part-${index + 1}.mp4`,
          })
          if (written?.success) filePath = written.path
        }
        if (!filePath) throw new Error(`Could not locate part ${index + 1} in the Yogatik media folder.`)
        const dimensions = String(part.resolution || saved.meta?.resolution || '').match(/^(\d+)x(\d+)$/i)
        inputs.push({
          path: filePath,
          duration_sec: Number(part.duration_sec) || Number(saved.meta?.duration_sec) || 0,
          has_audio: saved.meta?.has_audio ?? Boolean(saved.meta?.narrated || saved.meta?.audio_generated),
          width: dimensions ? Number(dimensions[1]) : undefined,
          height: dimensions ? Number(dimensions[2]) : undefined,
          fps: Number(part.fps || saved.meta?.fps) || 30,
        })
      }
      setAssemblyStatus('Combining video and audio into one MP4…')
      const assembled = await mediaBridge.joinGeneratedVideos({ parts: inputs })
      if (!assembled?.success) throw new Error(assembled?.error || 'The video parts could not be combined.')
      setAssembledFile(assembled)
      setAssemblyStatus('Single MP4 is ready.')
    } catch (error) {
      setAssemblyStatus(error?.message || 'Could not assemble the full video.')
    }
  }

  const downloadManifest = () => {
    const manifest = {
      title: 'Yogatik long-form animation',
      duration_sec: result.duration_sec,
      parts: result.parts.map(({ part_number, start_sec, duration_sec, filename, mime, resolution, fps }) => ({
        part_number, start_sec, duration_sec, filename, mime, resolution, fps,
      })),
      partial: !!result.partial,
      note: 'Import the downloaded video parts into an editor in part_number order. This manifest does not combine or encode the files.',
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'yogatik-animation-parts.json'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="tool-result-card">
      <div className="tool-result-header"><Film size={14} /> Long-form Animation</div>
      <p className="tool-prompt">{result.part_count} of {result.total_parts || result.part_count} parts · {Math.round(result.duration_sec / 60)} minutes rendered. Open a part to play or download it.</p>
      <RenderNotes warning={result.warning} warnings={result.warnings} />
      {result.visual_quality_note && <p className="tool-detail">{result.visual_quality_note}</p>}
      {result.partial && <p className="tool-detail" role="status">Render stopped early. The completed parts are available below. {result.error}</p>}
      {result.parts.some(part => !part.media_id && part.video_url?.startsWith('blob:')) && (
        <p className="tool-detail" role="status">Some parts could not be saved for reload. Download them before closing this chat.</p>
      )}
      {result.parts.length > 1 && <LongVideoPlaylist parts={result.parts} />}
      {result.parts.length > 1 && <div style={{ display: 'grid', gap: 6, marginBottom: 10 }}>
        <button type="button" className="small-btn" onClick={assembleMovie} disabled={/^Preparing|^Combining/.test(assemblyStatus)}>
          <Film size={12} /> {/^Preparing|^Combining/.test(assemblyStatus) ? assemblyStatus : 'Assemble and save one MP4'}
        </button>
        {assemblyStatus && <p className="tool-detail" role="status">{assemblyStatus}</p>}
        {assembledFile?.path && <div className="tool-detail" style={{ overflowWrap: 'anywhere' }}>
          Saved to <code>{assembledFile.path}</code> · {(assembledFile.bytes / 1048576).toFixed(1)} MB
          <button type="button" className="small-btn" onClick={() => globalThis.window?.__YOGATIK_DESKTOP__?.showItemInFolder?.(assembledFile.path)} style={{ marginLeft: 8 }}>
            <ExternalLink size={12} /> Show in folder
          </button>
        </div>}
      </div>}
      <button type="button" className="small-btn" onClick={downloadManifest} style={{ marginBottom: 10 }}>
        <FileDown size={12} /> Download edit manifest
      </button>
      <div style={{ display: 'grid', gap: 10 }}>
        {result.parts.map(part => <LongVideoPart
          key={part.media_id || part.part_number}
          part={part}
          open={openPart === part.part_number}
          onToggle={() => setOpenPart(value => value === part.part_number ? null : part.part_number)}
        />)}
      </div>
    </div>
  )
}

/**
 * local_video_generate output is an ANIMATED WEBP, not an MP4/WebM — a <video>
 * element cannot decode that (no browser treats WEBP as a video codec
 * container), it would silently show a black box. An <img> plays an animated
 * WEBP natively, so this is a distinct component rather than a RenderedVideo
 * mime-branch — the two have different failure DOMs, not just different props.
 */
function RenderedLocalVideo({ result }) {
  const [src, setSrc] = React.useState(result.video_url && !result.video_url.startsWith('blob:') ? result.video_url : null)
  const [gone, setGone] = React.useState(false)

  React.useEffect(() => {
    if (src && !src.startsWith('blob:')) return
    if (!result.media_id) return
    let url = null
    let cancelled = false
    getMedia(result.media_id).then((row) => {
      if (cancelled) return
      if (!row?.blob) { setGone(true); return }
      url = URL.createObjectURL(row.blob)
      setSrc(url)
    }).catch(() => setGone(true))
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url) }
  }, [result.media_id])

  const mb = result.bytes ? (result.bytes / 1048576).toFixed(1) : null

  return (
    <div className="tool-result-card">
      <div className="tool-result-header"><Film size={14} /> Locally Generated Clip (animated {result.mime === 'image/gif' ? 'GIF' : 'WEBP'})</div>
      {src
        ? <img src={src} alt="Generated animated clip" className="generated-video" loading="lazy" onError={() => {
            if (result.media_id) {
              getMedia(result.media_id).then(row => {
                if (row?.blob) setSrc(URL.createObjectURL(row.blob))
                else setGone(true)
              }).catch(() => setGone(true))
            } else {
              setGone(true)
            }
          }} />
        : <p className="tool-detail">{gone ? 'This clip was cleared to make room for newer ones.' : 'Loading clip…'}</p>}
      <p className="tool-prompt">
        {result.fps}fps · {result.frames} frames{mb ? ` · ${mb} MB` : ''} · {result.checkpoint}
      </p>
      {src && (
        <a className="small-btn" href={src} download={result.filename || 'local_video.webp'}>
          <FileDown size={12} /> Download {result.mime === 'image/gif' ? 'GIF' : 'WEBP'}
        </a>
      )}
    </div>
  )
}

/** On-device narration audio. Same media-store recovery as video. */
function RenderedAudio({ result, title = 'Narrated Audio' }) {
  const [src, setSrc] = React.useState(result.audio_url && !result.audio_url.startsWith('blob:') ? result.audio_url : null)
  const [gone, setGone] = React.useState(false)

  React.useEffect(() => {
    if (!result.audio_url?.startsWith('blob:')) return
    return () => URL.revokeObjectURL(result.audio_url)
  }, [result.audio_url])

  React.useEffect(() => {
    if (src && !src.startsWith('blob:')) return
    if (!result.media_id) return
    let url = null, cancelled = false
    getMedia(result.media_id).then((row) => {
      if (cancelled) return
      if (!row?.blob) { setGone(true); return }
      url = URL.createObjectURL(row.blob)
      setSrc(url)
    }).catch(() => setGone(true))
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url) }
  }, [result.media_id])

  return (
    <div className="tool-result-card">
      <div className="tool-result-header"><Volume2 size={14} /> {title}</div>
      {src
        ? <audio src={src} controls preload="metadata" style={{ width: '100%', marginTop: 6 }} onError={() => {
            if (result.media_id) {
              getMedia(result.media_id).then(row => {
                if (row?.blob) setSrc(URL.createObjectURL(row.blob))
                else setGone(true)
              }).catch(() => setGone(true))
            } else {
              setGone(true)
            }
          }} />
        : <p className="tool-detail">{gone ? 'This audio was cleared to make room for newer files.' : 'Loading audio…'}</p>}
      <p className="tool-prompt">
        {result.duration_sec ? `${result.duration_sec}s · ` : ''}{result.voice || (title.startsWith('ComfyUI') ? 'ComfyUI' : 'elevenlabs/kokoro')}{result.bytes ? ` · ${(result.bytes / 1048576).toFixed(1)} MB` : ''}
      </p>
      {src && (
        <a className="small-btn" href={src} download={result.filename || 'audio.wav'}>
          <FileDown size={12} /> Download Audio
        </a>
      )}
    </div>
  )
}

/** On-device or generated image. Recovers cleanly from media-store if blob URL is stale. */
function RenderedImage({ result, isSticker = false }) {
  const initialUrl = (result.image_url && !result.image_url.startsWith('blob:'))
    ? result.image_url
    : (result.display_url && !result.display_url.startsWith('blob:'))
      ? result.display_url
      : null
  const [src, setSrc] = React.useState(initialUrl)
  const [gone, setGone] = React.useState(false)

  React.useEffect(() => {
    if (src && !src.startsWith('blob:')) return
    if (!result.media_id) {
      if (result.image_url) setSrc(result.image_url)
      else if (result.display_url) setSrc(result.display_url)
      return
    }
    let url = null, cancelled = false
    getMedia(result.media_id).then((row) => {
      if (cancelled) return
      if (!row?.blob) {
        if (result.image_url && !result.image_url.startsWith('blob:')) setSrc(result.image_url)
        else setGone(true)
        return
      }
      url = URL.createObjectURL(row.blob)
      setSrc(url)
    }).catch(() => {
      if (result.image_url && !result.image_url.startsWith('blob:')) setSrc(result.image_url)
      else setGone(true)
    })
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url) }
  }, [result.media_id, result.image_url, result.display_url])

  const title = isSticker ? `Sticker Graphic (${result.style || 'Vector'})` : 'Generated Image'
  const filename = isSticker
    ? `sticker_${(result.prompt || 'graphic').toLowerCase().replace(/\s+/g, '_')}.png`
    : (result.filename || 'generated_image.png')

  return (
    <div className="tool-result-card" style={isSticker ? { borderLeft: '4px solid var(--accent-color, #ff6b35)' } : {}}>
      <div className="tool-result-header">{isSticker ? <Sparkles size={14} /> : <Image size={14} />} {title}</div>
      {src ? (
        <div style={isSticker ? { textAlign: 'center', background: 'rgba(255,255,255,0.02)', padding: 12, borderRadius: 8, margin: '8px 0' } : {}}>
          <img
            src={src}
            alt={result.prompt || 'Generated graphic'}
            className="generated-image"
            style={isSticker ? { maxHeight: 220, objectFit: 'contain' } : {}}
            loading="lazy"
            onError={() => {
              if (result.image_url && !result.image_url.startsWith('blob:') && src !== result.image_url) {
                setSrc(result.image_url)
              } else if (result.media_id) {
                getMedia(result.media_id).then(row => {
                  if (row?.blob) setSrc(URL.createObjectURL(row.blob))
                  else setGone(true)
                }).catch(() => setGone(true))
              } else {
                setGone(true)
              }
            }}
          />
        </div>
      ) : (
        <p className="tool-detail">{gone ? 'This image was cleared to make room for newer ones.' : 'Loading image…'}</p>
      )}
      {result.prompt && (
        <div style={{ margin: '8px 0 4px', position: 'relative' }}>
          <p className="tool-prompt" style={{ margin: 0, paddingRight: 60, fontSize: 11.5, color: 'var(--text-secondary)' }}>
            <span style={{ color: 'var(--accent-color, #ff6b35)', fontWeight: 600 }}>Prompt:</span> "{result.prompt}"
          </p>
          <CopyButton text={result.prompt} title="Copy full image prompt" style={{ position: 'absolute', top: 0, right: 0 }} />
        </div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '6px 0 8px', fontSize: 10.5 }}>
        {result.model && (
          <span style={{ background: 'rgba(255,255,255,0.06)', padding: '2px 6px', borderRadius: 4, color: '#89b4fa', fontWeight: 600 }}>
            Model: {result.model}
          </span>
        )}
        {result.resolution && (
          <span style={{ background: 'rgba(255,255,255,0.06)', padding: '2px 6px', borderRadius: 4, color: '#a6adc8' }}>
            {result.resolution}
          </span>
        )}
        {result.aspect_ratio && (
          <span style={{ background: 'rgba(255,255,255,0.06)', padding: '2px 6px', borderRadius: 4, color: '#a6adc8' }}>
            {result.aspect_ratio}
          </span>
        )}
        {result.style && result.style !== 'photorealistic' && (
          <span style={{ background: 'rgba(255,255,255,0.06)', padding: '2px 6px', borderRadius: 4, color: '#f9e2af' }}>
            Style: {result.style}
          </span>
        )}
      </div>
      {src && (
        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
          <a
            href={src}
            download={filename}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              background: 'var(--accent-color, #ff6b35)', color: '#fff',
              textDecoration: 'none', padding: '5px 12px', borderRadius: 6,
              fontSize: 12, fontWeight: 600,
            }}
          >
            <FileDown size={14} /> Download {isSticker ? 'Sticker Graphic' : 'Image (PNG)'}
          </a>
        </div>
      )}
    </div>
  )
}

/** Files a tool produced (e.g. code_execute writing a PDF), as download links.
 *  Bytes live in the media store; a fresh object URL is minted on demand. */
function RenderedFiles({ files }) {
  const download = async (f) => {
    try {
      const row = await getMedia(f.media_id)
      if (!row?.blob) return
      const url = URL.createObjectURL(row.blob)
      const a = document.createElement('a')
      a.href = url; a.download = f.name; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch { /* cleared */ }
  }
  return (
    <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {files.map((f, i) => (
        <button key={i} className="small-btn" onClick={() => download(f)} title={`${f.mime} · ${f.bytes} bytes`}>
          <FileDown size={12} /> {f.name}{f.bytes ? ` (${(f.bytes / 1024).toFixed(0)} KB)` : ''}
        </button>
      ))}
    </div>
  )
}

function FileDiffViewer({ diff, oldString, newString }) {
  const [expanded, setExpanded] = React.useState(true)

  let lines = []
  if (diff && typeof diff === 'string') {
    lines = diff.split('\n')
  } else if (oldString !== undefined || newString !== undefined) {
    const oldLines = String(oldString || '').split('\n').filter(Boolean)
    const newLines = String(newString || '').split('\n').filter(Boolean)
    lines = [
      ...oldLines.map(l => `-${l}`),
      ...newLines.map(l => `+${l}`),
    ]
  }

  if (!lines.length) return null

  const displayLines = expanded ? lines : lines.slice(0, 8)

  return (
    <div style={{ marginTop: 8, borderRadius: 6, border: '1px solid rgba(255,255,255,0.08)', overflow: 'hidden' }}>
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        padding: '4px 8px', background: 'rgba(0,0,0,0.3)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary, #94a3b8)'
      }}>
        <span>Diff Preview ({lines.length} line{lines.length === 1 ? '' : 's'})</span>
        {lines.length > 8 && (
          <button
            onClick={() => setExpanded(e => !e)}
            style={{ background: 'transparent', border: 'none', color: '#38bdf8', cursor: 'pointer', fontSize: 11 }}
          >
            {expanded ? 'Collapse diff' : `Show all (+${lines.length - 8} lines)`}
          </button>
        )}
      </div>
      <div style={{
        fontFamily: 'monospace', fontSize: 11.5, lineHeight: 1.45,
        maxHeight: expanded ? 260 : 160, overflowY: 'auto', background: 'rgba(0,0,0,0.4)', padding: '6px 8px'
      }}>
        {displayLines.map((line, idx) => {
          const isAdd = line.startsWith('+')
          const isDel = line.startsWith('-')
          const bg = isAdd ? 'rgba(16, 185, 129, 0.12)' : isDel ? 'rgba(239, 68, 68, 0.12)' : 'transparent'
          const color = isAdd ? '#34d399' : isDel ? '#f87171' : 'var(--text-secondary, #cbd5e1)'
          return (
            <div key={idx} style={{ background: bg, color, padding: '1px 4px', borderRadius: 2 }}>
              {line}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function WorkspaceFileModCard({ result, tool }) {
  const [accepted, setAccepted] = React.useState(false)
  const [rolledBack, setRolledBack] = React.useState(false)
  const [loading, setLoading] = React.useState(false)
  const [statusMsg, setStatusMsg] = React.useState('')

  const handleRollback = async () => {
    setLoading(true)
    try {
      const snapshots = await listSnapshots(result.path)
      if (!snapshots.length) {
        setStatusMsg('No prior snapshot recorded for this file.')
        setLoading(false)
        return
      }
      const latest = snapshots[0]
      const res = await rollbackSnapshot(latest.id, (args) => fsWriteTool.execute(args))
      if (res.success) {
        setRolledBack(true)
        setAccepted(false)
        setStatusMsg('↺ Restored previous file version!')
      } else {
        setStatusMsg(res.error || 'Rollback failed')
      }
    } catch (e) {
      setStatusMsg(e?.message || 'Rollback failed')
    } finally {
      setLoading(false)
    }
  }

  const isEdit = tool === 'fs_edit' || tool === 'fs_replace_content' || tool === 'fs_patch' || tool === 'fs_multi_replace'
  const title = isEdit ? 'File Modified' : 'File Saved'

  return (
    <div className="tool-result-card" style={{ borderLeft: accepted ? '4px solid #3b82f6' : '4px solid #10b981', padding: 12 }}>
      <div className="tool-result-header" style={{ color: accepted ? '#60a5fa' : '#10b981', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
          <Files size={14} /> {title} {accepted ? '(Accepted)' : ''}
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <CopyButton text={result.path || ''} title="Copy Path" label="Copy Path" iconSize={11} />
        </div>
      </div>
      <div className="tool-detail" style={{ margin: '6px 0', fontSize: 12.5 }}>
        Target: <code style={{ background: 'var(--code-bg, rgba(0,0,0,0.2))', padding: '2px 6px', borderRadius: 4 }}>{result.path}</code>
      </div>
      {result.message && <div className="tool-detail" style={{ opacity: 0.8, fontSize: 12 }}>{result.message}</div>}

      <FileDiffViewer diff={result.diff} oldString={result.old_string} newString={result.new_string} />

      {statusMsg && (
        <div style={{ marginTop: 6, fontSize: 12, color: rolledBack ? '#10b981' : '#f87171', fontWeight: 600 }}>
          {statusMsg}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
        {!accepted && !rolledBack && (
          <button
            className="small-btn"
            onClick={() => setAccepted(true)}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 5,
              background: '#064e3b', color: '#6ee7b7', border: '1px solid #059669',
              padding: '4px 10px', borderRadius: 6, fontSize: 11.5, cursor: 'pointer', fontWeight: 600,
            }}
            title="Mark this file edit as reviewed and accepted"
          >
            <Check size={12} /> Accept Change
          </button>
        )}
        {!rolledBack && (
          <button
            className="small-btn"
            onClick={handleRollback}
            disabled={loading}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 5,
              background: '#1e293b', color: '#38bdf8', border: '1px solid #334155',
              padding: '4px 10px', borderRadius: 6, fontSize: 11.5, cursor: 'pointer', fontWeight: 600,
            }}
            title="Restore this file to the state before the AI edited it"
          >
            <RotateCcw size={12} /> {loading ? 'Restoring…' : '↺ Undo / Rollback'}
          </button>
        )}
      </div>
    </div>
  )
}

function BackgroundTaskCard({ result }) {
  const safe = (v) => (v == null ? '' : String(v))
  return (
    <div className="tool-result-card" style={{ borderLeft: '4px solid #a855f7', padding: 12 }}>
      <div className="tool-result-header" style={{ color: '#a855f7', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
          <Activity size={14} /> Background Worker Active
        </span>
        <span style={{ background: 'rgba(168, 85, 247, 0.15)', color: '#d8b4fe', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600 }}>
          {safe(result?.status).toUpperCase() || 'RUNNING'}
        </span>
      </div>
      <div style={{ margin: '8px 0', fontSize: 13, fontWeight: 600 }}>{safe(result?.title)}</div>
      <div className="tool-detail" style={{ fontSize: 12, opacity: 0.85 }}>{safe(result?.message)}</div>
      <div style={{ marginTop: 8, fontSize: 11, opacity: 0.6, fontFamily: 'monospace' }}>
        Task ID: {safe(result?.taskId)}
      </div>
    </div>
  )
}

function TestAndHealCard({ result }) {
  const safe = (v) => (v == null ? '' : String(v))
  const [showRaw, setShowRaw] = React.useState(false)
  const isPassed = Boolean(result.passed)
  const passedCount = safe(result.passed_count ?? (isPassed ? 1 : 0))
  const failedCount = safe(result.failed_count ?? (isPassed ? 0 : 1))
  const assertions = Array.isArray(result.assertion_failures) ? result.assertion_failures : []

  return (
    <div
      className="tool-result-card"
      style={{
        borderLeft: isPassed ? '4px solid #10b981' : '4px solid #ef4444',
        padding: 12,
        borderRadius: 8,
      }}
    >
      <div className="tool-result-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, color: isPassed ? '#10b981' : '#f87171' }}>
          <Code size={14} /> {isPassed ? 'Test Suite Passed' : 'Test Suite Failed'}
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 12, background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', fontWeight: 600 }}>
            ✓ {passedCount} passed
          </span>
          {failedCount > 0 && (
            <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 12, background: 'rgba(239, 68, 68, 0.15)', color: '#f87171', fontWeight: 600 }}>
              ✕ {failedCount} failed
            </span>
          )}
        </div>
      </div>

      <div style={{ margin: '8px 0', fontSize: 12, fontFamily: 'monospace', opacity: 0.85 }}>
        <code>{safe(result.command) || 'npm test'}</code>
      </div>

      {result.message && (
        <div style={{ fontSize: 12.5, marginBottom: 8, color: isPassed ? 'var(--text-primary)' : '#fca5a5' }}>
          {safe(result.message)}
        </div>
      )}

      {assertions.length > 0 && (
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: '#f87171' }}>
            Assertion Failures ({assertions.length})
          </div>
          {assertions.map((a, idx) => (
            <div
              key={idx}
              style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 12,
              }}
            >
              <div style={{ fontWeight: 600, color: '#fca5a5' }}>
                {safe(a.file) ? `${safe(a.file)}${safe(a.line) ? `:${safe(a.line)}` : ''}` : 'Failure'} {safe(a.title) ? `— ${safe(a.title)}` : ''}
              </div>
              {a.expected && (
                <div style={{ fontSize: 11, fontFamily: 'monospace', marginTop: 3 }}>
                  <span style={{ color: '#10b981' }}>Expected: {safe(a.expected)}</span> · <span style={{ color: '#f87171' }}>Received: {safe(a.received)}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {(result.stdout_tail || result.stderr) && (
        <div style={{ marginTop: 8 }}>
          <button
            className="tool-error-toggle"
            onClick={() => setShowRaw(r => !r)}
            style={{ fontSize: 11, background: 'transparent', border: 'none', color: 'var(--text-secondary, #94a3b8)', cursor: 'pointer', padding: 0 }}
          >
            {showRaw ? 'Hide runner logs' : 'Show runner logs'}
          </button>
          {showRaw && (
            <pre className="code-output" style={{ maxHeight: 200, overflowY: 'auto', marginTop: 4, fontSize: 11.5 }}>
              {safe(result.stdout_tail) || safe(result.stderr)}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Tool Result Display ───
/**
 * Memoised: a card can hold a rendered image, video or chart, and re-running
 * that for every animation frame of the surrounding answer was pure waste.
 * Results are immutable once produced, so identity comparison is enough.
 */
const ToolResultCardInner = React.memo(function ToolResultCard({ tool, result }) {
  try {
    if (tool === 'test_and_heal' || tool === 'test_runner') {
      return <TestAndHealCard result={result} />
    }
    if (['fs_edit', 'fs_write', 'fs_replace_content', 'fs_patch', 'fs_multi_replace'].includes(tool) && result?.path) {
      return <WorkspaceFileModCard result={result} tool={tool} />
    }
    if ((tool === 'text_to_audio' || tool === 'podcast_generate' || tool === 'audio_overview') && result?.success !== false && (result.audio_url || result.media_id)) {
      const title = tool === 'podcast_generate' ? 'Generated Multi-Speaker Podcast' : tool === 'audio_overview' ? 'Audio Overview / Briefing' : 'Narrated Audio'
      return <RenderedAudio result={result} title={title} />
    }
    const Icon = TOOL_ICONS[tool] || Wrench
    if (!result || result.success === false || (result.error && /^(web_extract|web_search|deep_research)$/.test(tool))) {
      return <ToolErrorCard Icon={Icon} tool={tool} error={result?.error} />
    }

    // Crash containment: coerce any result field to a safe string before
    // rendering as a React child. Tool results come from 178+ tools, MCP
    // servers, and model-generated calls — any field can be an object.
    const safe = (v) => (v == null ? '' : typeof v === 'string' ? v : String(v))


  // Wrap result so every field access is coerced to a safe React child.
  // Functions (e.g. Array.prototype.map) pass through unchanged.
  const _r = new Proxy(result, {
    get(target, key) {
      const v = Reflect.get(target, key)
      if (typeof v === 'function') return v.bind(target)
      return safe(v)
    }
  })

  if (tool === 'spawn_agents' && Array.isArray(result.results)) {
    const safe = (v) => (v == null ? '' : String(v))
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Users size={14} /> Delegated to {safe(result.delegated)} agent{safe(result.delegated) === 1 ? '' : 's'}</div>
        {result.results.map((r, i) => (
          <div key={i} style={{ marginTop: 8 }}>
            <div className="personalise-sub" style={{ fontWeight: 600, marginBottom: 2 }}>{safe(r.agent)} <span style={{ opacity: .6 }}>· {safe(r.role)}</span></div>
            <div className="code-output" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto', padding: 10, fontSize: 13 }}>{safe(r.result)}</div>
          </div>
        ))}
      </div>
    )
  }

  if (tool === 'image_generate' && (result.image_url || result.display_url || result.media_id)) {
    return <RenderedImage result={result} isSticker={false} />
  }

  if (tool === 'sticker_generate' && (result.image_url || result.display_url || result.media_id)) {
    return <RenderedImage result={result} isSticker={true} />
  }

  if (tool === 'video_render' && result.long_form && Array.isArray(result.parts)) {
    return <RenderedLongVideo result={result} />
  }

  if (tool === 'comfy_workflow' && (
    (Array.isArray(result.display_urls) && result.display_urls.length) ||
    (Array.isArray(result.video_assets) && result.video_assets.length) ||
    (Array.isArray(result.audio_assets) && result.audio_assets.length)
  )) {
    const engineTitle = result.engine === 'yogatik-local-diffusers'
      ? 'Yogatik Local Diffusion Output'
      : 'Workflow Generated Media'
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Film size={14} /> {engineTitle}</div>
        <p className="tool-detail">Generated media assets are saved locally and can be reused or combined with video_render.</p>
        {(result.display_urls || []).map((url, index) => (
          <RenderedImage
            key={(result.media_ids && result.media_ids[index]) || `img-${index}`}
            result={{ display_url: url, media_id: result.media_ids?.[index], prompt: result.outputs?.[index]?.filename || `Output ${index + 1}` }}
            isSticker={false}
          />
        ))}
        {(result.video_assets || []).map((asset, index) => ['image/webp', 'image/gif'].includes(asset.mime)
          ? <RenderedLocalVideo key={asset.media_id || index} result={{ ...asset, fps: asset.fps || 6, frames: asset.frames || 0, checkpoint: engineTitle }} />
          : <RenderedVideo key={asset.media_id || index} result={{ ...asset, duration_sec: asset.duration_sec || 0, resolution: asset.resolution || 'Generated clip', fps: asset.fps || 0 }} />
        )}
        {(result.audio_assets || []).map((asset, index) => <RenderedAudio key={asset.media_id || `audio-${index}`} result={asset} title={`Generated Audio ${index + 1}`} />)}
      </div>
    )
  }

  if (tool === 'video_render' && (result.video_url || result.media_id)) {
    return <RenderedVideo result={result} />
  }

  // Local generation reuses the same generic image/video card — the fields
  // (image_url/display_url/media_id, video_url/media_id) are identical to
  // image_generate/video_render, only the source differs.
  if (tool === 'local_image_generate' && (result.image_url || result.display_url || result.media_id)) {
    return <RenderedImage result={result} isSticker={false} />
  }

  if (tool === 'local_video_generate' && (result.video_url || result.media_id)) {
    return result.mime?.startsWith('video/')
      ? <RenderedVideo result={result} />
      : <RenderedLocalVideo result={result} />
  }

  if (tool === 'local_text_to_video' && (result.video_url || result.media_id)) {
    return <RenderedVideo result={result} />
  }

  if (tool === 'chart' && result.image_url) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Image size={14} /> Chart</div>
        <img src={result.image_url} alt={result.title || 'Chart'}
          className="generated-image" loading="lazy" />
        <a
          href={result.image_url}
          download="chart.png"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            background: 'var(--accent-color, #ff6b35)', color: '#fff',
            textDecoration: 'none', padding: '4px 10px', borderRadius: 6,
            fontSize: 12, fontWeight: 600, marginTop: 6,
          }}
        >
          <FileDown size={14} /> Download Chart
        </a>
      </div>
    )
  }

   if (tool === 'code_execute') {
     const safe = (v) => (v == null ? '' : String(v))
     return (
       <div className="tool-result-card">
         <div className="tool-result-header">
           <Code size={14} /> Code Execution
           {result.execution_time && (
             <span className="tool-result-meta">
               {safe((result.execution_time / 1000).toFixed(2))}s
             </span>
           )}
         </div>
         {result.stdout && (
           <>
             <div className="tool-detail" style={{ marginBottom: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
               Standard Output:
             </div>
             <div className="code-output" style={{ position: 'relative' }}>
               <CopyButton text={safe(result.stdout)} title="Copy output" style={{
                   position: 'absolute', top: 4, right: 4,
                   background: 'var(--bg-input)', border: '1px solid var(--border)',
                   borderRadius: 3, padding: '2px 4px', fontSize: 10, cursor: 'pointer'
                 }} />
               <pre className="code-output" style={{ margin: 0, overflowX: 'auto' }}>{safe(result.stdout)}</pre>
             </div>
           </>
         )}
         {result.stderr && (
           <>
             <div className="tool-detail" style={{ marginTop: 12, marginBottom: 4, fontSize: 12, color: 'var(--text-secondary)' }}>
               Standard Error:
             </div>
             <div className="code-output error" style={{ position: 'relative' }}>
               <CopyButton text={safe(result.stderr)} title="Copy error" style={{
                   position: 'absolute', top: 4, right: 4,
                   background: 'var(--bg-input)', border: '1px solid var(--border)',
                   borderRadius: 3, padding: '2px 4px', fontSize: 10, cursor: 'pointer'
                 }} />
               <pre className="code-output error" style={{ margin: 0, overflowX: 'auto' }}>{safe(result.stderr)}</pre>
             </div>
           </>
         )}
         {/* `output` is what code_execute actually returns; it must still render when
             the script ALSO wrote a warning to stderr, or the answer disappears and
             only the warning is shown. */}
         {(result.output && !result.stdout) && (
           <>
             <div className="code-output" style={{ position: 'relative' }}>
               <CopyButton text={safe(result.output)} title="Copy output" style={{
                   position: 'absolute', top: 4, right: 4,
                   background: 'var(--bg-input)', border: '1px solid var(--border)',
                   borderRadius: 3, padding: '2px 4px', fontSize: 10, cursor: 'pointer'
                 }} />
               <pre className="code-output" style={{ margin: 0, overflowX: 'auto' }}>{safe(result.output)}</pre>
             </div>
           </>
         )}
         {result.files?.length > 0 && <RenderedFiles files={result.files} />}
       </div>
     );
   }

  if (tool === 'weather' && result.current) {
    const safe = (v) => (v == null ? '' : String(v))
    const c = result.current
    // Read the units off the RESULT. These were literal "°C" and "km/h" in the
    // markup, which was true only for as long as the request was always metric.
    const tUnit = safe(result.temperature_unit) || '°C'
    const wUnit = safe(result.wind_unit) || 'km/h'
    return (
      <div className="tool-result-card weather-card">
        <div className="tool-result-header"><CloudSun size={14} /> {safe(result.location)}</div>
        <div className="weather-current">
          <span className="weather-temp">{safe(c.temperature)}{tUnit}</span>
          <span className="weather-condition">{safe(c.condition)}</span>
        </div>
        <div className="weather-details">
          Feels like {safe(c.feels_like)}{tUnit} · Humidity {safe(c.humidity)}% · Wind {safe(c.wind_speed)} {wUnit}
        </div>
        {result.forecast && (
          <div className="weather-forecast">
            {result.forecast.slice(0, 5).map((f, i) => (
              <div key={i} className="forecast-day">
                <span className="forecast-date">{new Date(safe(f.date)).toLocaleDateString(undefined, { weekday: 'short' })}</span>
                <span>{safe(f.low)}°–{safe(f.high)}°</span>
                <span className="forecast-cond">{safe(f.condition)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  if (tool === 'calculator') {
    const safe = (v) => (v == null ? '' : String(v))
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Calculator size={14} /> Calculator</div>
        <div className="calc-result">{safe(result.formatted) || safe(result.result)}</div>
      </div>
    )
  }

   if (tool === 'translate') {
     const safe = (v) => (v == null ? '' : String(v))
     return (
       <div className="tool-result-card">
         <div className="tool-result-header">
           <Languages size={14} /> Translation ({safe(result.source_lang)} → {safe(result.target_lang)})
           {safe(result.source_text) && safe(result.translated) && (
             <div className="tool-result-meta" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
               {Math.round((1 - (safe(result.translated).length || 0) / (safe(result.source_text).length || 1)) * 100)}% length change
             </div>
           )}
         </div>
         <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginTop: '12px' }}>
           <div>
             <div className="tool-detail" style={{ marginBottom: '4px', fontSize: 12, color: 'var(--text-secondary)' }}>
               Original Text ({safe(result.source_lang)})
             </div>
             <div className="translation-original" style={{ position: 'relative', background: 'var(--bg-input)', borderRadius: 6, padding: '12px', minHeight: '60px' }}>
               <CopyButton text={safe(result.source_text)} title="Copy original" style={{
                   position: 'absolute', top: 8, right: 8,
                   background: 'var(--bg-tertiary)', border: '1px solid var(--border)',
                   borderRadius: 3, padding: '2px 6px', fontSize: 10, cursor: 'pointer'
                 }} />
               <p style={{ margin: 0, wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>{safe(result.source_text)}</p>
             </div>
           </div>
           <div>
             <div className="tool-detail" style={{ marginBottom: '4px', fontSize: 12, color: 'var(--text-secondary)' }}>
               Translated Text ({safe(result.target_lang)})
             </div>
             <div className="translation-result" style={{ position: 'relative', background: 'var(--bg-tertiary)', borderRadius: 6, padding: '12px', minHeight: '60px' }}>
               <CopyButton text={safe(result.translated)} title="Copy translation" style={{
                   position: 'absolute', top: 8, right: 8,
                   background: 'var(--bg-input)', border: '1px solid var(--border)',
                   borderRadius: 3, padding: '2px 6px', fontSize: 10, cursor: 'pointer'
                 }} />
               <p style={{ margin: 0, wordBreak: 'break-word', whiteSpace: 'pre-wrap' }}>{safe(result.translated)}</p>
             </div>
           </div>
         </div>
       </div>
     )
   }

   if (tool === 'unit_convert') {
     const safe = (v) => (v == null ? '' : String(v))
     return (
       <div className="tool-result-card">
         <div className="tool-result-header">
           <Ruler size={14} /> Unit Conversion
           {result.formula && (
             <div className="tool-result-meta" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
               {safe(result.formula)}
             </div>
           )}
         </div>
         <div className="calc-result">{safe(result.formatted || result.output)}</div>
         {result.explanation && (
           <div className="tool-detail" style={{ marginTop: '12px', fontSize: 12, color: 'var(--text-secondary)' }}>
             {safe(result.explanation)}
           </div>
         )}
         <div style={{ marginTop: '12px', display: 'flex', justifyContent: 'flex-end' }}>
           <CopyButton text={safe(result.formatted || result.output)} title="Copy Result"
             className="small-btn" iconSize={12} label="Copy Result"
             style={{ padding: '4px 8px', fontSize: 12 }} />
         </div>
       </div>
     )
   }

   if (tool === 'hash') {
     const safe = (v) => (v == null ? '' : String(v))
     return (
       <div className="tool-result-card">
         <div className="tool-result-header">
           <Hash size={14} /> {safe(result.algorithm?.toUpperCase())}
           {result.input_length && (
             <div className="tool-result-meta" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
               {safe(result.input_length)} characters hashed
             </div>
           )}
         </div>
         <div className="code-output" style={{ position: 'relative', wordBreak: 'break-all', background: 'var(--code-bg)', padding: '12px', borderRadius: 6, marginTop: '8px' }}>
           <CopyButton text={safe(result.result)} title="Copy hash" style={{
               position: 'absolute', top: 8, right: 8,
               background: 'var(--bg-input)', border: '1px solid var(--border)',
               borderRadius: 3, padding: '2px 6px', fontSize: 10, cursor: 'pointer'
             }} />
           <div style={{ margin: 0, fontFamily: 'monospace' }}>{safe(result.result)}</div>
         </div>

         {result.alternatives && result.alternatives.length > 0 && (
           <div className="tool-detail" style={{ marginTop: '12px', fontSize: 12, color: 'var(--text-secondary)' }}>
             Also available as:
             <div style={{ marginTop: '4px', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
               {result.alternatives.map((alt, index) => (
                 <div key={index} style={{ background: 'var(--bg-input)', border: '1px solid var(--border)', borderRadius: 4, padding: '4px 8px', fontSize: 11 }}>
                   {alt.label}: <code style={{ fontFamily: 'monospace', background: 'var(--code-bg)', padding: '2px 4px', borderRadius: 3 }}>{alt.value}</code>
                 </div>
               ))}
             </div>
           </div>
         )}
       </div>
     )
   }

  if (tool === 'ip_lookup' && result.ip) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><MapPin size={14} /> IP Lookup: {result.ip}</div>
        <div className="tool-detail">{result.city}, {result.region}, {result.country}</div>
        <div className="tool-detail">ISP: {result.isp} · TZ: {result.timezone}</div>
      </div>
    )
  }

  if (tool === 'whois' && result.domain) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Search size={14} /> WHOIS: {result.domain}</div>
        <div className="tool-detail">Registrar: {result.registrar}</div>
        <div className="tool-detail">Created: {result.creation_date} · Expires: {result.expiration_date}</div>
      </div>
    )
  }

  if (tool === 'rss_feed' && result.items) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Rss size={14} /> {result.feed_title || 'RSS Feed'}</div>
        {result.items.slice(0, 5).map((item, i) => (
          <div key={i} className="tool-detail">
            <a href={item.link} target="_blank" rel="noopener">{item.title}</a>
          </div>
        ))}
      </div>
    )
  }

  if (tool === 'qr_generate' && result.image_url) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><QrCode size={14} /> QR Code</div>
        <img src={result.image_url} alt={`QR code for ${result.data || ''}`} className="generated-image" style={{ maxWidth: 200 }} />
      </div>
    )
  }

  if (tool === 'summarize' && result.summary) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><FileText size={14} /> Summary</div>
        <p className="translation-result">{result.summary}</p>
      </div>
    )
  }

  if (tool === 'keyword_extract' && (result.keywords || result.phrases)) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Search size={14} /> Keywords</div>
        {result.search_query && (
          <div className="tool-detail" style={{ margin: '8px 0', fontSize: 13 }}>
            Search query: <code>{result.search_query}</code>
          </div>
        )}
        {result.keywords?.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0' }}>
            {result.keywords.map(item => (
              <span key={item.term} style={{
                padding: '4px 8px', borderRadius: 999, background: 'rgba(255,255,255,0.08)',
                border: '1px solid rgba(255,255,255,0.12)', fontSize: 12,
              }}>
                {item.term}
              </span>
            ))}
          </div>
        )}
        {result.phrases?.length > 0 && (
          <div className="tool-detail" style={{ fontSize: 13 }}>
            <strong>Key phrases:</strong> {result.phrases.map(p => p.term).join(' · ')}
          </div>
        )}
      </div>
    )
  }

  if (tool === 'entity_extract' && (
    result.people?.length || result.organizations?.length || result.locations?.length ||
    result.dates?.length || result.urls?.length || result.emails?.length || result.numbers?.length
  )) {
    const renderGroup = (label, values) => values?.length ? (
      <div className="tool-detail" style={{ marginTop: 6, fontSize: 13 }}>
        <strong>{label}:</strong> {values.join(' · ')}
      </div>
    ) : null
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><BookOpen size={14} /> Entities</div>
        {renderGroup('People', result.people)}
        {renderGroup('Organizations', result.organizations)}
        {renderGroup('Locations', result.locations)}
        {renderGroup('Dates', result.dates)}
        {renderGroup('Numbers', result.numbers)}
        {renderGroup('Emails', result.emails)}
        {renderGroup('URLs', result.urls)}
        {result.acronyms?.length > 0 && renderGroup('Acronyms', result.acronyms)}
        {result.proper_nouns?.length > 0 && renderGroup('Other proper nouns', result.proper_nouns)}
      </div>
    )
  }

  if (tool === 'query_refine' && (result.search_query || result.cleaned_query || result.subqueries)) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Sliders size={14} /> Query Refiner</div>
        {result.intent && (
          <div className="tool-detail" style={{ margin: '4px 0', fontSize: 13 }}>
            Intent: <strong>{result.intent}</strong>
          </div>
        )}
        {result.cleaned_query && (
          <div className="tool-detail" style={{ margin: '4px 0', fontSize: 13 }}>
            Cleaned: {result.cleaned_query}
          </div>
        )}
        {result.search_query && (
          <div className="tool-detail" style={{ margin: '4px 0', fontSize: 13 }}>
            Search query: <code>{result.search_query}</code>
          </div>
        )}
        {result.subqueries?.length > 0 && (
          <div className="tool-detail" style={{ marginTop: 6, fontSize: 13 }}>
            <strong>Subqueries:</strong> {result.subqueries.join(' | ')}
          </div>
        )}
        {result.suggested_tools?.length > 0 && (
          <div className="tool-detail" style={{ marginTop: 6, fontSize: 13 }}>
            <strong>Suggested tools:</strong> {result.suggested_tools.join(', ')}
          </div>
        )}
      </div>
    )
  }

  if (tool === 'diagram' && result.svg) {
    const svg = sanitizeSvg(result.svg)
    // Rendering nothing at all left a silent hole: the tool reported success and
    // the user saw no card and no reason. Say what happened instead.
    if (!svg) {
      return (
        <div className="tool-result-card">
          <div className="tool-result-header"><GitCompare size={14} /> Diagram</div>
          <p className="tool-detail">The diagram could not be displayed — its SVG was empty or did not survive sanitisation.</p>
        </div>
      )
    }
    const handleDownloadSvg = () => {
      const blob = new Blob([result.svg || svg], { type: 'image/svg+xml;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `diagram_${Date.now().toString(36)}.svg`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    }

    const handleDownloadPng = () => {
      try {
        const svgElement = document.querySelector('.diagram-svg svg')
        if (!svgElement) return handleDownloadSvg()
        const svgString = new XMLSerializer().serializeToString(svgElement)
        const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' })
        const URLObj = window.URL || window.webkitURL || window
        const blobURL = URLObj.createObjectURL(svgBlob)
        const image = new window.Image()
        image.onload = () => {
          const canvas = document.createElement('canvas')
          const scale = 2
          const bbox = svgElement.getBoundingClientRect()
          canvas.width = (bbox.width || 800) * scale
          canvas.height = (bbox.height || 600) * scale
          const ctx = canvas.getContext('2d')
          ctx.fillStyle = '#1e1e2e'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
          const pngUrl = canvas.toDataURL('image/png')
          const a = document.createElement('a')
          a.href = pngUrl
          a.download = `diagram_${Date.now().toString(36)}.png`
          document.body.appendChild(a)
          a.click()
          document.body.removeChild(a)
          URLObj.revokeObjectURL(blobURL)
        }
        image.src = blobURL
      } catch (err) {
        handleDownloadSvg()
      }
    }

    return (
      <div className="tool-result-card">
        <div className="tool-result-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><GitCompare size={14} /> Diagram</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="copy-btn"
              onClick={handleDownloadPng}
              title="Download high-resolution PNG image"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', fontSize: 11 }}
            >
              <FileDown size={11} /> Download PNG
            </button>
            <button
              className="copy-btn"
              onClick={handleDownloadSvg}
              title="Download vector SVG diagram"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', fontSize: 11 }}
            >
              <FileDown size={11} /> Download SVG
            </button>
            <CopyButton text={result.code || ''} title="Copy Mermaid code" label="Mermaid" iconSize={11} />
          </div>
        </div>
        {/* Mermaid renders to SVG in-browser; no backend image endpoint exists */}
        <div className="diagram-svg" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
    )
  }

  if (tool === 'diff') {
    // result.diff is an ARRAY of {type,line,content|old,new} — rendering it raw
    // threw React #31 ("objects are not valid as a React child") and killed the app.
    const hunks = Array.isArray(result.diff) ? result.diff : []
    const text = typeof result.diff === 'string'
      ? result.diff
      : hunks.map(h => h.type === 'change'
        ? `@${h.line}\n- ${h.old}\n+ ${h.new}`
        : `@${h.line}\n${h.type === 'add' ? '+' : '-'} ${h.content}`).join('\n')
    // similarity is already a percentage (0–100), not a ratio.
    const pct = Number(result.similarity)
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><GitCompare size={14} /> Diff{Number.isFinite(pct) ? ` — ${pct.toFixed(1)}% similar` : ''}{typeof result.changes === 'number' ? ` · ${result.changes} change${result.changes === 1 ? '' : 's'}` : ''}</div>
        <pre className="code-output">{text || 'No differences.'}</pre>
      </div>
    )
  }

  if (tool === 'link_preview' && result.title) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Link size={14} /> Link Preview</div>
        {result.image && <img src={result.image} alt="" className="generated-image" style={{ maxHeight: 150 }} />}
        <div className="tool-detail"><strong>{result.title}</strong></div>
        {result.description && <div className="tool-detail">{result.description}</div>}
      </div>
    )
  }

  if ((tool === 'md_to_pdf' || tool === 'document_generator' || result?.data_url || result?.pdf_data_url) && result?.filename) {
    const downloadUrl = result.pdf_data_url || result.data_url
    const handleDownload = () => {
      if (downloadUrl) {
        const a = document.createElement('a')
        a.href = downloadUrl
        a.download = result.filename
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
      }
    }
    const isPdf = result.filename.toLowerCase().endsWith('.pdf') || result.format === 'pdf'
    const isDocx = result.filename.toLowerCase().endsWith('.docx') || result.format === 'docx'
    const isExcel = result.filename.toLowerCase().endsWith('.xlsx') || result.format === 'xlsx' || result.format === 'csv'
    const isMarkdown = result.filename.toLowerCase().endsWith('.md') || result.format === 'markdown'
    const cardTitle = isPdf ? 'PDF Document Ready' : isDocx ? 'Word Document Ready' : isExcel ? 'Spreadsheet Ready' : isMarkdown ? 'Markdown Document Ready' : 'Document Ready'
    const formatBadge = (result.format || result.filename.split('.').pop() || 'FILE').toUpperCase()
    const sizeDisplay = result.size || (result.size_kb ? `${result.size_kb} KB` : (result.bytes ? `${(result.bytes / 1024).toFixed(1)} KB` : null))

    return (
      <div className="tool-result-card" style={{ borderLeft: '4px solid var(--accent-color, #ff6b35)' }}>
        <div className="tool-result-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <FileDown size={14} /> {cardTitle}
          </span>
          <span style={{ fontSize: 10, padding: '2px 6px', borderRadius: 4, background: 'rgba(255,107,53,0.12)', color: 'var(--accent-color, #ff6b35)', fontWeight: 700 }}>
            {formatBadge}
          </span>
        </div>
        <div className="tool-detail" style={{ margin: '8px 0', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span>File: <strong>{result.filename}</strong></span>
          {sizeDisplay && <span style={{ color: 'var(--text-muted)' }}>({sizeDisplay})</span>}
          {result.saved_to_workspace && (
            <span style={{ fontSize: 10, background: 'rgba(16, 185, 129, 0.12)', color: '#10b981', padding: '1px 6px', borderRadius: 4, fontWeight: 600 }}>
              ✓ Saved to Workspace
            </span>
          )}
        </div>
        {downloadUrl && (
          <button
            className="small-btn primary-btn"
            onClick={handleDownload}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              background: 'var(--accent-color, #ff6b35)', color: '#fff',
              border: 'none', padding: '6px 14px', borderRadius: 6,
              fontWeight: 600, cursor: 'pointer', marginTop: 4,
            }}
          >
            <FileDown size={14} /> Download {result.filename}
          </button>
        )}
      </div>
    )
  }

  if ((tool === 'manim_anim' || result?.tool === 'manim_anim') && result.html) {
    const handleDownloadHtml = () => {
      const blob = new Blob([result.html], { type: 'text/html;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${(result.title || 'manim_animation').replace(/[^a-z0-9_-]/gi, '_')}.html`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    }

    return (
      <div className="tool-result-card" style={{ borderLeft: '4px solid #38bdf8', padding: 12 }}>
        <div className="tool-result-header" style={{ color: '#38bdf8', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
          <Sparkles size={14} /> Manim Mathematical Animation • 60 FPS
        </div>
        <div className="tool-detail" style={{ margin: '6px 0 10px', fontSize: 13 }}>
          <strong>{result.title}</strong>
          <span style={{ marginLeft: 8, fontSize: 11, background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', padding: '2px 6px', borderRadius: 4, fontFamily: 'monospace' }}>
            {result.animationType || result.template}
          </span>
        </div>
        <div style={{ borderRadius: 8, overflow: 'hidden', border: '1px solid #1f293d', height: 320, background: '#0b0f19', marginBottom: 10 }}>
          <iframe
            srcDoc={result.html}
            title={result.title || 'Manim Animation'}
            style={{ width: '100%', height: '100%', border: 'none' }}
            sandbox="allow-scripts allow-same-origin"
          />
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className="small-btn primary-btn"
            onClick={handleDownloadHtml}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              background: '#0284c7', color: '#fff',
              border: 'none', padding: '6px 12px', borderRadius: 6,
              fontWeight: 600, cursor: 'pointer',
            }}
          >
            <FileDown size={14} /> Download Interactive HTML
          </button>
          <CopyButton
            text={result.html}
            title="Copy Animation Code"
            label="Copy Code"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              background: '#1e293b', color: '#f8fafc',
              border: '1px solid #334155', padding: '6px 12px', borderRadius: 6,
              fontWeight: 600, cursor: 'pointer',
            }}
          />
        </div>
      </div>
    )
  }

  if ((tool === 'doc_export' || tool === 'doc_enhance') && result.exported_text) {
    const handleDownload = () => {
      if (result.pptx_data_url) {
        const a = document.createElement('a')
        a.href = result.pptx_data_url
        a.download = result.filename || 'presentation.pptx'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        return
      }
      const isCsv = result.format === 'csv' || result.filename?.endsWith('.csv')
      const content = isCsv ? '\uFEFF' + result.exported_text : result.exported_text
      const blob = new Blob([content], { type: result.mime_type || 'text/plain' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = result.filename || `export.${result.format || 'txt'}`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
    return (
      <div className="tool-result-card" style={{ borderLeft: '4px solid var(--accent-color, #ff6b35)' }}>
        <div className="tool-result-header">
          <Sparkles size={14} /> {tool === 'doc_enhance' ? 'Enhanced Document & Presentation' : `Generated ${result.format?.toUpperCase()} Document`}
        </div>
        {result.enhanced_type && (
          <div className="tool-detail" style={{ color: 'var(--accent-color, #ff6b35)', fontWeight: 600, fontSize: 12, margin: '4px 0' }}>
            ✨ {result.enhanced_type}
          </div>
        )}
        <div className="tool-detail" style={{ margin: '8px 0', fontSize: 13 }}>
          File: <strong>{result.filename}</strong> ({result.exported_text.length.toLocaleString()} characters)
        </div>
        <button
          className="small-btn primary-btn"
          onClick={handleDownload}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6,
            background: 'var(--accent-color, #ff6b35)', color: '#fff',
            border: 'none', padding: '6px 12px', borderRadius: 6,
            fontWeight: 600, cursor: 'pointer', marginTop: 4,
          }}
        >
          <FileDown size={14} /> Download {result.filename}
        </button>
      </div>
    )
  }

  if ((tool === 'fs_write' || tool === 'fs_edit' || tool === 'fs_patch' || tool === 'fs_replace_content') && result.path) {
    return <WorkspaceFileModCard result={result} tool={tool} />
  }

  if ((tool === 'background_task_spawn' || tool === 'background_task') && result.taskId) {
    return <BackgroundTaskCard result={result} />
  }

  if (tool === 'timer' || tool === 'alarm') {
    return (
      <div className="tool-result-card timer-result-card">
        <div className="tool-result-header">
          <AlarmClock size={15} style={{ color: '#10b981' }} /> Alarm &amp; Timer Confirmation
          {result.duration && <span className="tool-result-meta">{result.duration}</span>}
        </div>
        <div className="timer-body">
          <div className="timer-msg">{result.message}</div>
          {result.firesAt && <div className="timer-sub">Fires at: <strong>{result.firesAt}</strong></div>}
        </div>
      </div>
    )
  }

  if (tool === 'social_search' && Array.isArray(result.results)) {
    const safe = (v) => (v == null ? '' : String(v))
    return (
      <div className="tool-result-card social-search-result-card">
        <div className="tool-result-header">
          <Share2 size={14} /> Social Intelligence: "{safe(result.query)}"
          <span className="tool-result-meta">{safe(result.platformName)} · {safe(result.count)} posts</span>
        </div>
        <div className="social-search-list">
          {result.results.map((item, i) => (
            <div key={i} className="social-search-item">
              <div className="social-search-item-header">
                <span className={`platform-pill platform-${safe(item.platform)}`}>{safe(item.platformName)}</span>
                {safe(item.published) && <span className="social-search-date">{safe(item.published)}</span>}
              </div>
              <a href={safe(item.url)} target="_blank" rel="noopener noreferrer" className="social-search-link">
                <strong>{safe(item.title)}</strong>
              </a>
              {safe(item.snippet) && <p className="social-search-snippet">{safe(item.snippet)}</p>}
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (tool === 'job_search' && Array.isArray(result.jobs)) {
    const safe = (v) => (v == null ? '' : String(v))
    return (
      <div className="tool-result-card job-search-result-card">
        <div className="tool-result-header">
          <Briefcase size={14} /> Careers & Job Portals: "{safe(result.role)}"
          <span className="tool-result-meta">{safe(result.location)} · {safe(result.count)} openings</span>
        </div>
        <div className="job-search-list">
          {result.jobs.map((job, i) => {
            const jobUrl = safe(job.url) && safe(job.url).startsWith('http')
              ? safe(job.url)
              : `https://www.google.com/search?q=${encodeURIComponent(safe(job.title) + ' ' + safe(job.company) + ' ' + safe(job.location))}`
            return (
              <div key={i} className="job-search-item">
                <div className="job-search-item-top">
                  <div className="job-title-group">
                    <a
                      href={jobUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="job-title-link"
                      onClick={(e) => {
                        if (typeof window !== 'undefined' && window.__YOGATIK_DESKTOP__?.openExternal) {
                          e.preventDefault()
                          window.__YOGATIK_DESKTOP__.openExternal(jobUrl)
                        }
                      }}
                    >
                      <strong>{safe(job.title)}</strong>
                    </a>
                    <div className="job-company-loc">
                      <span className="job-company">{safe(job.company)}</span> · <span className="job-location">{safe(job.location)}</span>
                      {safe(job.experience) && <span className="job-exp"> · {safe(job.experience)}</span>}
                    </div>
                  </div>
                  <span className={`portal-badge portal-${safe(job.portal)}`}>{safe(job.portalName)}</span>
                </div>
                {safe(job.snippet) && <p className="job-snippet">{safe(job.snippet)}</p>}
                <div className="job-action-row">
                  <a
                    href={jobUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="job-apply-btn"
                    onClick={(e) => {
                      if (typeof window !== 'undefined' && window.__YOGATIK_DESKTOP__?.openExternal) {
                        e.preventDefault()
                        window.__YOGATIK_DESKTOP__.openExternal(jobUrl)
                      }
                    }}
                  >
                    View & Apply on {safe(job.portalName)} <ExternalLink size={12} />
                  </a>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  if (tool === 'social_post_generator') {
    const safe = (v) => (v == null ? '' : String(v))
    return (
      <div className="tool-result-card social-post-card">
        <div className="tool-result-header">
          <MessageSquare size={14} /> Social Content Blueprint: {safe(result?.platformName)}
          <span className="tool-result-meta">{safe(result?.contentType).replace('_', ' ')} · {safe(result?.characterLimit)} chars max</span>
        </div>
        <div className="social-post-info">
          <div><strong>Topic:</strong> {safe(result?.topic)}</div>
          <div><strong>Tone:</strong> {safe(result?.tone)} · <strong>Audience:</strong> {safe(result?.audience)}</div>
          {result?.guidelines && <div className="social-post-guideline">{safe(result.guidelines)}</div>}
        </div>
      </div>
    )
  }

  if (tool === 'spawn_agents' || (tool === 'crew_orchestrator' && Array.isArray(result?.results))) {
    const items = result?.results || []
    const safe = (v) => (v == null ? '' : String(v))
    return (
      <div className="tool-result-card multi-agent-card">
        <div className="tool-result-header">
          <Users size={14} /> Multi-Agent Execution Graph
          <span className="tool-result-meta">
            {items.length} specialist{items.length !== 1 ? 's' : ''} {safe(result?.wavesCount) ? `· ${safe(result.wavesCount)} wave${Number(result.wavesCount) > 1 ? 's' : ''}` : ''}
          </span>
        </div>
        <div className="multi-agent-list" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          {items.map((ag, i) => {
            const isErr = ag.error || safe(ag.result).startsWith('(failed')
            return (
              <details key={i} style={{ border: '1px solid var(--border, rgba(255,255,255,0.1))', borderRadius: 8, padding: '8px 10px', background: 'var(--card-bg, rgba(255,255,255,0.03))' }}>
                <summary style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', userSelect: 'none', listStyle: 'none' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontWeight: 600, fontSize: '0.85rem' }}>{safe(ag.agent) || safe(ag.role) || `Agent ${i + 1}`}</span>
                    <span style={{ fontSize: '0.7rem', padding: '1px 6px', borderRadius: 4, background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>{safe(ag.role) || 'specialist'}</span>
                    {safe(ag.durationMs) ? <span style={{ fontSize: '0.7rem', color: 'var(--text-muted, #888)' }}>⏱️ {safe(ag.durationMs)}ms</span> : null}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {isErr ? <span style={{ fontSize: '0.75rem', color: '#ef4444' }}>⚠️ Failed</span> : <span style={{ fontSize: '0.75rem', color: '#10b981' }}>✅ Done</span>}
                    <ChevronDown size={14} />
                  </div>
                </summary>
                <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--border, rgba(255,255,255,0.08))', fontSize: '0.8rem', whiteSpace: 'pre-wrap', maxHeight: 240, overflowY: 'auto' }}>
                  {safe(ag.result)}
                  <div style={{ marginTop: 6, display: 'flex', justifyContent: 'flex-end' }}>
                    <CopyButton text={safe(ag.result)} label="Copy Output" />
                  </div>
                </div>
              </details>
            )
          })}
        </div>
      </div>
    )
  }

  const researchItems = Array.isArray(result?.pages) ? result.pages
    : (Array.isArray(result?.results) ? result.results : null)
  if ((tool === 'deep_research' || tool === 'web_search') && researchItems) {
    const items = researchItems.length ? researchItems : (Array.isArray(result.sources) ? result.sources : [])
    return (
      <div className="tool-result-card">
        <div className="tool-result-header">
          {tool === 'deep_research' ? <Telescope size={14} /> : <Search size={14} />}
          {tool === 'deep_research' ? 'Researched' : 'Searched'} "{result.query}"
          <span className="tool-result-meta">
            {researchItems.length} {tool === 'deep_research' ? 'pages read' : 'results'}
            {result.engine ? ` · ${result.engine}` : ''}
          </span>
        </div>
        {result.note && <p className="tool-detail">{safe(result.note)}</p>}
        <ol className="source-list">
          {items.map((item, i) => {
            let host = ''
            try { host = new URL(item.url).hostname.replace(/^www\./, '') } catch { host = '' }
            return (
              <li key={i} className="source-row">
                <img className="source-favicon" alt="" aria-hidden="true" loading="lazy"
                  src={`https://www.google.com/s2/favicons?sz=32&domain=${host}`}
                  onError={e => { e.currentTarget.style.visibility = 'hidden' }} />
                <a href={item.url} target="_blank" rel="noopener noreferrer" className="source-link">
                  <span className="source-name">{item.title || host}</span>
                  <span className="source-host">{host} <ExternalLink size={10} /></span>
                </a>
              </li>
            )
          })}
        </ol>
      </div>
    )
  }

  if (tool === 'doc_search' && result.passages) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header">
          <FileSearch size={14} /> Searched documents
          <span className="tool-result-meta">{result.passages.length} passages</span>
        </div>
        {result.passages.map((p, i) => (
          <div key={i} className="passage">
            <div className="passage-src">
              {/* [citations] show the same bracketed number the model cites by (n set by doc_search; older results fall back to position) */}
              {p.n != null ? `[${p.n}] ` : ''}{p.document} · chunk {p.chunk}/{p.of}
            </div>
            <p className="passage-text">{p.passage.slice(0, 260)}{p.passage.length > 260 ? '…' : ''}</p>
          </div>
        ))}
      </div>
    )
  }

  if (tool === 'doc_list' && result.documents) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Files size={14} /> Documents ({result.count})</div>
        {result.documents.map((d, i) => (
          <div key={i} className="tool-detail">{d.name} — {d.chars?.toLocaleString()} chars, {d.chunks} passages</div>
        ))}
      </div>
    )
  }

  // ── MCP tool result ──────────────────────────────────────────────────────────
  // Detected by the _mcpResult flag set in callMcpTool(); renders content parts
  // (text, image, resource) in a rich card instead of raw JSON.
  if (result?._mcpResult) {
    const serverId = tool.split('__')[1] || ''
    const toolName = tool.split('__')[2] || tool
    const contentParts = result.content || []
    const hasText = contentParts.some(c => c.type === 'text')
    const hasImage = contentParts.some(c => c.type === 'image')
    const hasResource = contentParts.some(c => c.type === 'resource')
    const textContent = contentParts.filter(c => c.type === 'text').map(c => c.text).join('\n')
    return (
      <div className="tool-result-card">
        <div className="tool-result-header">
          <Plug size={14} />
          <span>{serverId} / {toolName}</span>
          <span className="tool-result-meta" style={{ fontSize: 10, color: '#38bdf8' }}>MCP</span>
          {textContent && <CopyButton text={textContent} />}
        </div>
        {contentParts.map((part, i) => {
          if (part.type === 'text') {
            return (
              <pre key={i} className="code-output" style={{ maxHeight: 320, overflowY: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {part.text}
              </pre>
            )
          }
          if (part.type === 'image' && part.data) {
            const mimeType = part.mimeType || 'image/png'
            return (
              <img key={i} src={`data:${mimeType};base64,${part.data}`}
                alt="MCP image result" style={{ maxWidth: '100%', borderRadius: 6, marginTop: 6 }} />
            )
          }
          if (part.type === 'resource' && part.resource) {
            const res = part.resource
            return (
              <div key={i} className="tool-detail" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <FileText size={12} />
                {res.uri ? (
                  <a href={res.uri} target="_blank" rel="noopener noreferrer" className="source-link">{res.name || res.uri}</a>
                ) : (
                  <span>{res.name || 'Resource'}</span>
                )}
                {res.mimeType && <span style={{ fontSize: 10, color: '#94a3b8' }}>{res.mimeType}</span>}
              </div>
            )
          }
          return null
        })}
        {result.structured && (
          <pre className="code-output" style={{ maxHeight: 240, overflowY: 'auto', fontSize: 11 }}>
            {JSON.stringify(result.structured, null, 2)}
          </pre>
        )}
        {!hasText && !hasImage && !hasResource && result.text && (
          <pre className="code-output" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{result.text}</pre>
        )}
      </div>
    )
  }

  // ── Screen Inspect result ──────────────────────────────────────────────────
  if (tool === 'screen_inspect' && result) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header">
          <Monitor size={14} /> Screen Inspected
          <span className="tool-result-meta" style={{ fontSize: 10, color: '#38bdf8' }}>
            {result.activeApp || 'Desktop'} · {result.screenWidth ? `${result.screenWidth}x${result.screenHeight}` : 'OS Window'}
          </span>
        </div>
        {result.activeTitle && (
          <div className="tool-detail" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            🪟 {result.activeTitle}
          </div>
        )}
        {result.dataUrl && (
          <div style={{ marginTop: 6, marginBottom: 6 }}>
            <img src={result.dataUrl} alt="Screen frame" style={{ maxWidth: '100%', maxHeight: 220, borderRadius: 6, border: '1px solid rgba(255,255,255,0.1)' }} />
          </div>
        )}
        {result.ocrPreview && (
          <pre className="code-output" style={{ maxHeight: 160, overflowY: 'auto', fontSize: 11 }}>
            {result.ocrPreview}
          </pre>
        )}
        {result.message && <div className="tool-detail" style={{ color: 'var(--text-secondary)' }}>{result.message}</div>}
      </div>
    )
  }

  // ── Desktop Action result ──────────────────────────────────────────────────
  if (tool === 'desktop_action' && result) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header">
          <MousePointer size={14} /> Desktop Action: {result.action || 'dispatched'}
          <span className="tool-result-meta" style={{ fontSize: 10, color: result.success ? '#10b981' : '#f87171' }}>
            {result.success ? '✓ Executed' : '✕ Failed'}
          </span>
        </div>
        {result.text && <div className="tool-detail">Typed / Pasted: <code>{result.text}</code></div>}
        {result.keys && <div className="tool-detail">Sent Hotkey: <code>{result.keys}</code></div>}
        {result.target && <div className="tool-detail">Target: {result.target}</div>}
        {result.note && <div className="tool-detail" style={{ color: '#94a3b8' }}>{result.note}</div>}
      </div>
    )
  }

  // ── Browser Autopilot result ───────────────────────────────────────────────
  if (tool === 'browser_autopilot' && result) {
    return (
      <div className="tool-result-card">
        <div className="tool-result-header">
          <Compass size={14} /> Browser Autopilot
          <span className="tool-result-meta" style={{ fontSize: 10, color: '#38bdf8' }}>
            {result.contentLength ? `${result.contentLength.toLocaleString()} chars` : 'Navigated'}
          </span>
        </div>
        {result.title && (
          <div className="tool-detail" style={{ fontWeight: 600 }}>
            🌐 <a href={result.url} target="_blank" rel="noopener noreferrer" className="source-link">{result.title}</a>
          </div>
        )}
        {result.excerpt && (
          <pre className="code-output" style={{ maxHeight: 200, overflowY: 'auto', fontSize: 11, whiteSpace: 'pre-wrap' }}>
            {result.excerpt}
          </pre>
        )}
        {result.message && <div className="tool-detail" style={{ color: 'var(--text-secondary)' }}>{result.message}</div>}
      </div>
    )
  }

  // ── Background Task / Autonomous Worker result ─────────────────────────────
  if ((tool === 'background_task' || tool === 'background_task_spawn') && result) {
    return (
      <div className="tool-result-card" style={{ borderLeft: '3px solid #38bdf8' }}>
        <div className="tool-result-header">
          <Sparkles size={14} style={{ color: '#38bdf8' }} />
          <span>{result.title || 'Autonomous Background Task'}</span>
          <span className="tool-result-meta" style={{
            fontSize: 10,
            color: result.status === 'completed' ? '#10b981' : '#38bdf8',
            fontWeight: 600,
            textTransform: 'uppercase',
          }}>
            {result.status || 'Active'}
          </span>
        </div>
        {result.persona && (
          <div className="tool-detail" style={{ fontSize: 11, color: '#94a3b8' }}>
            Assigned to: <strong style={{ color: '#cbd5e1' }}>{result.persona}</strong>
          </div>
        )}
        {result.summary && (
          <div className="tool-detail" style={{ fontWeight: 500, color: 'var(--text-primary)', marginTop: 4 }}>
            {result.summary}
          </div>
        )}
        {result.message && !result.summary && (
          <div className="tool-detail" style={{ color: 'var(--text-secondary)' }}>
            {result.message}
          </div>
        )}
        {Array.isArray(result.logs) && result.logs.length > 0 && (
          <div style={{ marginTop: 6 }}>
            <div style={{ fontSize: 10, fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Execution Logs</div>
            <pre className="code-output" style={{ maxHeight: 120, overflowY: 'auto', fontSize: 10, marginTop: 3 }}>
              {result.logs.slice(-5).join('\n')}
            </pre>
          </div>
        )}
      </div>
    )
  }

  // ── Zerodha / Indian Stock Trade Confirmation & Execution ───────────────────
  if ((tool === 'zerodha_trade' || tool === 'kite_trade' || tool === 'paper_trade' || tool === 'trade_indian_stock') && result) {
    if (result.setupScore !== undefined) {
      const isBull = result.setupScore >= 60
      const isBear = result.setupScore <= 40
      const scoreColor = isBull ? '#10b981' : isBear ? '#ef4444' : '#f59e0b'
      return (
        <div className="tool-result-card" style={{ borderLeft: `3px solid ${scoreColor}` }}>
          <div className="tool-result-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <TrendingUp size={15} style={{ color: scoreColor }} />
              <strong style={{ fontSize: '13.5px' }}>{result.symbol} — Algorithmic Setup</strong>
            </div>
            <span style={{
              background: `${scoreColor}20`,
              color: scoreColor,
              fontWeight: 700,
              fontSize: '11px',
              padding: '2px 8px',
              borderRadius: '6px',
            }}>
              {result.recommendation}
            </span>
          </div>

          <div style={{ display: 'flex', gap: '12px', alignItems: 'center', margin: '10px 0', padding: '8px 10px', background: 'var(--bg-input)', borderRadius: '8px', border: '1px solid var(--border)' }}>
            <div>
              <div style={{ fontSize: '10px', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 600 }}>Setup Score</div>
              <div style={{ fontSize: '20px', fontWeight: 800, color: scoreColor }}>{result.setupScore}<span style={{ fontSize: '12px', fontWeight: 500, color: 'var(--text-secondary)' }}>/100</span></div>
            </div>
            <div style={{ borderLeft: '1px solid var(--border)', paddingLeft: '12px' }}>
              <div style={{ fontSize: '10px', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 600 }}>Current Price</div>
              <div style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>₹{result.currentPrice?.toLocaleString('en-IN')}</div>
            </div>
            {result.keyLevels?.riskRewardRatio && (
              <div style={{ borderLeft: '1px solid var(--border)', paddingLeft: '12px' }}>
                <div style={{ fontSize: '10px', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 600 }}>Risk/Reward</div>
                <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--accent)' }}>{result.keyLevels.riskRewardRatio}</div>
              </div>
            )}
          </div>

          {result.keyLevels && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', fontSize: '11.5px', marginBottom: '10px' }}>
              <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
                <div style={{ color: '#ef4444', fontWeight: 600, fontSize: '10px' }}>STOP LOSS</div>
                <div style={{ fontWeight: 700 }}>₹{result.keyLevels.stopLoss}</div>
              </div>
              <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.2)' }}>
                <div style={{ color: '#10b981', fontWeight: 600, fontSize: '10px' }}>TARGET 1</div>
                <div style={{ fontWeight: 700 }}>₹{result.keyLevels.target1}</div>
              </div>
              <div style={{ padding: '6px 8px', borderRadius: '6px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.2)' }}>
                <div style={{ color: '#10b981', fontWeight: 600, fontSize: '10px' }}>TARGET 2</div>
                <div style={{ fontWeight: 700 }}>₹{result.keyLevels.target2}</div>
              </div>
            </div>
          )}

          {Array.isArray(result.reasons) && result.reasons.length > 0 && (
            <div style={{ fontSize: '11.5px', color: 'var(--text-secondary, #94a3b8)', marginTop: '6px' }}>
              {result.reasons.map((r, idx) => (
                <div key={idx} style={{ display: 'flex', gap: '6px', marginBottom: '3px' }}>
                  <span>•</span>
                  <span>{r}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )
    }

    const ticket = result.ticket || result.orderTicket
    if (result.status === 'PENDING_CONFIRMATION' && ticket) {
      return (
        <div className="tool-result-card" style={{ borderLeft: '3px solid #f97316' }}>
          <TradeConfirmationCard ticket={ticket} mode={result.mode || 'paper'} />
        </div>
      )
    }
  }

  // Visualization tool results — charts, diagrams, data tables, math
  if (tool === 'chart' || tool === 'generate_chart' || tool === 'create_chart') {
    const data = result?.data ?? result?.rows ?? result?.dataset
    const chartType = result?.chart_type ?? result?.type ?? 'line'
    const xField = result?.x_field ?? result?.xField
    const yField = result?.y_field ?? result?.yField
    const seriesField = result?.series_field ?? result?.seriesField
    const title = result?.title ?? result?.name ?? 'Chart'
    if (Array.isArray(data) && data.length > 0) {
      return (
        <div className="tool-result-card">
          <div className="tool-result-header"><Activity size={14} /> Chart: {title}</div>
          <ChartRenderer data={data} chartType={chartType} xField={xField} yField={yField} seriesField={seriesField} title={title} />
        </div>
      )
    }
    return <div className="tool-result-card"><div className="tool-result-header"><AlertTriangle size={14} /> Chart: {title}</div><div className="code-output">No chart data available</div></div>
  }

  if (tool === 'diagram' || tool === 'mermaid' || tool === 'generate_diagram' || tool === 'render_diagram') {
    const code = result?.code ?? result?.mermaid ?? result?.diagram ?? result?.svg ?? ''
    const theme = result?.theme ?? 'default'
    if (code) {
      return (
        <div className="tool-result-card">
          <div className="tool-result-header"><GitCompare size={14} /> Diagram</div>
          <DiagramRenderer code={code} theme={theme} />
        </div>
      )
    }
    return <div className="tool-result-card"><div className="tool-result-header"><AlertTriangle size={14} /> Diagram</div><div className="code-output">No diagram code available</div></div>
  }

  if (tool === 'csv' || tool === 'data_table' || tool === 'render_table' || tool === 'table') {
    const data = result?.data ?? result?.rows ?? result?.dataset ?? result?.records
    const title = result?.title ?? result?.name ?? 'Data Table'
    if (Array.isArray(data) && data.length > 0) {
      return (
        <div className="tool-result-card">
          <div className="tool-result-header"><FileText size={14} /> Data Table: {title}</div>
          <DataTableRenderer data={data} title={title} />
        </div>
      )
    }
    return <div className="tool-result-card"><div className="tool-result-header"><AlertTriangle size={14} /> Data Table: {title}</div><div className="code-output">No table data available</div></div>
  }

  if (tool === 'math' || tool === 'latex' || tool === 'katex' || tool === 'render_math') {
    const expression = result?.expression ?? result?.latex ?? result?.math ?? result?.formula ?? ''
    const inline = result?.inline ?? false
    if (expression) {
      return (
        <div className="tool-result-card">
          <div className="tool-result-header"><Calculator size={14} /> Math Expression</div>
          <div style={{ padding: '12px' }}><MathRenderer expression={expression} inline={inline} /></div>
        </div>
      )
    }
    return <div className="tool-result-card"><div className="tool-result-header"><AlertTriangle size={14} /> Math Expression</div><div className="code-output">No math expression available</div></div>
  }

  // Generic fallback for other tools
  if (result && result.success !== false) {
    const Icon = TOOL_ICONS[tool] || (tool.startsWith('mcp__') ? Plug : Wrench)
    return (
      <div className="tool-result-card">
        <div className="tool-result-header"><Icon size={14} /> {tool.replace(/_/g, ' ')}</div>
        <pre className="code-output">{JSON.stringify(result, null, 2)}</pre>
      </div>
    )
  }

  } catch (err) {
    logError('crash', `ToolResultCardInner(${tool}): ${err?.message || 'render failed'}`, err?.stack, { tool })
    return (
      <div className="tool-result-card error">
        <div className="tool-result-header"><AlertTriangle size={14} /> {String(tool || 'tool').replace(/_/g, ' ')} — result could not be displayed</div>
        <p className="tool-detail">The tool ran; this card could not render its output.</p>
      </div>
    )
  }
})

/**
 * A card renders a tool result whose shape we do not fully control: 178 tools,
 * MCP servers, and whatever a model talked one of them into returning. Every
 * branch reads fields positionally, so one wrong type — an array where a string
 * belongs — throws during render.
 *
 * Without a boundary here that throw unmounts the WHOLE app: React tears down to
 * the nearest boundary, and the only one was at the root in main.jsx. That is
 * exactly how a diff result took down a running chat. Containing it per card
 * costs one wrapper and turns a total loss into one unreadable card among many.
 */
class CardBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error) {
    // Still report it — a silent fallback would hide a real contract break.
    logError('crash', `ToolResultCard(${this.props.tool}): ${error?.message || 'render failed'}`, error?.stack, { tool: this.props.tool })
  }
  render() {
    if (!this.state.failed) return this.props.children
    const { tool, result } = this.props
    let raw = ''
    try { raw = JSON.stringify(result, null, 2) } catch { raw = String(result) }
    return (
      <div className="tool-result-card">
        <div className="tool-result-header">
          <AlertTriangle size={14} /> {String(tool || 'tool').replace(/_/g, ' ')} — result could not be displayed
        </div>
        <p className="tool-detail">The tool ran; this card could not render its output. The raw result is below.</p>
        <pre className="code-output" style={{ maxHeight: 220, overflow: 'auto' }}>{raw}</pre>
      </div>
    )
  }
}

function ToolResultCard({ tool, result, ...rest }) {
  return (
    <CardBoundary tool={tool} result={result}>
      <ToolResultCardInner tool={tool} result={result} {...rest} />
    </CardBoundary>
  )
}

// ─── Message ───

export { ToolResultCard }


