/**
 * Yogatik — Centralized Zustand Store Index
 * Exports all feature-domain stores for use across the frontend.
 */

export { useVoiceStore } from './useVoiceStore';
export { useRAGStore } from './useRAGStore';
export { useWorkflowStore } from './useWorkflowStore';
export { useAutomationStore } from './useAutomationStore';
export { useCollabStore } from './useCollabStore';
export { usePluginStore } from './usePluginStore';
export { useModelStore } from './useModelStore';
export { useCodeStore } from './useCodeStore';
export { useAgenticCodeStore } from './useAgenticCodeStore';
export { useLipsyncStore } from './useLipsyncStore';
export { useAudioStudioStore } from './useAudioStudioStore';
export { useKeyframeStore } from './useKeyframeStore';
export { useSyncStore } from './useSyncStore';
export { useEnterpriseStore } from './useEnterpriseStore';
export { useTemplateStore } from './useTemplateStore';
export { useCronStore } from './useCronStore';
export { useBrowserAgentStore } from './useBrowserAgentStore';
export { useAgentTemplateStore } from './useAgentTemplateStore';

export const allStores = {
  voice: useVoiceStore,
  rag: useRAGStore,
  workflow: useWorkflowStore,
  automation: useAutomationStore,
  collab: useCollabStore,
  plugin: usePluginStore,
  model: useModelStore,
  code: useCodeStore,
  agenticCode: useAgenticCodeStore,
  lipsync: useLipsyncStore,
  audioStudio: useAudioStudioStore,
  keyframe: useKeyframeStore,
  sync: useSyncStore,
  enterprise: useEnterpriseStore,
  template: useTemplateStore,
  cron: useCronStore,
  browserAgent: useBrowserAgentStore,
  agentTemplate: useAgentTemplateStore,
};