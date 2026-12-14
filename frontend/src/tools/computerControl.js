/**
 * computer_control — precise cross-app mouse/keyboard control for the AI
 * companion. Where desktop_action can only type text, fire a hotkey, copy or
 * launch, this can CLICK at a coordinate, move the pointer, scroll, and press
 * named keys in ANY application. Pair it with screen_inspect: look at the
 * screen, then act on what you saw.
 *
 * Desktop app only (Windows in this build). Key combos are assembled from a
 * fixed vocabulary in the main process, so no raw string reaches the shell.
 */

import { runComputerAction } from './computerUseCoordination'

function bridge() {
  return (typeof window !== 'undefined' && window.__YOGATIK_COMPANION_INPUT__) || null
}

const DESKTOP_ONLY = {
  success: false,
  error: 'Direct mouse and keyboard control runs only in the Yogatik desktop app.',
}

export const computerControlTool = {
  schema: {
    description:
      'Control the mouse and keyboard across any application on the user’s computer: click or double-click at a screen coordinate, ' +
      'click or type into a control by an accessibility ref from screen_inspect, move the pointer, scroll, or press a named key/combo ' +
      '(enter, tab, escape, ctrl+c, ctrl+shift+t, f5…). Prefer accessibility refs when present; otherwise use screenshot-pixel x/y coordinates. ' +
      'Inspect the screen before each action and re-inspect after every action because screenshot frames and refs expire. ' +
      'Ask the user before taking an action that submits, sends, deletes or purchases anything. Desktop app only.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['click', 'click_ref', 'type_ref', 'double_click', 'right_click', 'move', 'drag', 'scroll', 'key'],
          description: 'What to do.',
        },
        x: { type: 'number', description: 'X coordinate in pixels from the top-left of the latest screen_inspect screenshot (click / move / drag start / optional scroll target).' },
        y: { type: 'number', description: 'Y coordinate in pixels from the top-left of the latest screen_inspect screenshot (click / move / drag start / optional scroll target).' },
        to_x: { type: 'number', description: 'Destination X coordinate in pixels for action "drag".' },
        to_y: { type: 'number', description: 'Destination Y coordinate in pixels for action "drag".' },
        ref: { type: 'string', description: 'Fresh accessibility reference from the latest screen_inspect result. For click_ref or type_ref.' },
        text: { type: 'string', description: 'Text to set or replace in the UI Automation value field for action type_ref. For password fields, focus it and use desktop_action type.' },
        amount: { type: 'number', description: 'Scroll notches: negative scrolls down, positive up (default -3). Optional x/y move the pointer to the scroll target first.' },
        keys: { type: 'string', description: 'Key or combo for action "key", e.g. "enter", "ctrl+c", "ctrl+shift+t", "f5".' },
      },
      required: ['action'],
    },
  },
  async execute(args = {}) {
    return runComputerAction(async () => {
      const { action, x, y, to_x, to_y, amount = -3, keys, ref, text } = args
      const b = bridge()
      if (!b) return DESKTOP_ONLY
      try {
      switch (action) {
        case 'click_ref': {
          if (!ref) return { success: false, error: 'ref is required; inspect the screen and use a fresh accessibility reference.' }
          if (!b.clickRef) return { success: false, error: 'Accessible controls are unavailable in this Yogatik build.' }
          return { tool: 'computer_control', action, ...(await b.clickRef(ref)) }
        }
        case 'type_ref': {
          if (!ref || typeof text !== 'string') return { success: false, error: 'ref and text are required for type_ref.' }
          if (!b.typeRef) return { success: false, error: 'Accessible text entry is unavailable in this Yogatik build.' }
          return { tool: 'computer_control', action, ...(await b.typeRef(ref, text)) }
        }
        case 'click':
        case 'double_click':
        case 'right_click': {
          if (x == null || y == null || String(x).trim() === '' || String(y).trim() === '' || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) {
            return { success: false, error: `x and y are required for ${action}; call screen_inspect, then use screenshot-pixel coordinates.` }
          }
          const res = await b.click({
            x: Number(x), y: Number(y),
            button: action === 'right_click' ? 'right' : 'left',
            double: action === 'double_click',
          })
          return { tool: 'computer_control', action, x, y, ...res }
        }
        case 'move': {
          if (x == null || y == null || String(x).trim() === '' || String(y).trim() === '' || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) {
            return { success: false, error: 'x and y are required to move the pointer; use screenshot-pixel coordinates from screen_inspect.' }
          }
          return { tool: 'computer_control', action, ...(await b.move(Number(x), Number(y))) }
        }
        case 'drag': {
          const validCoords = [x, y, to_x, to_y].every(v => v != null && String(v).trim() !== '' && Number.isFinite(Number(v)))
          if (!validCoords) {
            return { success: false, error: 'x, y, to_x, and to_y are required to drag; use screenshot-pixel coordinates from screen_inspect.' }
          }
          if (!b.drag) return { success: false, error: 'Mouse drag is unavailable in this Yogatik build.' }
          return { tool: 'computer_control', action, ...(await b.drag(Number(x), Number(y), Number(to_x), Number(to_y))) }
        }
        case 'scroll': {
          const hasTarget = x != null || y != null
          if (hasTarget && (x == null || y == null || String(x).trim() === '' || String(y).trim() === '' || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y)))) {
            return { success: false, error: 'Both x and y are required when targeting a scroll location.' }
          }
          const result = hasTarget
            ? await b.scroll(amount, Number(x), Number(y))
            : await b.scroll(amount)
          return { tool: 'computer_control', action, ...result }
        }
        case 'key': {
          if (!keys) return { success: false, error: 'keys is required for action "key"' }
          return { tool: 'computer_control', action, ...(await b.key(keys)) }
        }
        default:
          return { success: false, error: `Unsupported action: ${action}` }
      }
      } catch (e) {
        return { success: false, error: e?.message || String(e) }
      }
    })
  },
}
