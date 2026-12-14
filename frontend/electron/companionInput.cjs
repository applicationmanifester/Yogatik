// Precise cross-app input for the AI companion — mouse click / move / scroll and
// named key presses. This turns the companion from "type + hotkey" into real
// computer-use: it can click a button, scroll a page, or focus a field in ANY
// app. Windows only (PowerShell + user32); other platforms return an honest
// "not supported".
//
// Injection-safe by construction: coordinates are coerced to integers and key
// combos are assembled ONLY from a fixed vocabulary (see buildSendKeys) — no raw
// user string is ever interpolated into the shell. (Separate from
// desktop:executeAction on purpose.)
//
// Renderer bridge: window.__YOGATIK_COMPANION_INPUT__.{click,move,scroll,key}

const { ipcMain } = require('electron')
const { exec, execFile } = require('child_process')

const isWin = process.platform === 'win32'
let controlRefEpoch = 0
let controlRefs = new Map()

function invalidateControlRefs() {
  controlRefs.clear()
}

function runPowerShell(script, env = {}, timeout = 10000) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      windowsHide: true,
      timeout,
      env: { ...process.env, ...env },
      maxBuffer: 2 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return resolve({ success: false, error: stderr?.trim() || err.message || 'Windows UI Automation failed.' })
      try { resolve({ success: true, value: JSON.parse(stdout.trim() || 'null') }) }
      catch { resolve({ success: false, error: `Windows UI Automation returned invalid data: ${stdout.slice(0, 300)}` }) }
    })
  })
}

const INSPECT_CONTROLS_SCRIPT = String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$targetPid = 0
[void][int]::TryParse($env:YOGATIK_UIA_PID, [ref]$targetPid)
$root = [System.Windows.Automation.AutomationElement]::RootElement
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = [System.Collections.Generic.Queue[object]]::new()
if ($targetPid -gt 0) {
  $rootChildren = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($child in $rootChildren) { try { if ($child.Current.ProcessId -eq $targetPid) { $queue.Enqueue($child) } } catch {} }
} else { $queue.Enqueue($root) }
$wanted = @('Button','Edit','CheckBox','RadioButton','ComboBox','List','ListItem','MenuItem','MenuBar','Tab','TabItem','Hyperlink','Slider','Spinner','TreeItem','DataItem','SplitButton')
$items = [System.Collections.Generic.List[object]]::new()
$scanned = 0
while ($queue.Count -gt 0 -and $scanned -lt 1800 -and $items.Count -lt 80) {
  $element = $queue.Dequeue()
  $scanned++
  try {
    $current = $element.Current
    $role = $current.ControlType.ProgrammaticName.Replace('ControlType.','')
    if (-not $current.IsOffscreen -and $current.IsEnabled -and $wanted -contains $role -and -not $current.BoundingRectangle.IsEmpty) {
      $runtimeId = [string]::Join(',', $element.GetRuntimeId())
      $items.Add(@{
        role = $role
        name = ([string]$current.Name).Substring(0, [Math]::Min(100, ([string]$current.Name).Length))
        automationId = ([string]$current.AutomationId).Substring(0, [Math]::Min(60, ([string]$current.AutomationId).Length))
        isPassword = [bool]$current.IsPassword
        focused = [bool]$current.HasKeyboardFocus
        runtimeId = $runtimeId
      })
    }
    $child = $walker.GetFirstChild($element)
    while ($null -ne $child) { $queue.Enqueue($child); $child = $walker.GetNextSibling($child) }
  } catch {}
}
ConvertTo-Json -InputObject @($items) -Depth 5 -Compress
`

function resolveControlScript(action) {
  if (action === 'click') return String.raw`
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$wanted = $env:YOGATIK_UIA_RUNTIME_ID
$targetPid = [int]$env:YOGATIK_UIA_PID
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);' -Name UiaForeground -Namespace Yogatik -ErrorAction SilentlyContinue
$foregroundPid = [uint32]0
[void][Yogatik.UiaForeground]::GetWindowThreadProcessId([Yogatik.UiaForeground]::GetForegroundWindow(), [ref]$foregroundPid)
if ($foregroundPid -ne $targetPid) { throw 'Foreground app changed. Inspect the screen again before acting.' }
$root = [System.Windows.Automation.AutomationElement]::RootElement
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Subtree, [System.Windows.Automation.Condition]::TrueCondition)
$target = $null
foreach ($element in $all) { try { if ($element.Current.ProcessId -eq $targetPid -and [string]::Join(',', $element.GetRuntimeId()) -eq $wanted) { $target = $element; break } } catch {} }
if ($null -eq $target) { throw 'That control reference is stale. Inspect the screen again.' }
try { $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
catch {
  $bounds = $target.Current.BoundingRectangle
  if ($bounds.IsEmpty) { throw 'The control has no usable click action or screen position.' }
  Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, int e);' -Name UiaPointer -Namespace Yogatik -ErrorAction SilentlyContinue
  [void][Yogatik.UiaPointer]::SetCursorPos([int]($bounds.Left + $bounds.Width / 2), [int]($bounds.Top + $bounds.Height / 2))
  [Yogatik.UiaPointer]::mouse_event(0x02,0,0,0,0); [Yogatik.UiaPointer]::mouse_event(0x04,0,0,0,0)
}
'{"success":true}'
`
  return String.raw`
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$wanted = $env:YOGATIK_UIA_RUNTIME_ID
$targetPid = [int]$env:YOGATIK_UIA_PID
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);' -Name UiaForeground -Namespace Yogatik -ErrorAction SilentlyContinue
$foregroundPid = [uint32]0
[void][Yogatik.UiaForeground]::GetWindowThreadProcessId([Yogatik.UiaForeground]::GetForegroundWindow(), [ref]$foregroundPid)
if ($foregroundPid -ne $targetPid) { throw 'Foreground app changed. Inspect the screen again before acting.' }
$root = [System.Windows.Automation.AutomationElement]::RootElement
$all = $root.FindAll([System.Windows.Automation.TreeScope]::Subtree, [System.Windows.Automation.Condition]::TrueCondition)
$target = $null
foreach ($element in $all) { try { if ($element.Current.ProcessId -eq $targetPid -and [string]::Join(',', $element.GetRuntimeId()) -eq $wanted) { $target = $element; break } } catch {} }
if ($null -eq $target) { throw 'That control reference is stale. Inspect the screen again.' }
if ($target.Current.IsPassword) { throw 'Refusing to set a password field through UI Automation. Focus it and type using the normal keyboard path.' }
try { $target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($env:YOGATIK_UIA_TEXT) }
catch { throw 'This control does not expose a writable value. Click its reference, then type with desktop_action.' }
'{"success":true}'
`
}

// Named keys → SendKeys tokens. Only these are emittable.
const KEYS = {
  enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', escape: '{ESC}', esc: '{ESC}',
  space: ' ', backspace: '{BACKSPACE}', delete: '{DELETE}', del: '{DELETE}',
  up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}',
  home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
  f1: '{F1}', f2: '{F2}', f3: '{F3}', f4: '{F4}', f5: '{F5}', f6: '{F6}',
  f7: '{F7}', f8: '{F8}', f9: '{F9}', f10: '{F10}', f11: '{F11}', f12: '{F12}',
}
const MODS = { ctrl: '^', control: '^', alt: '%', shift: '+', win: '^{ESC}' }

/**
 * Turn "ctrl+shift+a" / "enter" into a SendKeys string using ONLY the known
 * vocabulary. Returns null if any token is unknown — the caller then refuses,
 * so no arbitrary text can reach the shell.
 */
function buildSendKeys(combo) {
  const parts = String(combo || '').toLowerCase().split('+').map(p => p.trim()).filter(Boolean)
  if (!parts.length) return null
  let prefix = ''
  let key = ''
  for (const p of parts) {
    if (MODS[p] && p !== 'win') { prefix += MODS[p]; continue }
    if (KEYS[p]) { key = KEYS[p]; continue }
    if (/^[a-z0-9]$/.test(p)) { key = p; continue } // single alphanumeric
    return null // unknown token → reject
  }
  return key ? prefix + key : null
}

function psUser32(body, timeout = 4000) {
  return new Promise((resolve) => {
    const script = `
      $s = @'
[DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, int e);
'@
      Add-Type -MemberDefinition $s -Name U -Namespace W -ErrorAction SilentlyContinue
      ${body}
    `.replace(/\r?\n/g, ' ')
    exec(`powershell -NoProfile -NonInteractive -Command "${script}"`, { timeout, windowsHide: true },
      (err) => resolve(!err))
  })
}

const int = (v) => Math.round(Number(v) || 0)

function registerCompanionInput() {
  ipcMain.handle('companion:invalidateControls', () => {
    invalidateControlRefs()
    return { success: true }
  })

  ipcMain.handle('companion:inspectControls', async (_e, pid) => {
    invalidateControlRefs()
    controlRefEpoch++
    if (!isWin) return { success: false, error: 'Accessible control inspection is Windows-only in this build.' }
    const targetPid = Number(pid)
    if (!Number.isInteger(targetPid) || targetPid <= 0) {
      return { success: false, error: 'Could not identify the foreground app process for accessibility inspection.' }
    }
    const result = await runPowerShell(INSPECT_CONTROLS_SCRIPT, {
      YOGATIK_UIA_PID: String(targetPid),
    })
    if (!result.success) return result
    const elements = Array.isArray(result.value) ? result.value : result.value ? [result.value] : []
    controlRefs = new Map()
    const controls = elements.map((element, index) => {
      const ref = `uia_${controlRefEpoch}_${index + 1}`
      controlRefs.set(ref, { runtimeId: element.runtimeId, pid: targetPid, createdAt: Date.now() })
      return { ...element, ref }
    })
    return {
      success: true,
      controls,
      truncated: controls.length >= 80,
    }
  })

  ipcMain.handle('companion:clickRef', async (_e, ref) => {
    if (!isWin) return { success: false, error: 'Accessible control actions are Windows-only in this build.' }
    const target = controlRefs.get(String(ref || ''))
    if (!target || Date.now() - target.createdAt > 60000) {
      invalidateControlRefs()
      return { success: false, stale: true, error: 'Unknown, expired, or stale control reference. Inspect the screen again.' }
    }
    const result = await runPowerShell(resolveControlScript('click'), {
      YOGATIK_UIA_RUNTIME_ID: target.runtimeId,
      YOGATIK_UIA_PID: String(target.pid),
    })
    invalidateControlRefs()
    return result.success ? { success: true, action: 'click_ref', ref } : { ...result, stale: /stale/i.test(result.error || '') }
  })

  ipcMain.handle('companion:typeRef', async (_e, { ref, text } = {}) => {
    if (!isWin) return { success: false, error: 'Accessible control actions are Windows-only in this build.' }
    if (typeof text !== 'string') return { success: false, error: 'text is required for type_ref.' }
    const target = controlRefs.get(String(ref || ''))
    if (!target || Date.now() - target.createdAt > 60000) {
      invalidateControlRefs()
      return { success: false, stale: true, error: 'Unknown, expired, or stale control reference. Inspect the screen again.' }
    }
    const result = await runPowerShell(resolveControlScript('type'), {
      YOGATIK_UIA_RUNTIME_ID: target.runtimeId,
      YOGATIK_UIA_PID: String(target.pid),
      YOGATIK_UIA_TEXT: text,
    }, 15000)
    invalidateControlRefs()
    return result.success ? { success: true, action: 'type_ref', ref, length: text.length } : { ...result, stale: /stale/i.test(result.error || '') }
  })

  ipcMain.handle('companion:move', async (_e, { x, y } = {}) => {
    if (!isWin) return { success: false, error: 'Mouse control is Windows-only in this build.' }
    const ok = await psUser32(`[W.U]::SetCursorPos(${int(x)}, ${int(y)})`)
    invalidateControlRefs()
    return { success: ok, x: int(x), y: int(y) }
  })

  ipcMain.handle('companion:drag', async (_e, { x, y, toX, toY } = {}) => {
    if (!isWin) return { success: false, error: 'Mouse drag is Windows-only in this build.' }
    const script = `[W.U]::SetCursorPos(${int(x)}, ${int(y)}); Start-Sleep -Milliseconds 40; [W.U]::mouse_event(0x02,0,0,0,0); Start-Sleep -Milliseconds 60; [W.U]::SetCursorPos(${int(toX)}, ${int(toY)}); Start-Sleep -Milliseconds 60; [W.U]::mouse_event(0x04,0,0,0,0)`
    const ok = await psUser32(script)
    invalidateControlRefs()
    return { success: ok, x: int(x), y: int(y), toX: int(toX), toY: int(toY) }
  })

  ipcMain.handle('companion:click', async (_e, { x, y, button = 'left', double = false } = {}) => {
    if (!isWin) return { success: false, error: 'Mouse control is Windows-only in this build.' }
    // left down/up 0x02/0x04, right 0x08/0x10.
    const [down, up] = button === 'right' ? ['0x08', '0x10'] : ['0x02', '0x04']
    const move = (x != null && y != null) ? `[W.U]::SetCursorPos(${int(x)}, ${int(y)}); ` : ''
    const clickOnce = `[W.U]::mouse_event(${down},0,0,0,0); [W.U]::mouse_event(${up},0,0,0,0); `
    const ok = await psUser32(move + clickOnce + (double ? clickOnce : ''))
    invalidateControlRefs()
    return { success: ok, button, double: !!double }
  })

  ipcMain.handle('companion:scroll', async (_e, { amount = -3, x, y } = {}) => {
    if (!isWin) return { success: false, error: 'Scroll control is Windows-only in this build.' }
    // WHEEL 0x0800; positive = up. One notch = 120.
    const delta = int(amount) * 120
    const move = (x != null && y != null) ? `[W.U]::SetCursorPos(${int(x)}, ${int(y)}); ` : ''
    const ok = await psUser32(move + `[W.U]::mouse_event(0x0800,0,0,[uint32]${delta >>> 0},0)`)
    invalidateControlRefs()
    return { success: ok, amount: int(amount), ...(x != null && y != null ? { x: int(x), y: int(y) } : {}) }
  })

  ipcMain.handle('companion:key', async (_e, combo) => {
    if (!isWin) return { success: false, error: 'Key control is Windows-only in this build.' }
    const keys = buildSendKeys(combo)
    if (!keys) return { success: false, error: `Unsupported key combo: ${combo}` }
    const result = await new Promise((resolve) => {
      // keys comes only from the fixed vocabulary above — safe to interpolate.
      exec(`powershell -NoProfile -NonInteractive -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${keys}')"`,
        { timeout: 4000, windowsHide: true }, (err) => resolve({ success: !err, combo }))
    })
    invalidateControlRefs()
    return result
  })
}

module.exports = { registerCompanionInput, buildSendKeys, INSPECT_CONTROLS_SCRIPT, invalidateControlRefs }
