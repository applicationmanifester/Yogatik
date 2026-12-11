/**
 * Yogatik — Project Templates (P4-2)
 * One-click scaffolding for Animation Movie, Coding Project,
 * Research Assistant, Automation Bot.
 */

import express from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import path from 'path';
import { authenticateToken } from '../auth.js';
import { resolveWorkspacePath } from '../workspacePaths.js';

const router = express.Router();

const TEMPLATES_DIR = path.resolve(process.env.TEMPLATES_DIR || path.join(process.cwd(), '.project_templates'));
fs.mkdirSync(TEMPLATES_DIR, { recursive: true });

const PROJECT_TEMPLATES = [
  {
    id: 'animation-movie',
    name: 'Animation Movie',
    description: 'Scaffold an animated film project with scenes, shots, and audio tracks',
    files: [
      { path: 'scenes/scene_01.md', contentTemplate: '# Scene {{sceneName}}\n\nDescription:\nDialogue:\nShots:\n' },
      { path: 'audio/tracks.json', contentTemplate: '[]\n' },
      { path: 'shots/shot_001.json', contentTemplate: '{ "prompt": "", "duration": 5 }\n' },
    ],
  },
  {
    id: 'coding-project',
    name: 'Coding Project',
    description: 'Scaffold a software project with README, src folder, and tests',
    files: [
      { path: 'README.md', contentTemplate: '# {{projectName}}\n\n{{description}}\n' },
      { path: 'src/index.js', contentTemplate: "console.log('Hello from {{projectName}}');\n" },
      { path: 'tests/index.test.js', contentTemplate: "test('placeholder', () => {});\n" },
    ],
  },
];

// Fixed typo below:
const FIXED_TEMPLATES = PROJECT_TEMPLATES.map(t => ({
  ...t,
  files: t.files.map(f => ({ ...f })),
}));

/**
 * GET /v1/templates — List project templates
 */
router.get('/', authenticateToken, (_req, res) => {
  res.json({ templates: FIXED_TEMPLATES.map(t => ({ id: t.id, name: t.name, description: t.description })) });
});

/**
 * POST /v1/templates/:id/scaffold — Scaffold a project from a template
 * Body: { projectName, targetPath?, variables? }
 */
router.post('/:id/scaffold', authenticateToken, (_req, res) => {
  try {
    const template = FIXED_TEMPLATES.find(t => t.id === _req.params.id);
    if (!template) return res.status(404).json({ error: 'Template not found' });

    const { projectName = 'MyProject', targetPath = process.cwd(), variables = {} } = _req.body;
    const projectRoot = resolveWorkspacePath(targetPath);
    fs.mkdirSync(projectRoot, { recursive: true });
    const allVars = { ...variables, projectName };

    const createdFiles = [];
    for (const f of template.files) {
      let content = f.contentTemplate;
      for (const [key, val] of Object.entries(allVars)) {
        content = content.replace(new RegExp(`{{${key}}}`, 'g'), String(val));
      }
      const fullPath = resolveWorkspacePath(path.join(projectRoot, f.path));
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content);
      createdFiles.push(f.path);
    }

    res.json({ projectName, createdFiles });
  } catch (err) {
    console.error('Scaffold template error:', err);
    res.status(err.statusCode || 500).json({ error: err.message || 'Failed to scaffold project' });
  }
});

export default router;
