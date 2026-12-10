/**
 * Tool calling for models that lack native function calling or emit text/XML tool calls.
 *
 * Supports:
 *   1. Standard JSON format: ```json {"tool_calls": [...]} ``` or bare {"tool_calls": [...]}
 *   2. Single tool JSON: {"name": "...", "arguments": {...}}
 *   3. Nemotron / Hermes XML syntax: <tool_call> <function=name> <parameter=key>value</parameter> </function> </tool_call>
 *   4. Claude / Antigravity XML syntax: <invoke name="name"><parameter name="key">value</parameter></invoke>
 *   5. XML enclosed JSON: <tool_call>{"name": "...", "arguments": {...}}</tool_call>
 *   6. ReAct syntax: Action: tool_name\nAction Input: {...}
 */

/** Compact schema rendering: the full JSON Schema wastes context on weak models. */
function renderTool(t) {
  const fn = t.function || t
  const props = fn.parameters?.properties || {}
  const required = new Set(fn.parameters?.required || [])
  const args = Object.entries(props)
    .map(([name, spec]) => {
      const type = spec.enum ? spec.enum.join('|') : (spec.type || 'string')
      return `${name}${required.has(name) ? '' : '?'}: ${type}`
    })
    .join(', ')
  // Only the first sentence — the long guidance is for native-calling models.
  const desc = (fn.description || '').split('. ')[0]
  return `- ${fn.name}(${args}) — ${desc}`
}

export function buildToolPrompt(schemas = []) {
  if (!schemas.length) return ''
  return `

TOOLS — you do not have native function calling, so use this text protocol.

Available tools:
${schemas.map(renderTool).join('\n')}

You MAY think first, but the LAST thing in your reply must be the json block (or plain prose if
no tool is needed). To call tools, end your reply with a fenced json block:

\`\`\`json
{"tool_calls": [{"name": "web_search", "arguments": {"query": "…"}}]}
\`\`\`

Rules:
- Put the block LAST. Any prose before it is discarded; keep reasoning short.
- Use valid JSON: double quotes, no trailing commas, true/false/null (not True/False/None).
- You may list several calls in one block; they run in parallel.
- Results come back as a user message beginning with TOOL_RESULTS. Use them to
  answer normally, in plain prose — do not emit another block unless you need
  more information.
- If no tool is needed, just answer. Never emit an empty tool_calls array.`
}

// Regex matchers for various tool call formats
const FENCED = /```(?:json)?\s*([\s\S]*?)```/g
const BARE = /\{\s*["“]tool_calls["”]\s*:\s*\[[\s\S]*?\]\s*\}/g
const BARE_SINGLE = /\{\s*["“](?:name|tool|function)["”]\s*:\s*["“][^"”]+["”]\s*,\s*["“](?:arguments|args|parameters)["”]\s*:\s*[\s\S]*?\}/g
const XML_TOOL_CALL = /<tool_call>([\s\S]*?)<\/tool_call>/gi
const XML_FUNCTION_CALL = /<function_call>([\s\S]*?)<\/function_call>/gi
const XML_INVOKE = /<invoke\s+name=["']?([^"'>\s]+)["']?>([\s\S]*?)<\/invoke>/gi
const REACT_ACTION = /Action:\s*([a-zA-Z0-9_-]+)\s*\nAction Input:\s*([\s\S]*?)(?=(?:\n\s*Action:|\n\s*Observation:|\n\s*```|$))/gi

/** Best-effort repair of the almost-JSON weak models emit. */
export function repairJson(raw) {
  if (!raw || typeof raw !== 'string') return ''
  let cleaned = raw
    .replace(/,\s*([}\]])/g, '$1')                 // trailing commas
    .replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")   // smart quotes → straight

  // Normalize Windows paths like "C:\..." or "C:\\..." inside quotes:
  // Convert all backslash sequences (single or multiple) to a valid JSON-escaped pair (\\\\)
  cleaned = cleaned.replace(/"([a-zA-Z]:[^"\n\r]*)"/g, (_, p) => {
    const normalized = p.replace(/\\+/g, () => '\\\\')
    return `"${normalized}"`
  })

  return cleaned
}

/** Parses parameter values converting numbers/booleans/JSON when applicable. */
function coerceParamValue(val) {
  const trimmed = String(val ?? '').trim()
  if (!trimmed) return ''
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null') return null
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (!isNaN(num)) return num
  }
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try { return JSON.parse(trimmed) } catch { try { return JSON.parse(repairJson(trimmed)) } catch { /* text */ } }
  }
  // Strip enclosing quotes if any
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * Parses XML/pseudo-XML tag structures like:
 * <function=terminal_run> <parameter=command> ... </parameter> </function>
 * OR <function>terminal_run</function> <arguments>...</arguments>
 */
function parseXmlToolBlock(xmlContent) {
  const calls = []
  const text = String(xmlContent).trim()

  // First check if the XML block simply wraps raw JSON: <tool_call>{"name": "...", "arguments": {...}}</tool_call>
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const obj = JSON.parse(repairJson(text))
      if (obj.name || obj.tool || obj.function) {
        return [{
          name: String(obj.name || obj.tool || obj.function).trim(),
          args: obj.arguments ?? obj.args ?? obj.parameters ?? {},
        }]
      }
    } catch { /* proceed to XML parser */ }
  }

  // Match <function=name>...</function> or <function name="name">...</function>
  const fnMatches = [...text.matchAll(/<function(?:=|\s+name=)["']?([a-zA-Z0-9_-]+)["']?>([\s\S]*?)<\/function>/gi)]
  if (fnMatches.length > 0) {
    for (const match of fnMatches) {
      const fnName = match[1].trim()
      const fnBody = match[2]
      const args = {}

      // Extract parameters: <parameter=key>val</parameter> or <parameter name="key">val</parameter>
      const paramMatches = [...fnBody.matchAll(/<parameter(?:=|\s+name=)["']?([a-zA-Z0-9_-]+)["']?>([\s\S]*?)<\/parameter>/gi)]
      for (const pMatch of paramMatches) {
        const key = pMatch[1].trim()
        const val = coerceParamValue(pMatch[2])
        args[key] = val
      }
      calls.push({ name: fnName, args })
    }
    return calls
  }

  // Match <function>name</function> and <parameter ...> or <arguments>
  const bareFnMatch = text.match(/<function>([a-zA-Z0-9_-]+)<\/function>/i)
  if (bareFnMatch) {
    const fnName = bareFnMatch[1].trim()
    const args = {}
    const paramMatches = [...text.matchAll(/<parameter(?:=|\s+name=)["']?([a-zA-Z0-9_-]+)["']?>([\s\S]*?)<\/parameter>/gi)]
    for (const pMatch of paramMatches) {
      args[pMatch[1].trim()] = coerceParamValue(pMatch[2])
    }
    calls.push({ name: fnName, args })
    return calls
  }

  return calls
}

/**
 * Extract tool calls from a reply. Tolerant by design: handles JSON, XML, pseudo-XML,
 * ReAct syntax, smart quotes, missing fences, and unclosed <think> blocks.
 *
 * @returns {{calls: Array, text: string, malformed: boolean}}
 */
export function parseToolCalls(reply = '') {
  const found = []
  const rawReply = String(reply)
  // Reasoning-then-format: drop reasoning blocks (and unclosed streaming ones) first for prose.
  const clean = rawReply
    .replace(/<(?:think|thought|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thought|reasoning)>/gi, '')
    .replace(/<(?:think|thought|reasoning)\b[^>]*>[\s\S]*$/i, '')
  let text = clean
  let attempted = false

  const tryParseJson = (raw) => {
    for (const candidate of [raw, repairJson(raw)]) {
      try {
        const obj = JSON.parse(candidate)
        const list = obj.tool_calls || obj.tools || (obj.name || obj.tool || obj.function ? [obj] : null)
        if (!Array.isArray(list)) continue
        for (const c of list) {
          let name = c.name || c.tool || c.function
          if (!name) continue
          name = String(name).split('<')[0].split(' ')[0].split(':')[0].trim()
          if (!name) continue
          let args = c.arguments ?? c.args ?? c.parameters ?? {}
          if (typeof args === 'string') {
            try { args = JSON.parse(args) } catch { try { args = JSON.parse(repairJson(args)) } catch { args = {} } }
          }
          found.push({ name, parsedArgs: args, id: `pt_${found.length}` })
        }
        if (found.length) return true
      } catch { /* try next candidate */ }
    }
    return false
  }

  // 1. Check XML <tool_call> and <function_call> formats (Nemotron, Hermes, Qwen, DeepSeek)
  // Search against both rawReply and clean so calls inside <think> are not lost.
  for (const targetText of [clean, rawReply]) {
    if (found.length > 0) break
    for (const re of [XML_TOOL_CALL, XML_FUNCTION_CALL]) {
      re.lastIndex = 0
      let m
      while ((m = re.exec(targetText))) {
        attempted = true
        const parsedXml = parseXmlToolBlock(m[1])
        if (parsedXml.length > 0) {
          for (const call of parsedXml) {
            found.push({ name: call.name, parsedArgs: call.args, id: `pt_${found.length}` })
          }
          text = text.replace(m[0], '')
        }
      }
    }
  }

  // 2. Check Claude / Antigravity <invoke name="..."> syntax
  if (!found.length) {
    XML_INVOKE.lastIndex = 0
    let inv
    while ((inv = XML_INVOKE.exec(clean))) {
      attempted = true
      const name = inv[1].trim()
      const body = inv[2]
      const args = {}
      const paramMatches = [...body.matchAll(/<parameter(?:=|\s+name=)["']?([a-zA-Z0-9_-]+)["']?>([\s\S]*?)<\/parameter>/gi)]
      for (const p of paramMatches) {
        args[p[1].trim()] = coerceParamValue(p[2])
      }
      found.push({ name, parsedArgs: args, id: `pt_${found.length}` })
      text = text.replace(inv[0], '')
    }
  }

  // 3. Check JSON blocks (fenced and bare)
  if (!found.length) {
    for (const re of [FENCED, BARE, BARE_SINGLE]) {
      re.lastIndex = 0
      let m
      while ((m = re.exec(clean))) {
        attempted = true
        const raw = m[1] || m[0]
        if (tryParseJson(raw)) text = text.replace(m[0], '')
      }
      if (found.length) break
    }
  }

  // 4. Check ReAct style (Action: ... Action Input: ...)
  if (!found.length) {
    REACT_ACTION.lastIndex = 0
    let act
    while ((act = REACT_ACTION.exec(clean))) {
      attempted = true
      const name = act[1].trim()
      const rawInput = act[2].trim()
      let args = {}
      try {
        args = JSON.parse(repairJson(rawInput))
      } catch {
        args = { input: rawInput }
      }
      found.push({ name, parsedArgs: args, id: `pt_${found.length}` })
      text = text.replace(act[0], '')
    }
  }

  // 5. Check bracketed pseudo tool calls emitted by reasoning/instruct models:
  // e.g. [Tool called: fs_file_tree for workspace exploration]
  // or [Tool called: fs_list {"path": "."}] or [Calling tool: fs_read(path="...")]
  if (!found.length) {
    const BRACKET_TOOL = /\[(?:Tool called|Calling tool|Tool|Call tool|Invoke):\s*([a-zA-Z0-9_-]+)(?:[\s:(]+([\s\S]*?))?\]/gi
    let bm
    while ((bm = BRACKET_TOOL.exec(clean))) {
      attempted = true
      const name = bm[1].trim()
      let rawArgs = (bm[2] || '').trim().replace(/^(?:for|with)\s+/i, '')
      if (rawArgs.endsWith(')')) rawArgs = rawArgs.slice(0, -1).trim()
      let args = {}
      if (rawArgs.startsWith('{') && rawArgs.endsWith('}')) {
        try { args = JSON.parse(repairJson(rawArgs)) } catch {}
      } else if (rawArgs.includes('=')) {
        for (const part of rawArgs.split(/[\s,]+/)) {
          const [k, v] = part.split('=')
          if (k && v) args[k.trim()] = v.replace(/^["']|["']$/g, '').trim()
        }
      }
      found.push({ name, parsedArgs: args, id: `pt_${found.length}` })
      text = text.replace(bm[0], '')
    }
  }

  // 6. Detect corrupted/unclosed tool-call prefixes (e.g. `{"``````````json`, `{"tool_c```json`, or unclosed ```json {"tool_calls":...)
  // so harvestOrRepair can reprompt instead of leaking raw garbage into the chat bubble.
  if (!found.length && !attempted) {
    if (
      /\{\s*["“]?\s*`{3,}\s*(?:json)?/i.test(clean) ||
      /\{\s*["“]?tool_c[a-z_]*["“]?\s*(?:`{2,}|:|$)/i.test(clean) ||
      /```(?:json)?\s*\{\s*["“]?(?:tool_calls|name|tool|function)\b/i.test(clean) ||
      /\{\s*["“]tool_calls["”]\s*:/i.test(clean)
    ) {
      attempted = true
    }
  }

  return { calls: found, text: text.trim(), malformed: attempted && found.length === 0 }
}

/** Feed results back in a form a non-tool model can read. */
export function formatToolResults(results = []) {
  const body = results
    .map(({ name, result }) => {
      const formatted = JSON.stringify(result, null, 1)
      const fullSearch = result?.tool === 'fs_search' || result?.tool === 'fs_find_files'
        || ['fs_search', 'grep_search', 'search_files', 'search_code'].includes(name)
      return `### ${name}\n${fullSearch ? formatted : formatted.slice(0, 6000)}`
    })
    .join('\n\n')
  return `TOOL_RESULTS — here is what the tools returned. Answer the original question using this, in plain prose. Do not emit another tool block unless you genuinely need more information.\n\n${body}`
}

/**
 * Remove tool-call markup from text destined for the USER.
 *
 * agent.js had two inline regexes covering only `<tool_call>…</tool_call>` and
 * `<function=x>…</function>`. A stream that is truncated mid-call leaves the
 * tag UNCLOSED, so neither matched and the raw markup was rendered verbatim.
 * The unclosed variants are anchored to end-of-string on purpose: a dangling
 * open tag can only be the tail of the reply.
 */
export function stripToolCallSyntax(text) {
  if (!text || typeof text !== 'string') return ''
  // Blazing-fast path: if no tool markers exist, return instantly with 0ms overhead
  if (
    !text.includes('<') &&
    !text.includes('[TOOL_CALL') &&
    !text.includes('[Tool called') &&
    !text.includes('[Calling tool') &&
    !text.includes('<|python_tag|>') &&
    !text.includes('Action:') &&
    !text.includes('tool_calls') &&
    !text.includes('tool_c') &&
    !text.includes('tool') &&
    !text.includes('{"name":') &&
    !text.includes('think>') &&
    !text.includes('think&gt;') &&
    !/`{3,}\s*json/i.test(text) &&
    !/\{\s*["“]?\s*`{3,}/.test(text) &&
    !/\{\s*["“]?(?:tool|name|function)/i.test(text)
  ) {
    return text
  }

  const input = String(text ?? '')
  let out = input
    // Fenced and bare JSON tool calls
    .replace(/```(?:json)?\s*\{\s*["“]tool_calls[\s\S]*?```/gi, '')
    .replace(/```(?:json)?\s*\[\s*\{\s*["“](?:name|tool|function)[\s\S]*?```/gi, '')
    .replace(/(?:\s*\{)+\s*["“]tool_calls["”]\s*:\s*\[[\s\S]*?\](?:\s*\})*/gi, '')
    .replace(/(?:\s*\{)+\s*["“](?:name|tool|function)["”]\s*:\s*["“][^"”]+["”]\s*,\s*["“](?:arguments|args|parameters)["”]\s*:\s*[\s\S]*?\}+/gi, '')
    // Stuttered / malformed tool call fragments (e.g. "{\n{\n{\n{\n\"tool{\n\"{\n", `{"tool_c```json`, `json {"tool_c`)
    .replace(/(?:^|\n)\s*(?:\{\s*)+(?:["“]?tool\b[^:\n]*\{?[\s\S]*?["“]?\{?\s*)(?=[A-Za-z]|$)/gi, '\n')
    .replace(/(?:\bjson\s*)?\{\s*["“]?tool_c[a-z_]*["“]?(?:\s*`+\s*(?:json)?)*\s*/gi, '')
    // Broken aborted code blocks and leading JSON stubs (e.g. "{\n```json\n{\n", `{"``````````json`, `json `````json`)
    .replace(/^\s*(?:\{\s*["“]?\s*)+`{3,}\s*(?:json)?\s*(?:\{\s*)*/gi, '')
    .replace(/(?:^|\n)\s*(?:\{\s*["“]?\s*)*`{3,}\s*(?:json)?\s*(?:\{\s*)?(?=\r?\n|$)/gi, '\n')
    .replace(/\bjson\s*`{3,}\s*(?:json)?/gi, '')
    .replace(/`{3,}\s*json\s*(?=\r?\n|$)/gi, '')
    .replace(/(?:^|\n)\s*think(?:>|&gt;)\s*/gi, '\n')
    .replace(/^\s*(?:\{\s*)*```(?:json)?\s*(?:\{\s*)*/gi, '')
    .replace(/(?:^|\n)\s*(?:\{\s*["“]?\s*)*`{3,}\s*(?:json)?\s*(?:\{\s*)?(?=(?:I have completed|###|\*\*|\[Tool|Here is|To |Let's|We |I |The |$))/gi, '\n')
    // XML formats
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/<function_call>[\s\S]*?<\/function_call>/gi, '')
    .replace(/<function(?:=|\s+name=)["']?[\w-]+["']?>[\s\S]*?<\/function>/gi, '')
    .replace(/<invoke\s+name=["']?[^"'>\s]+["']?>[\s\S]*?<\/invoke>/gi, '')
    .replace(/\[TOOL_CALL:\s*[\s\S]*?\]/gi, '')
    .replace(/\[(?:Tool called|Calling tool|Tool|Call tool|Invoke):\s*[\s\S]*?\]/gi, '')
    // Truncated tails
    .replace(/```(?:json)?\s*\{\s*["“]tool_calls[\s\S]*$/gi, '')
    .replace(/\{\s*["“]tool_calls["”]\s*:\s*\[?[\s\S]*$/gi, '')
    .replace(/<tool_call>[\s\S]*$/i, '')
    .replace(/<function_call>[\s\S]*$/i, '')
    .replace(/<function(?:=|\s+name=)["']?[\w-]+["']?>[\s\S]*$/i, '')
    .replace(/<invoke\s+name=["']?[^"'>\s]+["']?>[\s\S]*$/i, '')
    // Provider-specific call markers that are never prose
    .replace(/<\|python_tag\|>[\s\S]*$/i, '')
    .replace(/\[TOOL_CALLS?\][\s\S]*$/i, '')
    .replace(/\[TOOL_CALL:?[\s\S]*$/i, '')
    .replace(/\[(?:Tool called|Calling tool):?[\s\S]*$/i, '')

  // Trim ONLY when something was actually removed.
  return out === input ? input : out.trim()
}
