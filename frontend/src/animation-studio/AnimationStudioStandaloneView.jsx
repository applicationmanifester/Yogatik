import AnimationStudio from './AnimationStudio'

export default function AnimationStudioStandaloneView() {
  const openVideoStudio = async (url, filePath, videoName) => {
    const desktop = window.__YOGATIK_DESKTOP__
    if (!desktop?.openVideoStudio) throw new Error('Open the Video Studio from Yogatik desktop to edit rendered clips.')
    const result = await desktop.openVideoStudio({
      videoUrl: filePath ? '' : (url || ''),
      filePath: filePath || '',
      videoName: videoName || '',
    })
    if (result?.success === false || result?.isOpened === false) throw new Error(result.error || 'Could not open Video Studio.')
  }

  const close = () => {
    const desktop = window.__YOGATIK_DESKTOP__
    if (desktop?.closeToolWindow) desktop.closeToolWindow('animation_studio')
    else window.close()
  }

  return <AnimationStudio onClose={close} onOpenVideoStudio={openVideoStudio} />
}
