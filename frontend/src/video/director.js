const angle = /\b(camera|lens|\d+\s*mm|wide shot|aerial|drone|close[ -]?up|tracking|dolly|pan|zoom|static|locked[ -]?off|low angle|high angle|POV|handheld|overhead|medium shot)\b/i

function cameraFor(scene, index, count) {
  if (scene.camera || scene.motion_clip_url || scene.motion_clip_media_id || angle.test(scene.motion_prompt)) return scene.camera
  if (scene.dialogue?.length) return 'Eye-level 65mm medium close-up, steady eyeline, hold for the reaction'
  if (count === 1) return '35mm medium wide, slow push toward the action, settle before the cut'
  if (!index) return '24mm elevated establishing wide, slow descending glide, layered depth'
  if (index === count - 1) return '35mm wide reveal, slow pullback to a settled final composition'
  return [
    '50mm low tracking shot, follow the action parallel to its path',
    '85mm detail close-up, steady frame, selective focus on the key action',
    '35mm eye-level medium shot, gentle lateral move with foreground parallax',
  ][(index - 1) % 3]
}

export function directFilm(input) {
  if (!input.director_mode) return input
  const count = input.scenes.filter(s => s.type === 'animation').length
  if (!count) return input
  let index = 0
  return {
    fps: 24, quality: 'high', progress: false, transition: 'cut',
    soundtrack: input.audio_tracks?.length ? 'none' : 'cinematic',
    grade: { rCurve: '0/2 64/60 192/199 255/255', gCurve: '0/4 64/64 192/195 255/253', bCurve: '0/9 64/69 192/189 255/246' },
    ...input,
    scenes: input.scenes.map(scene => scene.type === 'animation'
      ? { ...scene, camera: cameraFor(scene, index++, count) }
      : scene),
  }
}
