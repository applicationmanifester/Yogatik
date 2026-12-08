import React from 'react'
import { NodeWorkflowStudio } from './NodeWorkflowStudio'

export default function NodeWorkflowStudioStandaloneView() {
  const close = () => {
    const desktop = window.__YOGATIK_DESKTOP__
    if (desktop?.closeToolWindow) desktop.closeToolWindow('node_workflow_studio')
    else window.close()
  }
  return <NodeWorkflowStudio isOpen onClose={close} />
}
