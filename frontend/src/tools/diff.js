export const diffTool = {
  schema: {
    description: 'Compare two texts and show differences',
    parameters: { type: 'object', properties: {
      text1: { type: 'string', description: 'First text' },
      text2: { type: 'string', description: 'Second text' },
    }, required: ['text1', 'text2'] },
  },
  async execute({ text1, text2 }) {
    if (typeof text1 !== 'string' || typeof text2 !== 'string') {
      return { success: false, error: 'text1 and text2 are both required' }
    }
    const lines1 = text1.split(/\r?\n/)
    const lines2 = text2.split(/\r?\n/)
    const rows = lines1.length + 1
    const cols = lines2.length + 1
    // Bound the quadratic LCS table so very large inputs fail predictably
    // instead of freezing the UI or exhausting the renderer's memory.
    if (rows * cols > 4_000_000) {
      return { success: false, error: 'Texts are too large to compare line-by-line (maximum: 4 million line pairs).' }
    }

    const lcs = Array.from({ length: rows }, () => new Uint32Array(cols))
    for (let i = lines1.length - 1; i >= 0; i--) {
      for (let j = lines2.length - 1; j >= 0; j--) {
        lcs[i][j] = lines1[i] === lines2[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1])
      }
    }

    const edits = []
    let i = 0
    let j = 0
    while (i < lines1.length || j < lines2.length) {
      if (i < lines1.length && j < lines2.length && lines1[i] === lines2[j]) {
        i++
        j++
      } else if (j < lines2.length && (i === lines1.length || lcs[i][j + 1] >= lcs[i + 1][j])) {
        edits.push({ type: 'add', line: j + 1, content: lines2[j] })
        j++
      } else {
        edits.push({ type: 'remove', line: i + 1, content: lines1[i] })
        i++
      }
    }

    // Turn adjacent additions/removals into replacements for the result card.
    const diff = []
    for (let k = 0; k < edits.length; k++) {
      const current = edits[k]
      const next = edits[k + 1]
      if (current.type === 'remove' && next?.type === 'add') {
        diff.push({ type: 'change', line: current.line, old: current.content, new: next.content })
        k++
      } else if (current.type === 'add' && next?.type === 'remove') {
        diff.push({ type: 'change', line: next.line, old: next.content, new: current.content })
        k++
      } else {
        diff.push(current)
      }
    }

    const maxLines = Math.max(lines1.length, lines2.length)
    const similarity = Math.round((lcs[0][0] / maxLines) * 100)
    return { success: true, tool: 'diff', changes: diff.length, similarity, diff: diff.slice(0, 50) }
  }
}
