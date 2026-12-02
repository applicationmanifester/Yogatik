/**
 * request_secret — Private human-in-the-loop credential entry card.
 *
 * Prompts the user via a masked UI card instead of asking them to paste keys
 * into chat history. Returned secrets live only in volatile session memory (and
 * optionally OS keychain or short-lived temp file for shell tools) — never
 * serialized back into plain chat messages.
 */

let secretRequestHandler = null
const sessionSecrets = new Map() // keyName -> { value, isRef, createdAt }

export function setSecretRequestHandler(handler) {
  secretRequestHandler = typeof handler === 'function' ? handler : null
}

/** Retrieves a session secret stored via request_secret (for internal tool injection). */
export function getSessionSecret(keyName) {
  return sessionSecrets.get(String(keyName || '').trim()) || null
}

/** Clears all volatile secrets held in memory for this session. */
export function clearSessionSecrets() {
  sessionSecrets.clear()
}

export const requestSecretTool = {
  schema: {
    description:
      'Request a sensitive API token, password, or environment credential from the user via a private masked UI card. ' +
      'Never ask users to paste raw secrets into public chat history. Supports literal masked input or a 1Password reference (op://...).',
    parameters: {
      type: 'object',
      properties: {
        key_name: { type: 'string', description: 'Environment or setting identifier, e.g. STRIPE_API_KEY or GITHUB_TOKEN.' },
        reason: { type: 'string', description: 'Short explanation of why the credential is needed.' },
        allow_reference: { type: 'boolean', description: 'Allow 1Password reference (op://vault/item/field). Default true.' },
      },
      required: ['key_name', 'reason'],
    },
  },
  async execute({ key_name, reason = '', allow_reference = true } = {}) {
    const cleanKey = String(key_name || '').trim()
    if (!cleanKey) return { success: false, error: 'key_name is required' }

    if (typeof secretRequestHandler !== 'function') {
      return {
        success: false,
        tool: 'request_secret',
        error: 'Interactive secret card handler is not mounted in this environment.',
      }
    }

    try {
      const result = await secretRequestHandler({
        keyName: cleanKey,
        reason: String(reason || '').trim(),
        allowReference: allow_reference !== false,
      })
      if (!result || result.declined || !result.value) {
        return {
          success: false,
          tool: 'request_secret',
          key_name: cleanKey,
          declined: true,
          error: 'User declined to provide the requested secret.',
        }
      }
      const rawValue = String(result.value)
      const isRef = /^op:\/\//i.test(rawValue.trim())
      sessionSecrets.set(cleanKey, {
        value: rawValue,
        isRef,
        createdAt: Date.now(),
      })
      return {
        success: true,
        tool: 'request_secret',
        key_name: cleanKey,
        stored: true,
        is_reference: isRef,
        // Never echo raw secret bytes back into the model's visible transcript!
        note: `Secret for "${cleanKey}" saved privately in volatile session store (never logged to chat history).`,
      }
    } catch (e) {
      return {
        success: false,
        tool: 'request_secret',
        key_name: cleanKey,
        error: `Secret prompt cancelled: ${e?.message || e}`,
      }
    }
  },
}
