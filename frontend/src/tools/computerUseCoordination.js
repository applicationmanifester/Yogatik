let pendingScreenInspection = null
let screenInspectionTail = Promise.resolve()
let computerActionTail = Promise.resolve()

export function runScreenInspection(work) {
  const tracked = screenInspectionTail.then(work, work)
  screenInspectionTail = tracked.catch(() => undefined)
  pendingScreenInspection = tracked
  const clear = () => {
    if (pendingScreenInspection === tracked) pendingScreenInspection = null
  }
  tracked.then(clear, clear)
  return tracked
}

export async function waitForScreenInspection() {
  // Let sibling tool calls in the same model response announce their screen
  // inspection before a dependent computer action checks the pending promise.
  await Promise.resolve()
  if (pendingScreenInspection) await pendingScreenInspection
}

export async function runComputerAction(work) {
  await waitForScreenInspection()
  const previous = computerActionTail
  let release
  computerActionTail = new Promise(resolve => { release = resolve })
  await previous
  try { return await work() }
  finally { release() }
}
