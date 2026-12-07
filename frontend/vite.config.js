import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const ALLOWED_DEV_PROXY_HOSTS = new Set([
  'api.openai.com', 'api.groq.com', 'openrouter.ai', 'generativelanguage.googleapis.com',
  'api.anthropic.com', 'api.elevenlabs.io', 'api.github.com', 'raw.githubusercontent.com',
  'integrate.api.nvidia.com', 'api.kite.trade', 'kite.zerodha.com', 'localhost', '127.0.0.1',
])

// Dev-only LLM proxy — forwards requests to non-CORS providers (NVIDIA etc.)
function llmProxyPlugin() {
  const proxyHandler = (req, res, next) => {
    // CORS preflight — must be handled first
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '86400',
      })
      res.end()
      return
    }

    const targetUrl = req.headers['x-target-url']
    if (!targetUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify({ error: 'Missing X-Target-URL header' }))
      return
    }

    let parsedTarget
    try {
      parsedTarget = new URL(String(targetUrl))
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify({ error: 'Invalid X-Target-URL header' }))
      return
    }
    const isLocalHost = parsedTarget.hostname === 'localhost' || parsedTarget.hostname === '127.0.0.1'
    if (!ALLOWED_DEV_PROXY_HOSTS.has(parsedTarget.hostname) || (!isLocalHost && parsedTarget.protocol !== 'https:')) {
      res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
      res.end(JSON.stringify({ error: `Target host not allowed: ${parsedTarget.hostname}` }))
      return
    }

    const skip = new Set(['host', 'connection', 'x-target-url'])
    const headers = {}
    for (const [k, v] of Object.entries(req.headers)) {
      if (!skip.has(k.toLowerCase()) && typeof v === 'string') headers[k] = v
    }

    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', async () => {
      const upstreamTimeout = AbortSignal.timeout(120_000)
      let clientGone = false
      res.on('close', () => { clientGone = true })
      try {
        const body = Buffer.concat(chunks)
        const isBodyless = req.method === 'GET' || req.method === 'HEAD'
        const resp = await fetch(targetUrl, {
          method: req.method || 'POST',
          headers,
          body: isBodyless || body.length === 0 ? undefined : body,
          signal: upstreamTimeout,
        })

        res.writeHead(resp.status, {
          'Content-Type': resp.headers.get('content-type') || 'application/json',
          'Access-Control-Allow-Origin': '*',
        })

        if (resp.body) {
          const reader = resp.body.getReader()
          while (true) {
            const { done, value } = await reader.read()
            if (done) { res.end(); return }
            if (clientGone) { resp.body.cancel().catch(() => {}); return }
            if (!res.write(value)) {
              await new Promise(resolve => res.once('drain', resolve))
            }
          }
        } else {
          res.end(await resp.text())
        }
      } catch (e) {
        if (!res.headersSent && !clientGone) {
          res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
          res.end(JSON.stringify({ error: e.message }))
        } else {
          try { res.end() } catch {}
        }
      }
    })
  }

  return {
    name: 'llm-proxy',
    configureServer(server) {
      server.middlewares.use('/api/llm-proxy', proxyHandler)
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/llm-proxy', proxyHandler)
    },
  }
}

// CSP headers for dev server (matches electron/security.cjs)
const CSP = `default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://esm.run https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://*.google.com https://*.gstatic.com https://apis.google.com; worker-src 'self' blob:; connect-src 'self' https: wss: blob: data: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*; img-src 'self' data: blob: https:; media-src 'self' blob: data: https:; font-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self';`;

function cspPlugin() {
  return {
    name: 'csp-headers',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader('Content-Security-Policy', CSP)
        next()
      })
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader('Content-Security-Policy', CSP)
        next()
      })
    },
  }
}

export default defineConfig({
  plugins: [
    react(),
    llmProxyPlugin(),
    cspPlugin(),
  ],
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version || 'dev'),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  esbuild: {
    legalComments: 'none',
  },
  clearScreen: false,
  server: {
    port: 5173,
    host: true,
    strictPort: true,
    hmr: {
      clientPort: 5173,
      overlay: false,
    },
    watch: {
      usePolling: false,
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    assetsInlineLimit: 4096,
    chunkSizeWarningLimit: 900,
    minify: 'terser',
    terserOptions: {
      compress: {
        drop_console: true,
        drop_debugger: true,
        pure_funcs: ['console.log', 'console.info', 'console.debug', 'console.warn'],
        passes: 3,
      },
      mangle: {
        safari10: true,
      },
      output: {
        comments: false,
        ascii_only: true,
      },
    },
    reportCompressedSize: false,
    rollupOptions: {
      cache: false,
      output: {
        manualChunks(id) {
          // Heavy internal modules — split into dedicated chunks
          if (id.includes('/src/agent.js')) return 'agent-core'
          if (id.includes('/src/api.js')) return 'api-core'
          if (id.includes('/src/tools/index.js')) return 'tools-registry'
          if (id.includes('/src/llm.js')) return 'llm-core'
          if (id.includes('/src/tools/localFs.js')) return 'fs-tools'
          if (id.includes('/src/tools/devTools.js')) return 'dev-tools'
          if (id.includes('/src/tools/terminalRun.js')) return 'terminal-tools'
          if (id.includes('/src/tools/codeExec.js')) return 'code-exec'
          if (id.includes('/src/tools/webSearch.js')) return 'search-tools'
          if (id.includes('/src/tools/documents.js')) return 'doc-tools'
          if (id.includes('/src/tools/browserControl.js')) return 'browser-tools'
          if (id.includes('/src/live/cascade.js')) return 'live-cascade'
          if (id.includes('/src/live/session.js')) return 'live-session'
          if (id.includes('/src/vision/source.js')) return 'vision-core'
          if (id.includes('/src/db.js')) return 'db-core'
          if (id.includes('/src/mcp.js')) return 'mcp-core'
          if (id.includes('/src/agents.js')) return 'agents-core'
          if (id.includes('/src/autonomousAgent.js')) return 'autonomous-agent'
          if (id.includes('/src/tools/spawnAgents.js')) return 'spawn-agents'
          if (id.includes('/src/tools/agentSwarmTool.js')) return 'agent-swarm'
          if (id.includes('/src/tools/subAgentRunner.js')) return 'sub-agent-runner'
          if (id.includes('/src/tools/localIndexEngine.js')) return 'local-index'
          if (id.includes('/src/tools/videoRender.js')) return 'video-render'
          if (id.includes('/src/tools/docGenerator.js')) return 'doc-generator'
          // Sprint 2 Performance & Trust: heavy engines stay out of first paint.
          // codeExec runs in /worker-pyodide.js (main thread holds no Pyodide);
          // ocr/vision, video draw/encode/speech and the heavy worker clients
          // load only on first use via dynamic import().
          if (id.includes('/src/tools/ocr.js')) return 'ocr-tools'
          if (id.includes('/src/vision/')) return 'vision-pipeline'
          if (id.includes('/src/video/')) return 'video-pipeline'
          if (id.includes('/src/workers/')) return 'heavy-workers'
          if (id.includes('/src/tools/manimEngine.js')) return 'manim-engine'
          if (id.includes('/src/trading/') || id.includes('/src/tools/zerodhaTrade.js')) return 'trading-core'
          if (id.includes('/src/companion/')) return 'companion-core'

          // Node modules — vendor chunks
          if (id.includes('node_modules')) {
            // Charts and diagrams load on demand from visualization cards;
            // keep their renderer code out of the eager shared vendor bundle.
            if (id.includes('/node_modules/recharts/') || id.includes('/node_modules/mermaid/') || id.includes('/node_modules/@mermaid-js/')) return 'vendor-visualization'
            if (id.includes('/node_modules/idb/')) return 'vendor-indexeddb'
            if (id.includes('firebase')) return 'vendor-firebase'
            if (id.includes('pdfjs') || id.includes('jspdf')) return 'vendor-pdf'
            if (id.includes('html2canvas')) return 'vendor-canvas'
            if (id.includes('lucide-react')) return 'vendor-icons'
            if (id.includes('react-markdown') || id.includes('remark') || id.includes('rehype')) return 'vendor-markdown'
            if (id.includes('three') || id.includes('@react-three')) return 'vendor-three'
            if (id.includes('chart.js') || id.includes('chartjs')) return 'vendor-chart'
            if (id.includes('date-fns') || id.includes('dayjs')) return 'vendor-date'
            if (id.includes('zustand') || id.includes('jotai') || id.includes('redux')) return 'vendor-state'
            if (id.includes('react-syntax-highlighter') || id.includes('prismjs') || id.includes('refractor')) return undefined
            if (/[\\/]node_modules[\\/](?:react|react-dom|scheduler|use-sync-external-store)[\\/]/.test(id)) return 'vendor-react'
            if (id.includes('dexie')) return 'vendor-dexie'
            // Keep heavy code editor and syntax highlighter as async chunks
            if (id.includes('@codemirror') || id.includes('@lezer')) return 'vendor-codemirror'
            if (id.includes('webtorrent')) return 'vendor-webtorrent'
            if (id.includes('xlsx')) return 'vendor-xlsx'
            if (id.includes('epubjs')) return 'vendor-epubjs'
            if (id.includes('pdf-lib') || id.includes('pdf-parse')) return 'vendor-pdf-lib'
            if (id.includes('jszip')) return 'vendor-jszip'
            if (id.includes('zod')) return 'vendor-zod'
            if (id.includes('node-pty')) return 'vendor-pty'
            return undefined
          }
        },
      },
    },
  },
})
