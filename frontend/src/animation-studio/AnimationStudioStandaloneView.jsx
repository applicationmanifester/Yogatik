import AnimationStudio from './AnimationStudio'

export default function AnimationStudioStandaloneView() {
  const close = () => {
    const desktop = window.__YOGATIK_DESKTOP__
    if (desktop?.closeToolWindow) desktop.closeToolWindow('animation_studio')
    else window.close()
  }

  return <AnimationStudio onClose={close} />
}
