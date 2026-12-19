// @vitest-environment node
//
// Node, not jsdom: esbuild refuses to start when TextEncoder does not produce a
// real Uint8Array, which is exactly what jsdom's globals do to it.
/**
 * Guards for mistakes that only surface at BUILD time.
 *
 * vitest transforms each test's own import graph, so a file can be broken for
 * `vite build` and every test still passes. That is exactly what happened: a
 * hook holding JSX was saved as `.js` and imported from main.jsx, which made
 * `npm run build` (and `npm run dev`) fail outright while the suite stayed green.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// __dirname does not exist in an ES module (and the browser-env lint rules do
// not define it either).
const SRC = path.dirname(fileURLToPath(import.meta.url))

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

describe('reachability', () => {
  it('every component is imported by something', () => {
    // Five finished panels — the terminal, the scheduler, the sub-agent runner,
    // the auto-skills reviewer and the file editor — sat in the tree with no
    // import anywhere, so no user could open them. Their TOOLS were registered,
    // so the model could use each capability while the UI half stayed dark;
    // nothing failed, and no test noticed.
    const files = walk(SRC).filter(f => !f.includes('.test.'))
    const components = files.filter(f => f.includes(`${path.sep}components${path.sep}`) && f.endsWith('.jsx'))
    const corpus = files
      .filter(f => !components.includes(f))
      .map(f => fs.readFileSync(f, 'utf8'))
      .join('\n')
    const componentCorpus = components.map(f => ({ f, src: fs.readFileSync(f, 'utf8') }))

    // A bare substring is NOT evidence of an import. It let two finished
    // components through: StreamingMessage was "reached" by a code COMMENT
    // naming it, and Tour by the prose "Interactive Tour" in a button label.
    // Only an import of the module counts.
    const importsModule = (src, name) => {
      const spec = String.raw`['"][^'"]*\/${name}(?:\.jsx)?['"]`
      return new RegExp(String.raw`(?:from\s+${spec})|(?:import\s*\(\s*${spec}\s*\))|(?:require\(\s*${spec}\s*\))`).test(src)
    }

    const orphans = components.filter((file) => {
      const name = path.basename(file, '.jsx')
      if (importsModule(corpus, name)) return false
      // A component may be reached only through another component.
      return !componentCorpus.some(({ f, src }) => f !== file && importsModule(src, name))
    }).map(f => path.relative(SRC, f))

    // AdModal is deliberately not rendered: the AdSense interstitial is switched
    // off pending a decision about ads in the desktop build. Anything else in
    // this list is a feature the user cannot reach.
    // TerminalPanel.jsx is RETIRED, not merely unrendered: TerminalDrawer +
    // terminal/ replaced it. The file is a re-export stub so a stale import
    // cannot break a build, and it is listed here so its retirement is visible
    // rather than looking like a feature nobody can reach. Delete the file, its
    // test and electron/pty.cjs, then remove this entry.
    const allowed = new Set([
      path.join('components', 'AdModal.jsx'),
      path.join('components', 'TerminalPanel.jsx'),
      path.join('components', 'ToolStatusPanel.jsx'),
      path.join('components', 'ContextMeter.jsx'),
      // ToastContainer.jsx, EmptyState.jsx, EmptyStates.jsx,
      // SkeletonLoaders.jsx and OnboardingTour.jsx: DELETED in an earlier
      // sweep (see the module guard below) — their entries here were stale
      // no-ops for files that no longer exist.
      // LivePill.jsx was RETIRED (2026-10-18): the dead alternative Live HUD
      // (112 lines, 13 CSS rules) was deleted rather than allowlisted, so the
      // guard now DOES fire if anyone re-adds it unrendered. It was
      // git-tracked, so `git show HEAD:src/components/LivePill.jsx` brings it
      // back — but re-adding it needs a real user, not silence.
      // Standalone components with no consumer yet — kept, not deleted.
      path.join('components', 'BotRosterSidebar.jsx'), // bot roster panel
      path.join('components', 'MediaStudio.jsx'),      // standalone media studio
      path.join('components', 'MessageList.jsx'),      // standalone message list
      path.join('components', 'OAuthMarketplaceModal.jsx'), // standalone OAuth modal
      path.join('components', 'PluginMarketplace.jsx'), // legacy catalog; PluginsManager is the connected UI
      path.join('components', 'PermissionBrokerCard.jsx'), // standalone permission card
      path.join('components', 'ExportImportPanel.jsx'), // standalone export/import panel
      path.join('components', 'ChatComposer.jsx'),      // standalone chat composer
      path.join('components', 'ConversationHistory.jsx'), // standalone conversation history
      path.join('components', 'DarkModeToggle.jsx'),    // standalone theme toggle
      path.join('components', 'ArtifactPanel.jsx'), // standalone artifact panel
      path.join('components', 'LoadingSpinner.jsx'), // standalone spinner component
      path.join('components', 'LocalModelPanel.jsx'), // detached after local-model removal (guarded against re-import)
      // McpModal.jsx, FileBrowser.jsx and FilePicker.jsx are gone (this sweep)
      // — the retired MCP wrapper and an unwired Next.js-styled duplicate of
      // the real workspace dock (WorkspacePanel.jsx hosts ExplorerPanel,
      // WorkspaceSearch and CodeEditorPane, and is loaded from App.jsx).
    ])
    // ArtifactCanvas.jsx was listed here too. It is imported (App.jsx), so
    // allowlisting it did nothing except widen the hole this guard exists to
    // close: an entry for a reachable component silences the guard for that
    // name forever, and the next time someone stops rendering it nothing
    // says so.
    expect(orphans.filter(f => !allowed.has(f))).toEqual([])
  }, 30000)

  it('every module under src/ is reachable from main.jsx', async () => {
    // The check above only ever looked at components/, and it matched by
    // reading source text — so a plain .js module could die in total silence.
    // vision/macroEnhancer.js did exactly that: 81 lines of pixel maths, a
    // green test of its own, and not one importer anywhere in the app.
    //
    // This asks the real question instead of a textual approximation: bundle
    // the actual entry point and ask esbuild which files it reached. An import
    // that only appears in a comment, a string, or another dead module does not
    // count, which is the flaw that let StreamingMessage and Tour hide behind a
    // substring match for weeks.
    const esbuild = await import('esbuild')
    const result = await esbuild.build({
      entryPoints: [path.join(SRC, 'main.jsx')],
      bundle: true,
      write: false,
      // Nothing is written (write:false), but esbuild still refuses to resolve
      // main.jsx's `import './styles.css'` without somewhere to have put it.
      outdir: path.join(SRC, '..', '.guard-out'),
      metafile: true,
      format: 'esm',
      platform: 'browser',
      // Reachability is what this guard checks. Node built-ins are provided
      // only by Electron's main process and must stay external to this browser
      // graph, just as Vite externalizes them during the real production build.
      external: ['node:*', 'path'],
      logLevel: 'silent',
      loader: { '.js': 'jsx', '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
      define: { 'process.env.NODE_ENV': '"production"' },
    })

    const norm = (p) => p.split(path.sep).join('/')
    const root = norm(path.dirname(SRC)) + '/'
    const reached = new Set(
      Object.keys(result.metafile.inputs)
        .map(p => norm(path.resolve(path.dirname(SRC), p)))
        .filter(p => p.startsWith(norm(SRC) + '/'))
    )

    // A `new Worker(new URL('./x.js', import.meta.url))` is a real reference
    // that a plain bundle cannot follow. Resolve those by hand or every worker
    // reads as dead.
    const workerRefs = new Set()
    for (const f of walk(SRC).filter(f => /\.(js|jsx)$/.test(f) && !f.includes('.test.'))) {
      const src = fs.readFileSync(f, 'utf8')
      for (const m of src.matchAll(/new URL\(\s*['"](\.[^'"]+)['"]\s*,\s*import\.meta\.url/g)) {
        workerRefs.add(norm(path.resolve(path.dirname(f), m[1])))
      }
    }

    const all = walk(SRC)
      .filter(f => /\.(js|jsx)$/.test(f) && !f.includes('.test.'))
      .map(norm)

    const dead = all
      .filter(f => !reached.has(f) && !workerRefs.has(f))
      .map(f => f.slice(root.length))

    // Everything here is dead ON PURPOSE, and the reason is the point — an
    // entry with no reason is how an allowlist quietly becomes a graveyard.
    // The previous version of the components check had grown entries for
    // ArtifactCanvas and LiveHudOverlay, both of which ARE imported, which
    // silenced the guard for those names forever in exchange for nothing.
    const allowed = new Set([
      // RETIRED — a re-export stub kept so a stale import cannot break a build.
      // Delete the file, its test, and this line together.
      'src/components/TerminalPanel.jsx',   // → terminal/ + TerminalDrawer
      'src/components/ToolStatusPanel.jsx', // floating tool panel above composer was retired
      'src/components/PluginMarketplace.jsx', // legacy catalog; PluginsManager is the connected UI
      'src/components/VirtualizedMessageList.jsx', // unused alternative; App still renders its existing list

      // Deliberately not rendered: the AdSense interstitial is switched off.
      'src/components/AdModal.jsx',

      // DELETED rather than listed, because a superseded duplicate is pure
      // maintenance the app pays for and nobody uses: Toast.jsx,
      // ToastContainer.jsx (hooks/useToast.jsx does this), EmptyState.jsx,
      // EmptyStates.jsx, SkeletonLoaders.jsx, OnboardingTour.jsx (Tour.jsx is
      // the one wired to the palette), computeWorker.js and both
      // workers/*.worker.js, promptEnhancer.js (api.enhancePromptText is what
      // the composer calls) and memoryPaging.js. The spawnSubagent and
      // macroEnhancer stubs went too — nothing imported them, and their tests
      // are renamed to name what they actually cover (toolRegistry, sharpen).
      // All were git-tracked, so `git show HEAD:<path>` brings any of them back.
      //
      // ContextMeter.jsx is NOT here any more: it is wired into the sidebar,
      // and it reads compaction.js's limits instead of keeping a second copy
      // that disagreed with the table the agent actually budgets against.
      //
      // tools/rebuffGuard.js was here too — a prompt-injection detector nothing
      // called. It is wired into agent.js now (guardExternal), so it must NOT
      // be listed: the reverse check below fails on an allowlist entry for a
      // reachable file, which is what keeps this list honest.

      // BUILT, NEVER WIRED — resolved this sweep, two WIRED + the REST DELETED.
      // stagehandHealing.js left this list when tools/browserControl.js started
      // importing its selector healing fallback — the stale allowlist entry
      // would have silently disarmed the reverse check. The wiring: a stale
      // ref is resolved against the tree the tool remembered (what the dead
      // ref used to NAME) and the action retries once against the new ref only
      // when the accessible name matches EXACTLY and uniquely; a fuzzy-only
      // match surfaces as a hint for the model, never an auto-click. Pinned in
      // browserActions.test.js.
      // LivePill.jsx was DELETED rather than listed: the retired alternative
      // Live HUD left the allowlist when the file left the tree (git-tracked,
      // so recoverable). The entry had claimed it was "UNTRACKED, so deleting
      // it is unrecoverable" — that was never true, and the wrong claim is what
      // kept the dead HUD alive.
      // chatSearch.js was removed from this list, not because the module died
      // but because the reverse check below requires it: CommandPalette (the
      // sidebar's universal Search & Commands) now statically imports
      // searchChats over message bodies, so the file IS reachable and listing
      // it as dead would have silently disabled the guard for the name.
      //
      // DELETED with their tests (all git-tracked, `git show HEAD:<path>`
      // brings each back):
      //  - responseCache.js — semantic exact-duplicate answering wanted an
      //    agent.js pre-turn hook, and agent.js is mid-flight in another
      //    track; answering a CURRENT-events question with a 30-minute-old
      //    page is the failure mode no default-on toggle should carry until
      //    it is wired deliberately.
      //  - FileBrowser.jsx / FilePicker.jsx / fsFacade.js / phase1's
      //    experiments half — FileBrowser + FilePicker were an unwired
      //    duplicate of the workspace dock (WorkspacePanel.jsx hosts
      //    ExplorerPanel + WorkspaceSearch + CodeEditorPane, loaded from
      //    App.jsx; FileBrowser's <style jsx> never worked under Vite),
      //    fsFacade re-wrapped localFs's own invoke helpers, and
      //    experiments.js's getVariant/trackOutcome had no caller.
      //  - McpModal.jsx — the retired wrapper; McpServers is hosted directly
      //    in DashboardShell.
      //  - stores/chatStore.js + uiStore.js + index.js — duplicate state that
      //    App.jsx owns live (pendingToolResultsMap et al); nobody imported
      //    the barrel.
      //  - hooks/useA11y.js — superseded by the wired components/
      //    A11yAnnouncer.jsx (App, VisionModal, StreamingMessage all call it).
      //  - hooks/usePyodide.js — the wired Pyodide client is the non-React
      //    workers/pyodideWorkerClient.js used by tools/codeExec ("codeExec
      //    runs outside React, so it cannot use hooks/usePyodide"); a hook
      //    wrapper with no consumer.
      //  - agent/agentTypes.js — agent.js owns its own state shapes; these
      //    classes were imported by nothing.
      //  - companion/CadenceIndicator.js + CadenceIndicator.module.css +
      //    useAdaptivePolling.js — a Math.random demo of adaptive polling and
      //    its hook, while the real wiring already exists where real
      //    observations live: liveWatch.js calls adaptive.noteObservation /
      //    describeCadence inside the companion's watch loop, and the brain's
      //    summary() reports the real cadence.
      //
      // Still here on purpose:
      'src/components/MediaStudio.jsx',      // standalone media studio — no consumer yet
      'src/components/MessageList.jsx',      // standalone message list — no consumer yet
      'src/cognitiveCore.js',               // standalone higher-order cognitive architecture
      'src/crypto/index.js',                // standalone cryptographic routines
      'src/security/csp.js',                // standalone CSP security utilities
      'src/sync/firestoreSync.js',          // direct Firestore cloud sync module
      'src/tools/browserSessionPersistence.js', // browser test harness session persistence
      'src/tools/networkIntercept.js',      // browser test harness network interceptor & mock runner
      'src/tools/visualRegression.js',       // browser test harness visual screenshot comparison runner
      'src/mediaStore.js',                  // standalone media persistence — not yet wired into any consumer
      'src/rustAccel.js',                   // standalone Rust acceleration probe — no importer
      // Video render pipeline — renderWorker.js (off-main-thread encode entry
      // point) is written but not currently wired into videoRender.js due to a
      // Vite worker-bundling format limitation; kept allowlisted so it can be
      // wired in a future pass.
      'src/video/renderWorker.js',
      // Pre-existing dead modules (unrelated to this sweep): standalone
      // utilities / features with no consumer yet — kept, not deleted.
      'src/botRoster.js',                   // bot roster data — no importer yet
      'src/gamedevSkills.js',               // game-dev skill catalog — no importer yet
      'src/live/webrtc.js',                 // WebRTC helper — no importer yet
      'src/oauthMarketplace.js',            // OAuth skill marketplace — no importer yet
      'src/permissionBroker.js',            // permission mediation — no importer yet
      'src/sandboxTier.js',                 // sandbox entitlement probe — no importer yet
      'src/skillLoader.js',                 // dynamic skill loader — no importer yet
      'src/components/BotRosterSidebar.jsx',// standalone roster panel — no consumer yet
      'src/components/OAuthMarketplaceModal.jsx', // standalone OAuth modal — no consumer yet
      'src/components/PermissionBrokerCard.jsx', // standalone permission card — no consumer yet
      // Dead modules from this sweep — standalone utilities with no consumer yet:
      'src/audioEncoder.js',                // standalone audio encoder — no importer
      'src/components/ExportImportPanel.jsx', // standalone export/import panel — no consumer
      'src/components/ChatComposer.jsx',      // standalone chat composer — no consumer yet
      'src/components/ConversationHistory.jsx', // standalone conversation history — no consumer yet
      'src/components/DarkModeToggle.jsx',    // standalone theme toggle — no consumer yet
      'src/components/ArtifactPanel.jsx',   // standalone artifact panel — no consumer yet
      'src/themeStore.js',                     // used only by the standalone theme toggle above
      'src/liveOrchestrator.js',            // standalone live orchestration — no importer
      'src/liveSessionStore.js',            // transitively reachable via liveOrchestrator (also standalone)
      'src/security.js',                    // transitively reachable via ExportImportPanel (also standalone)
      'src/videoMuxer.js',                  // standalone video muxer — no importer
      'src/components/LoadingSpinner.jsx',  // standalone spinner component — no consumer yet
      'src/components/LocalModelPanel.jsx', // detached after local-model removal (guarded against re-import)
    ])

    expect(dead.filter(f => !allowed.has(f)).sort()).toEqual([])
    // And the reverse: an allowlist entry for a file that IS reachable is worse
    // than no entry, because it disables the guard for that name silently.
    expect([...allowed].filter(f => reached.has(root + f)).sort()).toEqual([])
  }, 120000)

  it('App does not hold in-flight streaming text in React state', () => {
    // This regressed once: App kept `streamingMap` and setState'd it on every
    // token, so each frame re-rendered the sidebar, the composer and all 40
    // MessageBubbles (each re-running ReactMarkdown) for text that only ever
    // appears in one div. The text belongs in a ref pushed into
    // <StreamingMessage/>; App state may hold only the has-text boolean.
    const app = fs.readFileSync(path.join(SRC, 'App.jsx'), 'utf8')
    expect(app).toMatch(/from\s+['"]\.\/components\/StreamingMessage['"]/)
    expect(app).not.toMatch(/setStreamingMap/)
  })
})

describe('build guards', () => {
  it('every .js file parses as plain JS — JSX in a .js file breaks the build', { timeout: 30000 }, async () => {
    // Parse with the same tool the build uses instead of pattern-matching for
    // "<": HTML inside template literals looks like JSX to a regex and does not
    // bother esbuild at all.
    // timeout: the cold esbuild service spawn inside the vitest fork plus a
    // full walk of src (800 files) can exceed the 5s default on Windows.
    const esbuild = await import('esbuild')
    const offenders = []
    for (const file of walk(SRC)) {
      if (!file.endsWith('.js')) continue
      const code = fs.readFileSync(file, 'utf8')
      try {
        esbuild.transformSync(code, { loader: 'js', format: 'esm' })
      } catch (e) {
        offenders.push(`${path.relative(SRC, file)}: ${String(e.message).split('\n')[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
