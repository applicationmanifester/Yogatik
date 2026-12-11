/**
 * Yogatik — Model Marketplace / One-Click Install (P1-6)
 * Catalog of local LLMs (GGUF), built-in diffusion models, and TTS voices.
 * Users can browse and trigger downloads/installation via the desktop app.
 */

import express from 'express';
import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const MODELS_CATALOG = [
  { id: 'llama-3.1-8b', name: 'Llama 3.1 8B', type: 'llm', format: 'gguf', sizeGB: 4.7, provider: 'ollama', tags: ['chat', 'coding'], description: 'General purpose chat and coding model' },
  { id: 'llama-3.1-70b', name: 'Llama 3.1 70B', type: 'llm', format: 'gguf', sizeGB: 40.0, provider: 'ollama', tags: ['chat', 'reasoning'], description: 'Large reasoning model for complex tasks' },
  { id: 'codellama-7b', name: 'CodeLlama 7B', type: 'llm', format: 'gguf', sizeGB: 3.8, provider: 'ollama', tags: ['coding'], description: 'Specialized code generation model' },
  { id: 'stable-diffusion-xl', name: 'Stable Diffusion XL', type: 'diffusion', format: 'safetensors', sizeGB: 6.7, provider: 'local_diffusion', tags: ['image'], description: 'Text-to-image model for Yogatik Local Diffusion' },
  { id: 'animatediff-motion-adapter-v1-5-3', name: 'AnimateDiff v1.5 Motion Adapter', type: 'video', format: 'safetensors', sizeGB: 1.7, provider: 'local_diffusion', tags: ['video'], description: 'Local AnimateDiff motion adapter for Yogatik Local Diffusion' },
  { id: 'piper-en_US-lessac', name: 'Piper TTS (US English)', type: 'tts', format: 'onnx', sizeGB: 0.1, provider: 'local', tags: ['voice'], description: 'High-quality local text-to-speech' },
];

const installedModels = new Map(); // userId -> Set<modelId>

/**
 * GET /v1/models — Browse available models
 */
router.get('/', authenticateToken, (_req, res) => {
  const installed = installedModels.get(_req.user.userId) || new Set();
  const catalog = MODELS_CATALOG.map(m => ({ ...m, installed: installed.has(m.id) }));
  res.json({ models: catalog });
});

/**
 * POST /v1/models/:id/install — Mark a model as installed (trigger download in desktop agent)
 */
router.post('/models/:id/install', authenticateToken, (_req, res) => {
  const model = MODELS_CATALOG.find(m => m.id === _req.params.id);
  if (!model) return res.status(404).json({ error: 'Model not found in catalog' });

  if (!installedModels.has(_req.user.userId)) installedModels.set(_req.user.userId, new Set());
  installedModels.get(_req.user.userId).add(model.id);

  // Desktop agent should poll this endpoint or receive IPC to download the model file
  res.json({ modelId: model.id, status: 'queued_for_download', downloadUrl: `https://huggingface.co/models/${model.id}` });
});

/**
 * GET /v1/models/installed — List installed models for user
 */
router.get('/models/installed', authenticateToken, (_req, res) => {
  const installed = installedModels.get(_req.user.userId) || new Set();
  const catalog = MODELS_CATALOG.filter(m => installed.has(m.id));
  res.json({ installedModels: catalog });
});

export default router;
