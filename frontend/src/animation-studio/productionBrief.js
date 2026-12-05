/** Convert approved Animation Studio shots into Yogatik's production renderer contract. */
export function buildProductionRenderArgs(project, { motionProvider = 'comfy' } = {}) {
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
    reference_image_url: character.referenceImageUrl || undefined,
    shape: 'character',
  }))
  const scenes = [...approved]
    .sort((a, b) => Number(a.startTime || 0) - Number(b.startTime || 0))
    .map((shot, index) => {
      const cast = (shot.characterIds || []).filter(id => characterIds.has(id))
      const direction = [shot.description, shot.action && `Action: ${shot.action}`, shot.camera && `Camera: ${shot.camera}`]
        .filter(Boolean).map(value => String(value).trim().replace(/[.\s]+$/, '')).filter(Boolean).join('. ')
      if (!direction.trim()) throw new Error(`${shot.title || `Shot ${index + 1}`} needs a story/action or camera description before rendering.`)
      return {
        type: 'animation',
        duration: Math.max(0.5, Math.min(30, Number(shot.duration) || 4)),
        visual_prompt: direction,
        motion_prompt: direction,
        narration: String(shot.narration || '').slice(0, 4000),
        dialogue: (shot.dialogue || []).filter(line => characterIds.has(line.characterId) && String(line.text || '').trim()).map(line => ({
          character_id: line.characterId,
          text: String(line.text).slice(0, 2000),
        })),
        camera: shot.camera || undefined,
        image_url: shot.referenceImage || undefined,
        story_beat: shot.description || undefined,
        continuity_notes: shot.continuityNotes || undefined,
        transition: index === 0 ? 'cut' : 'crossfade',
        actors: cast.map(character_id => ({ character_id, shape: 'character', action: shot.action || shot.description || 'performs the shot beat' })),
      }
    })
  return {
    story_bible: { premise: String(story.logline || project.name || '').slice(0, 2000), tone: String(story.styleGuide || '').slice(0, 4000) },
    characters,
    scenes,
    motion_provider: motionProvider,
    width: project.width,
    height: project.height,
    fps: project.fps,
    style: 'anime',
    audio_tracks: (project.audioTracks || []).filter(track => typeof track.src === 'string' && track.src.startsWith('data:audio/')).map(track => ({
      data_url: track.src,
      name: track.name,
      role: ['music', 'dialogue', 'effects', 'ambience'].includes(track.role) ? track.role : 'music',
      gain: Math.max(0, Math.min(2, Number(track.volume) || 0)),
      start_seconds: Math.max(0, Number(track.startTime) || 0),
    })),
  }
}
