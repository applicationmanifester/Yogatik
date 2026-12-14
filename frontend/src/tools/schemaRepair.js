/**
 * schemaRepair.js — Self-healing tool argument sanitizer, type-coercer & validator.
 *
 * Resolves parameter aliases, unpacks stringified JSON, coerces types against
 * JSON Schema, and validates required fields. Returns a structured result so
 * callers can distinguish between auto-healed arguments and hard validation errors.
 */

const COMMON_ALIASES = {
  query: ['q', 'searchTerm', 'search_term', 'search', 'query_string', 'keyword', 'keywords', 'term', 'question', 'topic', 'subject', 'input', 'find', 'ask'],
  code: ['script', 'source', 'snippet', 'code_snippet', 'program', 'source_code'],
  url: ['link', 'href', 'target_url', 'uri', 'address', 'page_url', 'endpoint'],
  text: ['content', 'message', 'data_string', 'input_text', 'prompt_text'],
  path: ['file_path', 'filepath', 'filename', 'target_path', 'file_name', 'file', 'target', 'target_file', 'TargetFile'],
  limit: ['max', 'max_results', 'count', 'size', 'top_k', 'num_results'],
  tasks: ['subtasks', 'sub_tasks', 'task_list', 'delegations'],
  target: ['to', 'dest', 'destination', 'target_lang', 'target_language'],
  prompt: ['instruction', 'input_prompt', 'description_prompt'],
  old_string: ['oldString', 'old', 'old_str', 'oldStr', 'find', 'search', 'original', 'TargetContent', 'targetContent', 'target_content', 'before', 'from'],
  new_string: ['newString', 'new', 'new_str', 'newStr', 'replace', 'replacement', 'new_text', 'newText', 'content', 'ReplacementContent', 'replacementContent', 'replacement_content', 'after', 'to'],
}

/**
 * Structured result from repair + validation.
 * @typedef {object} RepairResult
 * @property {object} args - cleaned arguments
 * @property {boolean} valid - whether args pass schema validation
 * @property {string[]} errors - validation error messages (empty if valid)
 * @property {string[]} warnings - non-fatal issues (e.g. alias resolved, type coerced)
 */

/**
 * Safely parse raw arguments if passed as a string.
 */
function unpackRawArgs(raw) {
  if (!raw) return {}
  if (typeof raw === 'object' && !Array.isArray(raw)) return { ...raw }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        return JSON.parse(trimmed)
      } catch {}
    }
    // Single string parameter fallback
    return { query: trimmed, text: trimmed, input: trimmed }
  }
  return {}
}

/**
 * Resolve parameter aliases and snake/case variations for expected schema keys.
 * @param {object} args
 * @param {string[]} expectedKeys
 * @param {string[]} warnings
 */
function resolveAliases(args, expectedKeys, warnings) {
  for (const expectedKey of expectedKeys) {
    if (args[expectedKey] !== undefined) continue

    const aliases = COMMON_ALIASES[expectedKey] || []
    for (const alias of aliases) {
      if (args[alias] !== undefined) {
        args[expectedKey] = args[alias]
        warnings.push(`Alias resolved: "${alias}" -> "${expectedKey}"`)
        break
      }
    }

    // Case-insensitive / snake_case matching
    if (args[expectedKey] === undefined) {
      const lowerKey = expectedKey.toLowerCase().replace(/_/g, '')
      for (const [k, v] of Object.entries(args)) {
        if (k.toLowerCase().replace(/_/g, '') === lowerKey) {
          args[expectedKey] = v
          warnings.push(`Case/snake match: "${k}" -> "${expectedKey}"`)
          break
        }
      }
    }
  }
}

/**
 * Type-coerce a single value against its schema property definition.
 * @param {any} val
 * @param {object} prop
 * @param {string} key
 * @param {string[]} warnings
 * @returns {any} coerced value
 */
function coerceValue(val, prop, key, warnings) {
  const targetType = prop.type || (Array.isArray(prop.enum) ? 'string' : undefined)

  if (targetType === 'number' || targetType === 'integer') {
    if (typeof val === 'string') {
      const trimmed = val.trim()
      const unitMatch = /^(-?\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds|ms|px|fps|%|p|mb|gb)?$/i.exec(trimmed)
      const parsed = unitMatch ? Number(unitMatch[1]) : Number(trimmed)
      if (trimmed !== '' && Number.isFinite(parsed)) {
        warnings.push(`Type coerced: "${key}" string -> ${targetType}`)
        return targetType === 'integer' ? Math.round(parsed) : parsed
      }
    }
  } else if (targetType === 'boolean') {
    if (typeof val === 'string') {
      const lower = val.toLowerCase().trim()
      if (lower === 'true' || lower === '1' || lower === 'yes') {
        warnings.push(`Type coerced: "${key}" "true" -> boolean`)
        return true
      }
      if (lower === 'false' || lower === '0' || lower === 'no') {
        warnings.push(`Type coerced: "${key}" "false" -> boolean`)
        return false
      }
    } else if (typeof val === 'number') {
      warnings.push(`Type coerced: "${key}" number -> boolean`)
      return val !== 0
    }
  } else if (targetType === 'string') {
    if (typeof val === 'number' || typeof val === 'boolean') {
      warnings.push(`Type coerced: "${key}" ${typeof val} -> string`)
      return String(val)
    }
    if (typeof val === 'object' && val !== null) {
      try {
        warnings.push(`Type coerced: "${key}" object -> JSON string`)
        return JSON.stringify(val)
      } catch {}
    }
  } else if (targetType === 'array') {
    if (!Array.isArray(val)) {
      if (typeof val === 'string') {
        const trimmed = val.trim()
        if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
          try {
            warnings.push(`Type coerced: "${key}" stringified array -> array`)
            return JSON.parse(trimmed)
          } catch {
            warnings.push(`Type coerced: "${key}" string -> single-element array`)
            return [val]
          }
        }
        warnings.push(`Type coerced: "${key}" string -> single-element array`)
        return [val]
      }
      if (val !== undefined && val !== null) {
        warnings.push(`Type coerced: "${key}" scalar -> single-element array`)
        return [val]
      }
    } else if (prop?.items?.type === 'object') {
      return val.map((item) => {
        if (typeof item === 'string') {
          const trimmed = item.trim()
          if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
              const parsed = JSON.parse(trimmed)
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                warnings.push(`Type coerced: "${key}[]" JSON string -> object`)
                return parsed
              }
            } catch { /* keep original */ }
          }
        }
        return item
      })
    }
  } else if (targetType === 'object') {
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          const parsed = JSON.parse(trimmed)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            warnings.push(`Type coerced: "${key}" JSON string -> object`)
            return parsed
          }
        } catch { /* fall through to property wrapping */ }
      }
      const propKeys = prop?.properties ? Object.keys(prop.properties) : []
      const preferredKey = propKeys.find(k => ['premise', 'text', 'description', 'summary', 'prompt', 'value'].includes(k))
        || propKeys.find(k => prop.properties[k]?.type === 'string')
      if (preferredKey) {
        warnings.push(`Type coerced: "${key}" string -> { ${preferredKey} }`)
        return { [preferredKey]: val }
      }
    }
  }
  return val
}

/**
 * Validate required fields and enum constraints against schema.
 * @param {object} args
 * @param {object} properties
 * @param {string[]} required
 * @param {string[]} errors
 */
function validateAgainstSchema(args, properties, required, errors) {
  // Required fields
  for (const req of required || []) {
    if (args[req] === undefined || args[req] === null) {
      errors.push(`Missing required parameter: "${req}"`)
    }
  }

  // Type + enum validation for present fields
  for (const [key, prop] of Object.entries(properties)) {
    const val = args[key]
    if (val === undefined || val === null) continue

    const targetType = prop.type || (Array.isArray(prop.enum) ? 'string' : undefined)

    // Enum check
    if (Array.isArray(prop.enum)) {
      if (!prop.enum.includes(val)) {
        errors.push(`Parameter "${key}" value ${JSON.stringify(val)} is not one of allowed enum: ${JSON.stringify(prop.enum)}`)
      }
    }

    // Type check (after coercion)
    if (targetType === 'string' && typeof val !== 'string') {
      errors.push(`Parameter "${key}" expected string, got ${typeof val}`)
    } else if (targetType === 'number' && typeof val !== 'number') {
      errors.push(`Parameter "${key}" expected number, got ${typeof val}`)
    } else if (targetType === 'integer' && !Number.isInteger(val)) {
      errors.push(`Parameter "${key}" expected integer, got ${typeof val} (${val})`)
    } else if (targetType === 'boolean' && typeof val !== 'boolean') {
      errors.push(`Parameter "${key}" expected boolean, got ${typeof val}`)
    } else if (targetType === 'array' && !Array.isArray(val)) {
      errors.push(`Parameter "${key}" expected array, got ${typeof val}`)
    } else if (targetType === 'object' && typeof val !== 'object') {
      errors.push(`Parameter "${key}" expected object, got ${typeof val}`)
    }

    // Min/max for numbers
    if (targetType === 'number' || targetType === 'integer') {
      if (typeof val === 'number') {
        if (prop.minimum !== undefined && val < prop.minimum) {
          errors.push(`Parameter "${key}" value ${val} is below minimum ${prop.minimum}`)
        }
        if (prop.maximum !== undefined && val > prop.maximum) {
          errors.push(`Parameter "${key}" value ${val} exceeds maximum ${prop.maximum}`)
        }
      }
    }

    // Min/max length for strings
    if (targetType === 'string' && typeof val === 'string') {
      if (prop.minLength !== undefined && val.length < prop.minLength) {
        errors.push(`Parameter "${key}" length ${val.length} is below minLength ${prop.minLength}`)
      }
      if (prop.maxLength !== undefined && val.length > prop.maxLength) {
        errors.push(`Parameter "${key}" length ${val.length} exceeds maxLength ${prop.maxLength}`)
      }
    }

    // Min/max items for arrays
    if (targetType === 'array' && Array.isArray(val)) {
      if (prop.minItems !== undefined && val.length < prop.minItems) {
        errors.push(`Parameter "${key}" has ${val.length} items, minItems is ${prop.minItems}`)
      }
      if (prop.maxItems !== undefined && val.length > prop.maxItems) {
        errors.push(`Parameter "${key}" has ${val.length} items, maxItems is ${prop.maxItems}`)
      }
    }
  }
}

/**
 * Tool-specific required argument auto-healing (fallbacks when schema missing).
 */
function autoHealRequired(toolName, args) {
  const tName = String(toolName || '').toLowerCase()

  const searchTools = ['fs_search', 'web_search', 'doc_search', 'knowledge_search']
  if (searchTools.includes(tName)) {
    if (!args.query && !args.q && !args.searchTerm) {
      args.query = args.pattern || args.text || args.input || args.keyword || '*'
    }
  }

  const listTools = ['fs_list', 'fs_file_tree']
  if (listTools.includes(tName)) {
    if (!args.path && !args.filePath && !args.filename) {
      args.path = args.target || args.dir || './'
    }
  }

  const readTools = ['fs_read', 'fs_file_info']
  if (readTools.includes(tName)) {
    if (!args.path && !args.filePath && !args.filename) {
      args.path = args.target || args.file || ''
    }
  }

  const terminalTools = ['terminal_run', 'terminal_exec', 'proc_start']
  if (terminalTools.includes(tName)) {
    if (!args.command && !args.cmd) {
      args.command = args.script || args.code || 'echo [no command provided]'
    }
  }

  const webTools = ['web_extract', 'web_read', 'read_url', 'fetch_url']
  if (webTools.includes(tName)) {
    if (!args.url) {
      args.url = args.link || args.uri || args.href || args.target || args.webpage || args.address || ''
    }
  }
}

/**
 * Repairs, normalizes, and type-coerces tool arguments against the tool's schema.
 *
 * @param {string} toolName - Name of the tool being executed
 * @param {any} rawArgs - The raw arguments object or string from the LLM
 * @param {object} [schema] - The OpenAI-compatible parameter schema ({ parameters: { properties, required } })
 * @returns {RepairResult} { args, valid, errors, warnings }
 */
export function repairToolArguments(toolName, rawArgs, schema = null) {
  const args = unpackRawArgs(rawArgs)
  const properties = schema?.parameters?.properties || schema?.properties || {}
  const expectedKeys = Object.keys(properties)
  const required = schema?.parameters?.required || schema?.required || []
  const warnings = []
  const errors = []

  // 1. Resolve aliases
  resolveAliases(args, expectedKeys, warnings)

  // 2. Type coercion
  for (const [key, prop] of Object.entries(properties)) {
    if (args[key] !== undefined && args[key] !== null) {
      args[key] = coerceValue(args[key], prop, key, warnings)
    }
  }

  // 3. Tool-specific auto-healing for common required args
  autoHealRequired(toolName, args)

  // 4. Schema validation
  validateAgainstSchema(args, properties, required, errors)

  return {
    args,
    valid: errors.length === 0,
    errors,
    warnings,
  }
}

/**
 * Legacy-compatible wrapper: returns just the cleaned args object.
 * @param {string} toolName
 * @param {any} rawArgs
 * @param {object} [schema]
 * @returns {object}
 */
export function repairToolArgumentsLegacy(toolName, rawArgs, schema = null) {
  return repairToolArguments(toolName, rawArgs, schema).args
}

export default {
  repairToolArguments,
  repairToolArgumentsLegacy,
}