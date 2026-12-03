/**
 * buildYourOwnX.js — Inspired by codecrafters-io/build-your-own-x
 *
 * Guided "Build-Your-Own-X" systems engineering tracks with:
 * - Multi-language support (Python, Rust, Go, TypeScript, C)
 * - Step-by-step milestone checkpoints & test verification
 * - Interactive "Under the Hood" visualizer prompts
 * - Reference comparison & offline-first local LLM tutor mode
 */

export const BYOX_LANGUAGES = ['TypeScript', 'Python', 'Rust', 'Go', 'C']

export const BYOX_TRACKS = [
  {
    id: 'redis',
    name: 'Build Your Own Redis',
    stages: ['TCP Echo Server', 'RESP Protocol Parser', 'PING / ECHO Commands', 'In-Memory SET / GET', 'Key Expiry (PX) & Persistence'],
    visualizer: 'Key-Value store state & TTL timeline diagram',
  },
  {
    id: 'git',
    name: 'Build Your Own Git',
    stages: ['Initialize .git Directory', 'Hash & Store Blobs (zlib + SHA-1)', 'Read & Write Tree Objects', 'Create Commit Objects', 'Basic Branch & Checkout'],
    visualizer: 'DAG commit/tree/blob object graph (Mermaid)',
  },
  {
    id: 'http_server',
    name: 'Build Your Own HTTP Server',
    stages: ['TCP Socket Listener', 'Parse HTTP/1.1 Request Line & Headers', 'Route Paths & Status Codes', 'Concurrent Connections', 'Static File Serving & Gzip'],
    visualizer: 'Request/Response lifecycle sequence diagram',
  },
  {
    id: 'neural_net',
    name: 'Build Your Own Neural Network',
    stages: ['Tensor / Matrix Ops', 'Forward Pass & Activations', 'Loss Function (MSE / Cross-Entropy)', 'Backpropagation & Autograd', 'SGD Training Loop on Toy Dataset'],
    visualizer: 'Loss curve & computation graph',
  },
  {
    id: 'regex',
    name: 'Build Your Own Regex Engine',
    stages: ['Literal & Wildcard (.) Matching', 'Quantifiers (*, +, ?)', 'Character Classes ([a-z])', 'NFA Construction (Thompson)', 'NFA Simulation & Backtracking'],
    visualizer: 'NFA/DFA state transition graph (Mermaid)',
  },
  {
    id: 'sqlite',
    name: 'Build Your Own SQLite / B-Tree',
    stages: ['REPL & Meta-Commands', 'In-Memory Row Serialization', 'B-Tree Node Layout', 'B-Tree Insert & Split', 'Basic SELECT / WHERE Query'],
    visualizer: 'B-Tree node split & page layout diagram',
  },
]

/**
 * Generates a structured Build-Your-Own-X system prompt for guided coding,
 * checkpoint verification, visualization, and reference comparison.
 */
export function getBuildYourOwnXPrompt({
  trackId = 'redis',
  language = 'TypeScript',
  stageIndex = 0,
  offlineTutor = false,
} = {}) {
  const track = BYOX_TRACKS.find(t => t.id === trackId) || BYOX_TRACKS[0]
  const stage = track.stages[stageIndex] || track.stages[0]

  return `
BUILD-YOUR-OWN-X GUIDED ENGINEERING MODE:
- Track: ${track.name} (${language})
- Current Milestone (Stage ${stageIndex + 1}/${track.stages.length}): ${stage}
- All Stages: ${track.stages.map((s, i) => `${i + 1}. ${s}`).join(' | ')}
${offlineTutor ? '- Offline Tutor Mode: Keep explanations self-contained with zero external API assumptions.' : ''}

INSTRUCTIONS:
1. **Starter & Minimal Implementation**: Provide clean, zero-dependency ${language} code for Stage ${stageIndex + 1} (${stage}).
2. **Checkpoint Test**: Include a runnable unit test / CLI verification command that proves Stage ${stageIndex + 1} passes before moving to the next stage.
3. **Under the Hood Visualizer**: Include a concise ${track.visualizer} (using Mermaid or ASCII) showing how data flows internally.
4. **Reference Comparison**: Note 1-2 edge cases or production trade-offs compared to the real-world system.
`.trim()
}
