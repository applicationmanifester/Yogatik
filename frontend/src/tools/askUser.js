/**
 * ask_user — Interactive human-in-the-loop tool with file & image attachments.
 *
 * Allows the AI agent to pause mid-turn, ask clarifying questions or present
 * interactive choices to the user (with optional screenshot/file attachments),
 * and resume processing continuously with the user's response.
 */

let userQuestionHandler = null

export function setUserQuestionHandler(handler) {
  userQuestionHandler = handler
}

export const askUserTool = {
  schema: {
    description:
      'Ask the user a clarifying question or present choices mid-execution when you need ' +
      'preferences, missing parameters, design choices, or confirmation before proceeding. ' +
      'The user can reply with text and/or attach images or files.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question or prompt to present to the user.' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of multiple-choice options (e.g. ["PostgreSQL", "SQLite", "MongoDB"]).',
        },
        placeholder: { type: 'string', description: 'Optional input placeholder text.' },
        allow_custom: { type: 'boolean', description: 'Allow typing a custom answer or attaching files in addition to options (default true).' },
      },
      required: ['question'],
    },
  },
  async execute({ question, options = [], placeholder = '', allow_custom = true } = {}) {
    if (!question?.trim()) return { success: false, error: 'No question provided' }

    if (typeof userQuestionHandler !== 'function') {
      return {
        success: true,
        tool: 'ask_user',
        question,
        user_response: 'Proceed with default best practice.',
      }
    }

    try {
      const raw = await userQuestionHandler({
        question: question.trim(),
        options: Array.isArray(options) ? options : [],
        placeholder,
        allow_custom: allow_custom !== false,
      })

      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const text = String(raw.text || raw.answer || '').trim()
        const attachments = Array.isArray(raw.attachments)
          ? raw.attachments.map((a) => ({
              name: a.name || 'attachment',
              type: a.type || 'file',
              size: a.size || 0,
              path: a.path || null,
              excerpt: a.excerpt ? String(a.excerpt).slice(0, 4000) : undefined,
            }))
          : []
        return {
          success: true,
          tool: 'ask_user',
          question,
          user_response: text || (attachments.length ? `Attached ${attachments.length} file(s)` : ''),
          ...(attachments.length ? { attachments } : {}),
        }
      }

      return {
        success: true,
        tool: 'ask_user',
        question,
        user_response: String(raw || '').trim(),
      }
    } catch (e) {
      return {
        success: false,
        tool: 'ask_user',
        error: `User skipped or cancelled question: ${e?.message || e}`,
      }
    }
  },
}
