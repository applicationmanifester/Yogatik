import React, { useState, useCallback, lazy, Suspense } from 'react'
import { Copy, Check, Eye, Play, Terminal, X, Pencil, FileDown, GitCommit } from 'lucide-react'
import { retryImport } from '../pwa'
import { DiffReviewModal } from './DiffReviewModal'
import { ChartRenderer, DiagramRenderer, DataTableRenderer, MathRenderer } from './visualization'

/**
 * Prism + its theme are ~600KB (225KB gzipped) and most conversations never
 * contain a code block, so they must not be in the first paint on a phone.
 * Until the chunk lands the code shows as plain monospace — readable, copyable,
 * never a blank gap.
 */
const PRE = {
  margin: 0, padding: 12, background: '#1e1e2e', color: '#cdd6f4',
  fontFamily: 'monospace', fontSize: 13, overflowX: 'auto', whiteSpace: 'pre',
}
const Highlighted = lazy(retryImport(async () => {
  const [{ default: SyntaxHighlighter }, { oneDark }] = await Promise.all([
    import('react-syntax-highlighter/dist/esm/prism-async'),
    import('react-syntax-highlighter/dist/esm/styles/prism'),
  ])
  return {
    default: ({ language, children }) => (
      <SyntaxHighlighter style={oneDark} language={language} PreTag="div"
        showLineNumbers={String(children).includes('\n')}
        lineNumberStyle={{ minWidth: '2.25em', paddingRight: '1em', color: 'var(--text-muted, #7f849c)', userSelect: 'none' }}
        customStyle={{ margin: 0, borderRadius: 0 }}>
        {children}
      </SyntaxHighlighter>
    ),
  }
}))

export function CodeBlock({ children, className, onOpenArtifact }) {
  const [copied, setCopied] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [execResult, setExecResult] = useState(null)
  const [isEditing, setIsEditing] = useState(false)
  const [showDiffModal, setShowDiffModal] = useState(false)

  const rawLang = className?.replace('language-', '')?.toLowerCase()
  const lang = rawLang || 'text'
  const initialCode = String(children).replace(/\n$/, '')
  const [code, setCode] = useState(initialCode)

  React.useEffect(() => {
    if (!isEditing) {
      setCode(String(children).replace(/\n$/, ''))
    }
  }, [children, isEditing])

  const copy = () => {
    navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const isMermaid = rawLang === 'mermaid' || (!rawLang && (code.startsWith('graph ') || code.startsWith('flowchart ') || code.startsWith('sequenceDiagram') || code.startsWith('classDiagram') || code.startsWith('erDiagram')))
  const isPreviewable = Boolean(rawLang && ['html', 'svg', 'xml', 'javascript', 'jsx', 'css'].includes(rawLang))
  const isExecutable = Boolean(rawLang && ['javascript', 'js', 'json', 'html', 'python', 'py', 'sh', 'bash', 'zsh', 'shell', 'powershell', 'cmd'].includes(rawLang) && (code.includes('\n') || code.length > 5))
  const isCsv = rawLang === 'csv' || (code.includes(',') && code.includes('\n') && code.split('\n')[0].includes(','))
  const isPpt = rawLang === 'pptx' || rawLang === 'ppt' || code.includes('.pptx') || code.includes('# Slide 1') || code.includes('Slide 1:')

  // Visualization detection
  const isChart = rawLang === 'chart' || rawLang === 'graph' || rawLang === 'plot' || (!rawLang && code.trim().startsWith('{') && code.includes('chart_type'))
  const isDiagramViz = rawLang === 'diagram' || rawLang === 'mermaid'
  const isDataTableViz = rawLang === 'csv' || rawLang === 'tsv' || rawLang === 'data' || rawLang === 'table'
  const isMath = rawLang === 'math' || rawLang === 'latex' || rawLang === 'katex' || rawLang === 'formula'

  // Parse CSV/TSV into rows
  const parseDelimited = useCallback((text, delim) => {
    const lines = text.trim().split('\n')
    if (lines.length < 2) return []
    const headers = lines[0].split(delim).map(h => h.trim())
    return lines.slice(1).filter(l => l.trim()).map(line => {
      const values = line.split(delim).map(v => v.trim())
      const row = {}
      headers.forEach((h, i) => {
        const v = values[i]
        row[h] = !isNaN(Number(v)) && v !== '' ? Number(v) : v
      })
      return row
    })
  }, [])

  const handleDownloadMermaid = async () => {
    try {
      const { diagramTool } = await import('../tools/diagram')
      const res = await diagramTool.execute({ code })
      if (res.success && res.svg) {
        const blob = new Blob([res.svg], { type: 'image/svg+xml;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `diagram_${Date.now().toString(36)}.svg`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        return
      }
    } catch {}
    // Fallback: save code
    handleDownloadFile()
  }

  const handleDownloadPpt = async () => {
    try {
      const { exportPptx } = await import('../tools/independentTools')
      await exportPptx(code, 'presentation.pptx', true)
    } catch {
      // Fallback
      const blob = new Blob([code], { type: 'text/plain' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'presentation.txt'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    }
  }

  const handleDownloadCsv = () => {
    const blob = new Blob([code], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'spreadsheet_data.csv'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const handleDownloadFile = () => {
    const extMap = { javascript: 'js', python: 'py', json: 'json', html: 'html', css: 'css', markdown: 'md', sql: 'sql', sh: 'sh', bash: 'sh', powershell: 'ps1', cmd: 'bat' }
    const ext = extMap[lang] || lang || 'txt'
    const blob = new Blob([code], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `code_${Date.now().toString(36)}.${ext}`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const handleOpenArtifact = () => {
    if (onOpenArtifact) {
      onOpenArtifact({ title: `${lang.toUpperCase()} Snippet`, language: lang, code })
    }
  }

  const handleRunCode = async () => {
    setExecuting(true)
    setExecResult(null)
    try {
      const lowerLang = lang.toLowerCase()
      if (['bash', 'sh', 'zsh', 'shell', 'powershell', 'cmd'].includes(lowerLang)) {
        if (window?.electron?.exec) {
          try {
            const res = await window.electron.exec(code)
            setExecResult({ output: res?.stdout || res?.output || (res?.exitCode === 0 ? 'Command executed successfully.' : `Exit code: ${res?.exitCode}`) })
          } catch (e) {
            setExecResult({ error: `Terminal Execution Error: ${e.message}` })
          }
        } else {
          setExecResult({ output: `[Browser Sandbox Emulation]\n$ ${code.trim().split('\n').join('\n$ ')}\n\n(Install desktop app or enable terminal bridge for direct OS execution)` })
        }
      } else if (['javascript', 'js', 'json'].includes(lowerLang)) {
        const { jsExecTool } = await import('../tools/jsExec')
        const res = await jsExecTool.execute({ code })
        const logs = Array.isArray(res.logs) ? [...res.logs] : []
        if (res.error) logs.push(`Runtime Error: ${res.error}`)
        let finalOut = logs.join('\n')
        if (res.value !== undefined) {
          finalOut += (finalOut ? '\n\nReturned value: ' : 'Returned value: ') + (typeof res.value === 'object' ? JSON.stringify(res.value, null, 2) : String(res.value))
        }
        setExecResult({ output: finalOut || '(Code executed cleanly with 0 console logs)' })
      } else if (['python', 'py'].includes(lowerLang)) {
        // Transpile simple Python statements (print, math, loops) and run in sandboxed Web Worker
        const jsCode = code
          .replace(/print\((.*?)\)/g, 'console.log($1)')
          .replace(/True/g, 'true')
          .replace(/False/g, 'false')
          .replace(/None/g, 'null')
          .replace(/for (\w+) in range\((\d+)\):/g, 'for (let $1 = 0; $1 < $2; $1++) {')
          .replace(/#.*/g, '')

        const { jsExecTool } = await import('../tools/jsExec')
        const res = await jsExecTool.execute({ code: jsCode })
        const logs = Array.isArray(res.logs) ? res.logs : []
        if (res.error) {
          setExecResult({ output: `Python Evaluator output:\n${logs.join('\n')}\n(Syntax/Runtime: ${res.error})` })
        } else {
          setExecResult({ output: logs.join('\n') || '(Python code executed cleanly)' })
        }
      } else if (['html', 'xml', 'svg'].includes(lowerLang)) {
        if (onOpenArtifact) {
          onOpenArtifact({ title: 'HTML Live Sandbox', language: lang, code })
        }
        setExecResult({ output: 'Rendered inside the interactive Canvas Preview panel.' })
      } else {
        setExecResult({ output: `Ran ${lang} code block.` })
      }
    } catch (err) {
      setExecResult({ error: err.message || String(err) })
    } finally {
      setExecuting(false)
    }
  }

  return (
    <div className="code-block-container" style={{ margin: '12px 0', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border-color, rgba(255,255,255,0.1))' }}>
      <div className="code-block-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-tertiary, #1e1e2e)', padding: '6px 12px' }}>
        <span className="code-lang-badge" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-secondary, #a6adc8)' }}>{lang}</span>
        <div className="code-block-actions" style={{ display: 'flex', gap: 6 }}>
          <button
            className="code-block-btn"
            onClick={() => setIsEditing(v => !v)}
            title="Edit code before running"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: isEditing ? 'var(--accent-color, #ff6b35)' : 'rgba(255,255,255,0.08)', color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
          >
            <Pencil size={11} /> {isEditing ? 'Editing' : 'Edit'}
          </button>
          {isExecutable && (
            <button
              className="code-block-btn"
              onClick={handleRunCode}
              disabled={executing}
              title="Execute code live in browser" aria-label="Run this code"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--accent-color, #ff6b35)', color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
            >
              <Play size={11} /> {executing ? 'Running…' : 'Run Code'}
            </button>
          )}
          {isPpt && (
            <button
              className="code-block-btn"
              onClick={handleDownloadPpt}
              title="Download PowerPoint Presentation (.pptx)"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'linear-gradient(135deg, #ff6b35, #ff8c42)', color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
            >
              <FileDown size={11} /> Download .pptx
            </button>
          )}
          {isCsv && (
            <button
              className="code-block-btn"
              onClick={handleDownloadCsv}
              title="Download CSV Spreadsheet"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--accent-color, #ff6b35)', color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
            >
              <FileDown size={11} /> Download CSV
            </button>
          )}
          {isMermaid && (
            <button
              className="code-block-btn"
              onClick={handleDownloadMermaid}
              title="Download Mermaid Diagram as SVG"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'linear-gradient(135deg, #0284c7, #38bdf8)', color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
            >
              <FileDown size={11} /> Download SVG
            </button>
          )}
          {!isPpt && !isCsv && !isMermaid && !isChart && !isDiagramViz && !isDataTableViz && !isMath && code.length > 5 && (
            <button
              className="code-block-btn"
              onClick={handleDownloadFile}
              title={`Download as .${lang || 'txt'} file`}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'rgba(255,255,255,0.08)', color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
            >
              <FileDown size={11} /> Download
            </button>
          )}
          {code.length > 5 && (
            <button
              className="code-block-btn"
              onClick={() => setShowDiffModal(true)}
              title="Review visual diff against original or file"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'rgba(56, 189, 248, 0.1)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: 4, padding: '3px 8px', fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
            >
              <GitCommit size={11} /> Diff
            </button>
          )}
          {onOpenArtifact && (
            <button className="code-block-btn" onClick={handleOpenArtifact} title="Open in Canvas Artifact sandbox">
              <Eye size={11} /> {isPreviewable ? 'Preview' : 'Artifact'}
            </button>
          )}
          <button className="code-block-btn" onClick={copy} title="Copy code" aria-label="Copy code">
            {copied ? <><Check size={11} /> Copied</> : <><Copy size={11} /> Copy</>}
          </button>
        </div>
      </div>
      {isEditing ? (
        <textarea
          aria-label="Edit code"
          value={code}
          onChange={e => setCode(e.target.value)}
          style={{ width: '100%', minHeight: 120, padding: 12, background: '#181825', color: '#cdd6f4', fontFamily: 'monospace', fontSize: 13, border: 'none', outline: 'none', resize: 'vertical' }}
        />
      ) : (
        <>
          {isChart && (
            <div className="viz-block chart-block">
              <ChartRenderer
                data={parseDelimited(code, ',')}
                chartType="auto"
                title={`${lang?.toUpperCase() || 'Chart'} Output`}
              />
            </div>
          )}
          {isDiagramViz && (
            <div className="viz-block diagram-block">
              <DiagramRenderer code={code} theme="default" />
            </div>
          )}
          {isDataTableViz && (
            <div className="viz-block table-block">
              <DataTableRenderer data={parseDelimited(code, ',')} title="CSV Data Table" />
            </div>
          )}
          {isMath && (
            <div className="viz-block math-block">
              <MathRenderer expression={code} />
            </div>
          )}
          {!isChart && !isDiagramViz && !isDataTableViz && !isMath && (
            <Suspense fallback={<pre style={PRE}>{code}</pre>}>
              <Highlighted language={lang}>{code}</Highlighted>
            </Suspense>
          )}
        </>
      )}
      {execResult && (
        <div className="code-exec-output" style={{ background: '#11111b', borderTop: '1px solid rgba(255,255,255,0.1)', padding: 10, fontSize: 12, fontFamily: 'monospace' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, color: '#cdd6f4', fontWeight: 600 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Terminal size={12} /> Execution Output</span>
            <button onClick={() => setExecResult(null)} style={{ background: 'none', border: 'none', color: '#a6adc8', cursor: 'pointer' }}><X size={12} /></button>
          </div>
          {execResult.output && (
            <pre style={{ margin: 0, whiteSpace: 'pre-wrap', color: '#a6e3a1' }}>{execResult.output}</pre>
          )}
          {execResult.error && (
            <pre style={{ margin: 0, whiteSpace: 'pre-wrap', color: '#f38ba8' }}>{execResult.error}</pre>
          )}
        </div>
      )}
      {showDiffModal && (
        <DiffReviewModal
          isOpen={showDiffModal}
          filePath={(() => {
            const match = code.match(/(?:\/\/|#|\/\*)\s*(?:filepath|file):\s*([^\r\n*]+)/i)
            return match ? match[1].trim() : `${lang.toUpperCase()} Snippet`
          })()}
          originalCode={initialCode}
          modifiedCode={code}
          onClose={() => setShowDiffModal(false)}
          onAccept={(updatedCode) => {
            setCode(updatedCode)
          }}
        />
      )}
    </div>
  )
}
