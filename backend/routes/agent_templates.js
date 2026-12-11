/**
 * Yogatik — Multi-Agent Swarm Templates (P2-5)
 * Pre-built crews that users can spawn with one click:
 *   - Movie Studio Crew (writer → storyboard → video → audio → editor)
 *   - Dev Crew (architect → coder → tester → reviewer)
 *   - Research Crew (planner → searcher → summarizer → editor)
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import { authenticateToken } from '../auth.js';

const router = express.Router();

const TEMPLATES = [
  {
    id: 'movie-studio',
    name: 'Movie Studio Crew',
    description: 'End-to-end animated film production crew',
    agents: [
      { role: 'scriptwriter', goal: 'Write a compelling script for a short animated film' },
      { role: 'storyboarder', goal: 'Create shot-by-shot storyboard descriptions' },
      { role: 'video-director', goal: 'Generate video clips for each shot' },
      { role: 'audio-engineer', goal: 'Add voice-over, SFX, and background music' },
      { role: 'editor', goal: 'Assemble final cut with transitions and export' },
    ],
  },
  {
    id: 'dev-crew',
    name: 'Dev Crew',
    description: 'Full-stack software development crew',
    agents: [
      { role: 'architect', goal: 'Design system architecture and tech stack' },
      { role: 'coder', goal: 'Implement features and write clean code' },
      { role: 'tester', goal: 'Write tests and verify functionality' },
      { role: 'reviewer', goal: 'Review code quality and suggest improvements' },
    ],
  },
  {
    id: 'research-crew',
    name: 'Research Crew',
    description: 'Autonomous research and report generation crew',
    agents: [
      { role: 'planner', goal: 'Plan research strategy and break down questions' },
      { role: 'searcher', goal: 'Search web and local knowledge base for answers' },
      { role: 'summarizer', goal: 'Synthesize findings into key insights' },
      { role: 'editor', goal: 'Write final report with citations' },
    ],
  },
];

/**
 * GET /v1/agent-templates — List available swarm templates
 */
router.get('/', authenticateToken, (_req, res) => {
  res.json({ templates: TEMPLATES });
});

/**
 * GET /v1/agent-templates/:id — Get a single template
 */
router.get('/:id', authenticateToken, (req, res) => {
  const t = TEMPLATES.find(t => t.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Template not found' });
  res.json(t);
});

/**
 * POST /v1/agent-templates/:id/spawn — Spawn a crew from a template
 * Body: { name?, objective? }
 */
router.post('/:id/spawn', authenticateToken, (req, res) => {
  const t = TEMPLATES.find(t => t.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Template not found' });

  const crewId = uuidv4();
  const crew = {
    id: crewId,
    userId: req.user.userId,
    templateId: t.id,
    name: req.body.name || t.name,
    objective: req.body.objective || '',
    agents: t.agents.map(a => ({ ...a, id: uuidv4(), status: 'idle' })),
    status: 'spawned',
    createdAt: new Date().toISOString(),
  };

  res.status(201).json({ crewId, crew });
});

export default router;
