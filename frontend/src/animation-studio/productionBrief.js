/** Convert approved Animation Studio shots into Yogatik's production renderer contract. */
export function buildProductionRenderArgs(project, { motionProvider = '', cloudMotionModel, nvidiaVideoModel } = {}) {
  const story = project?.story || {}
  const approved = (story.shots || []).filter(shot => shot.status === 'approved')
  if (!approved.length) throw new Error('Approve at least one shot before rendering the production plan.')
  const characterIds = new Set((story.characters || []).map(character => character.id))
  const characters = (story.characters || []).map(character => ({
    id: character.id,
    name: character.name,
    visual_description: [character.designLock, character.palette && `Palette: ${character.palette}`, character.costume && `Costume: ${character.costume}`].filter(Boolean).join('. '),
    design_lock: character.designLock,
    palette: character.palette,
    costume: character.costume,
    voice: character.voiceId || undefined,
    voice_speed: Number(character.voiceSpeed) || undefined,
    reference_image_url: character.referenceImageUrl || undefined,
  }))
  const productionStarts = new Map()
  let productionCursor = 0
  const orderedApproved = [...approved].sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0))
  const scenes = orderedApproved.map((shot, index) => {
      const cast = (shot.characterIds || []).filter(id => characterIds.has(id))
      const selectedTake = (shot.takes || []).find(take => take.id === shot.selectedTakeId && Number(take.mediaId))
      const suppliedMediaId = selectedTake?.mediaId || shot.motionClipMediaId || shot.motion_clip_media_id
      const sceneStart = productionCursor
      const duration = Math.max(0.5, Math.min(30, Number(shot.duration) || 4))
      productionStarts.set(shot.id, sceneStart)
      productionCursor += duration
      const direction = shot.motionPrompt
        ? String(shot.motionPrompt).trim()
        : [shot.description, shot.action && `Action: ${shot.action}`, shot.camera && `Camera: ${shot.camera}`]
          .filter(Boolean).map(value => String(value).trim().replace(/[.\s]+$/, '')).filter(Boolean).join('. ')
      if (!direction.trim()) throw new Error(`${shot.title || `Shot ${index + 1}`} needs a story/action or camera description before rendering.`)
      return {
        type: 'animation',
        shot_id: shot.id,
        shot_title: shot.title || `Shot ${index + 1}`,
        duration,
        visual_prompt: direction,
        motion_prompt: direction,
        narration: String(shot.narration || '').slice(0, 4000),
        dialogue: (shot.dialogue || []).filter((line, lineIndex) => characterIds.has(line.characterId) && String(line.text || '').trim() && !project.audioTracks?.some(track => track.id === line.audioTrackId || track.dialogueLineId === `${shot.id}:${lineIndex}`)).map(line => ({
          character_id: line.characterId,
          text: String(line.text).slice(0, 2000),
        })),
        camera: shot.camera || undefined,
        image_url: shot.referenceImage || undefined,
        ...(suppliedMediaId ? { motion_clip_media_id: Number(suppliedMediaId) } : {}),
        ...(shot.motionClipUrl ? { motion_clip_url: shot.motionClipUrl } : {}),
        motion_clip_loop: !!shot.motionClipLoop,
        story_beat: shot.description || undefined,
        continuity_notes: shot.continuityNotes || undefined,
        transition: index === 0 ? 'cut' : 'crossfade',
        actors: cast.map(character_id => ({ character_id, action: shot.action || shot.description || 'performs the shot beat' })),
      }
    })
  return {
    project_id: project.id,
    story_bible: { premise: String(story.logline || project.name || '').slice(0, 2000), tone: String(story.styleGuide || '').slice(0, 4000) },
    characters,
    scenes,
    motion_provider: motionProvider,
    motion_model: motionProvider === 'fal'
      ? cloudMotionModel || 'kling-3-pro'
      : motionProvider === 'nvidia' ? nvidiaVideoModel || 'nvidia/cosmos3-nano' : undefined,
    width: project.width,
    height: project.height,
    fps: project.fps,
    style: 'anime',
    audio_tracks: (project.audioTracks || []).filter(track => typeof track.src === 'string' && track.src.startsWith('data:audio/')).map(track => {
      const dialogueMatch = String(track.dialogueLineId || '').match(/^(.*):(\d+)$/)
      const dialogueShotStart = dialogueMatch ? productionStarts.get(dialogueMatch[1]) : undefined
      const dialogueLine = dialogueShotStart != null && orderedApproved.find(shot => shot.id === dialogueMatch[1])?.dialogue?.[Number(dialogueMatch[2])]
      return {
      data_url: track.src,
      name: track.name,
      role: ['music', 'dialogue', 'effects', 'ambience'].includes(track.role) ? track.role : 'music',
      gain: Math.max(0, Math.min(2, Number(track.volume) || 0)),
      start_seconds: dialogueShotStart != null
        ? dialogueShotStart + Math.max(0, Number(dialogueLine?.startOffset) || 0)
        : Math.max(0, Number(track.startTime) || 0),
      loop: !!track.loop,
      fade_in: Math.max(0, Math.min(60, Number(track.fadeIn) || 0)),
      fade_out: Math.max(0, Math.min(60, Number(track.fadeOut) || 0)),
    }}).filter(track => !track.dialogueLineId || productionStarts.has(String(track.dialogueLineId).replace(/:\d+$/, ''))),
  }
}
