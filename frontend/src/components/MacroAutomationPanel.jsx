/**
 * MacroAutomationPanel — Macro management and execution UI for Yogatik.
 *
 * Features:
 *  - List, create, and delete macros
 *  - Execute macros step-by-step against real desktop control tools
 *  - Live step logs showing tool calls, inputs, outputs, and status
 *  - Real-time screen inspection support inside each macro run
 *  - Pre-built example macros bundled with the app
 *
 * Wires to: backend/routes/automation.js (POST /v1/automation/macros, GET, DELETE, POST /execute)
 * Base URL: http://localhost:3001 (configurable via VITE_YOGATIK_API_URL env)
 */

import React, { useState, useEffect, useCallback } from 'react';

const API_BASE = import.meta.env.VITE_YOGATIK_API_URL || import.meta.env.VITE_YOGAKIT_API_URL || 'http://localhost:3001';

function stepLabel(step) {
  const typeLabels = {
    terminal_run: 'Terminal Command',
    computer_control: 'Computer Control',
    screen_inspect: 'Screen Inspection',
    browser_control: 'Browser Control',
    desktop_action: 'Desktop Action',
  };
  return typeLabels[step.type] || step.type || 'Unknown Step';
}

function stepInputSummary(step) {
  switch (step.type) {
    case 'terminal_run':
      return `> ${step.command || ''}`;
    case 'computer_control':
      return `${step.action || ''}${step.x != null || step.y != null ? ` at (${step.x ?? 0},${step.y ?? 0})` : ''}${step.text ? ` text="${step.text}"` : ''}${step.keys ? ` keys="${step.keys}"` : ''}`;
    case 'screen_inspect':
      return `OCR: ${step.includeOcr ? 'on' : 'off'}`;
    case 'browser_control':
      return `${step.action || ''} ${step.url || ''} ${step.selector || ''}`.trim();
    case 'desktop_action':
      return `${step.action || ''}${step.keys ? ` keys="${step.keys}"` : ''}${step.text ? ` text="${step.text}"` : ''}`;
    default:
      return JSON.stringify(step);
  }
}

export default function MacroAutomationPanel({ onClose, authToken }) {
  const [macros, setMacros] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selectedMacroId, setSelectedMacroId] = useState(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [executionLogs, setExecutionLogs] = useState([]);
  const [currentExecutionId, setCurrentExecutionId] = useState(null);
  const [newMacro, setNewMacro] = useState({ name: '', description: '', steps: [] });
  const [stepDraft, setStepDraft] = useState({ type: 'terminal_run', command: '' });

  const getApiHeaders = useCallback(() => {
    const token = authToken || (typeof localStorage !== 'undefined' ? localStorage.getItem('yogatik_api_token') : '');
    return {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  }, [authToken]);

  const loadMacros = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/v1/automation/macros`, { headers: getApiHeaders() });
      if (!res.ok) throw new Error(`Failed to load macros: ${res.status}`);
      const data = await res.json();
      setMacros(Array.isArray(data.macros) ? data.macros : []);
    } catch (err) {
      setError(err.message);
      setMacros([]);
    } finally {
      setIsLoading(false);
    }
  }, [getApiHeaders]);

  useEffect(() => {
    loadMacros();
  }, [loadMacros]);

  const getMacro = useCallback((id) => macros.find((m) => m.id === id), [macros]);

  const createMacro = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/v1/automation/macros`, {
        method: 'POST',
        headers: getApiHeaders(),
        body: JSON.stringify({
          name: newMacro.name.trim(),
          description: newMacro.description.trim(),
          steps: newMacro.steps,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Failed to create macro: ${res.status}`);
      }
      const data = await res.json();
      const created = data?.macro || data;
      if (created?.id) setMacros((prev) => [...prev, created]);
      setNewMacro({ name: '', description: '', steps: [] });
      setStepDraft({ type: 'terminal_run', command: '' });
    } catch (err) {
      setError(err.message);
    }
  };

  const deleteMacro = async (id) => {
    if (!window.confirm('Delete this macro? This cannot be undone.')) return;
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/v1/automation/macros/${id}`, {
        method: 'DELETE',
        headers: getApiHeaders(),
      });
      if (!res.ok) throw new Error(`Failed to delete macro: ${res.status}`);
      setMacros((prev) => prev.filter((m) => m.id !== id));
      if (selectedMacroId === id) setSelectedMacroId(null);
    } catch (err) {
      setError(err.message);
    }
  };

  const executeMacro = async (macroId) => {
    setIsExecuting(true);
    setExecutionLogs([]);
    setCurrentExecutionId(null);
    setError(null);
    try {
      const res = await fetch(`${API_BASE}/v1/automation/macros/${macroId}/execute`, {
        method: 'POST',
        headers: getApiHeaders(),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Execution failed: ${res.status}`);
      }
      const data = await res.json();
      setCurrentExecutionId(data.executionId || null);
      setExecutionLogs(Array.isArray(data.logs) ? data.logs : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsExecuting(false);
    }
  };

  const addStep = () => {
    const step = { ...stepDraft };
    if (!step.id) step.id = `step-${Date.now()}`;
    setNewMacro((prev) => ({ ...prev, steps: [...prev.steps, step] }));
    setStepDraft({ type: 'terminal_run', command: '' });
  };

  const updateStepDraft = (field, value) => {
    setStepDraft((prev) => ({ ...prev, [field]: value }));
  };

  const removeStep = (index) => {
    setNewMacro((prev) => ({
      ...prev,
      steps: prev.steps.filter((_, i) => i !== index),
    }));
  };

  const selectedMacro = getMacro(selectedMacroId);

  const exportMacro = (macro) => {
    const blob = new Blob([JSON.stringify(macro, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${macro.name.replace(/\s+/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileImport = (file) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (data.name && Array.isArray(data.steps)) {
          setNewMacro({
            name: data.name,
            description: data.description || '',
            steps: data.steps.map((s, i) => ({ ...s, id: s.id || `step-import-${i}` })),
          });
        } else {
          setError('Invalid macro file: missing name or steps array.');
        }
      } catch (err) {
        setError(err?.message || 'Failed to parse macro file.');
      }
    };
    reader.readAsText(file);
  };

  const stepDefaultByType = {
    terminal_run: { type: 'terminal_run', command: '' },
    computer_control: { type: 'computer_control', action: 'click', x: '', y: '' },
    screen_inspect: { type: 'screen_inspect', includeOcr: true },
    browser_control: { type: 'browser_control', action: 'navigate', url: '' },
    desktop_action: { type: 'desktop_action', action: 'hotkey', keys: '' },
  };

  const switchStepType = (type) => {
    setStepDraft(stepDefaultByType[type] || stepDefaultByType.terminal_run);
  };

  const statusCardClass = (status) => {
    switch (status) {
      case 'success': return 'bg-green-50 border-green-200';
      case 'failed': return 'bg-red-50 border-red-200';
      default: return 'bg-blue-50 border-blue-200';
    }
  };

  const statusTextClass = (status) => {
    switch (status) {
      case 'success': return 'text-green-700 font-bold';
      case 'failed': return 'text-red-700 font-bold';
      default: return 'text-blue-700 font-bold';
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white text-slate-900">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50 shrink-0">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <svg className="w-5 h-5 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
            </svg>
            Macro Automation
          </h2>
          <p className="text-sm text-slate-500 mt-1">
            Record and run desktop control macros — terminal, computer control, browser, and desktop actions.
          </p>
        </div>
        <button
          onClick={onClose}
          className="px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 rounded-md transition"
        >
          Close
        </button>
      </div>

      {/* Error banner */}
      {error && (
        <div className="px-6 py-3 bg-red-50 border border-red-100 text-red-800 text-sm rounded-b-md">
          {error}
        </div>
      )}

      {/* Body — two panels */}
      <div className="flex-1 overflow-hidden flex">
        {/* Left panel — macro list + creator */}
        <div className="flex flex-col h-full w-full max-w-[38rem] border-r border-slate-200">
          {/* Macro list */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-medium text-slate-700">Available Macros</h3>
              <button
                onClick={() => {
                  setSelectedMacroId(null);
                  setNewMacro({ name: '', description: '', steps: [] });
                  setStepDraft({ type: 'terminal_run', command: '' });
                }}
                className="text-sm text-indigo-600 hover:text-indigo-800 underline"
              >
                Clear selection
              </button>
            </div>

            {isLoading ? (
              <div className="text-center py-8 text-slate-400 text-sm">Loading macros…</div>
            ) : macros.length === 0 ? (
              <div className="text-center py-8 text-slate-400 text-sm">
                No macros yet. Create one below or import an example.
              </div>
            ) : (
              <div className="space-y-2">
                {macros.map((macro) => (
                  <div
                    key={macro.id}
                    className={`flex items-center gap-2 px-4 py-3 rounded-lg border transition ${
                      selectedMacroId === macro.id
                        ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedMacroId(macro.id)}
                      className="flex-1 min-w-0 text-left"
                    >
                      <div className="font-medium truncate">{macro.name}</div>
                      <div className="text-xs text-slate-500 mt-1 truncate">
                        {macro.description || '(no description)'} — {macro.steps?.length ?? 0} step(s)
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteMacro(macro.id)}
                      className="px-2 py-1 text-xs text-slate-400 hover:text-red-600 rounded hover:bg-red-50 shrink-0"
                      title="Delete macro"
                      aria-label={`Delete ${macro.name}`}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Quick import from bundled examples */}
            <div className="mt-6 pt-4 border-t border-slate-100">
              <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">
                Bundled Examples
              </h4>
              <div className="space-y-2">
                <button
                  onClick={() =>
                    setNewMacro({
                      name: 'Text Editor Automation',
                      description:
                        'Opens Notepad, types a greeting, saves the file, and inspects the screen afterward.',
                      steps: [
                        { id: 's1', type: 'terminal_run', command: 'notepad.exe', description: 'Launch Notepad' },
                        { id: 's2', type: 'screen_inspect', includeOcr: true, description: 'Confirm Notepad visible' },
                        { id: 's3', type: 'computer_control', action: 'click', x: 400, y: 300, description: 'Click edit area' },
                        { id: 's4', type: 'computer_control', action: 'type_ref', ref: 'notepad-editor', text: 'Hello from Yogatik!\nEntered via computer control.', description: 'Type content' },
                        { id: 's5', type: 'desktop_action', action: 'hotkey', keys: 'ctrl+s', description: 'Save dialog' },
                        { id: 's6', type: 'computer_control', action: 'type_ref', ref: 'save-filename', text: 'Yogatik-Automation-Test.txt', description: 'Enter filename' },
                        { id: 's7', type: 'computer_control', action: 'click', x: 550, y: 450, description: 'Click Save' },
                        { id: 's8', type: 'screen_inspect', includeOcr: true, description: 'Verify save completed' },
                      ],
                    })
                  }
                  className="w-full text-left px-4 py-3 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition"
                >
                  <div className="font-medium">Text Editor Automation</div>
                  <div className="text-xs text-slate-500 mt-1">Notepad → type → save → verify</div>
                </button>
                <button
                  onClick={() =>
                    setNewMacro({
                      name: 'Browser Automation',
                      description:
                        'Navigate to a page, search for content, and capture the resulting screen.',
                      steps: [
                        { id: 's1', type: 'browser_control', action: 'navigate', url: 'https://example.com', headless: false, description: 'Open browser' },
                        { id: 's2', type: 'screen_inspect', includeOcr: true, description: 'Confirm page loaded' },
                        { id: 's3', type: 'browser_control', action: 'click', ref: 'search-input', description: 'Click search field' },
                        { id: 's4', type: 'browser_control', action: 'type', text: 'Yogatik desktop automation', description: 'Type query' },
                        { id: 's5', type: 'desktop_action', action: 'hotkey', keys: 'enter', description: 'Submit search' },
                        { id: 's6', type: 'screen_inspect', includeOcr: true, description: 'Capture results' },
                        { id: 's7', type: 'terminal_run', command: 'echo "Browser macro complete"', description: 'Log completion' },
                      ],
                    })
                  }
                  className="w-full text-left px-4 py-3 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition"
                >
                  <div className="font-medium">Browser Automation</div>
                  <div className="text-xs text-slate-500 mt-1">Navigate → search → capture results</div>
                </button>
                <button
                  onClick={() =>
                    setNewMacro({
                      name: 'System Control',
                      description:
                        'Capture screen state, list directory contents, and trigger a desktop hotkey.',
                      steps: [
                        { id: 's1', type: 'screen_inspect', includeOcr: true, description: 'Capture desktop before' },
                        { id: 's2', type: 'terminal_run', command: 'dir', description: 'List directory' },
                        { id: 's3', type: 'desktop_action', action: 'type', text: 'Yogatik system control executed.', description: 'Type status message' },
                        { id: 's4', type: 'screen_inspect', includeOcr: true, description: 'Capture desktop after' },
                      ],
                    })
                  }
                  className="w-full text-left px-4 py-3 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition"
                >
                  <div className="font-medium">System Control</div>
                  <div className="text-xs text-slate-500 mt-1">Screen inspect → terminal → desktop action</div>
                </button>
              </div>
            </div>
          </div>

          {/* Macro creator / editor */}
          <div className="border-t border-slate-200 p-4 bg-slate-50 max-h-[55vh] overflow-y-auto">
            <h3 className="font-medium text-slate-700 mb-3">
              {selectedMacro ? `Editing: ${selectedMacro.name}` : 'Create New Macro'}
            </h3>

            <form onSubmit={createMacro} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <input
                  disabled={!!selectedMacroId}
                  placeholder="Macro name"
                  value={newMacro.name}
                  onChange={(e) => setNewMacro({ ...newMacro, name: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none"
                />
                <input
                  placeholder="Description (optional)"
                  value={newMacro.description}
                  onChange={(e) => setNewMacro({ ...newMacro, description: e.target.value })}
                  className="px-3 py-2 border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none"
                />
              </div>

              <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mt-4 mb-2">
                Steps ({newMacro.steps.length})
              </h4>

              {/* Step builder */}
              <div className="flex gap-2 mb-3">
                <select
                  value={stepDraft.type}
                  onChange={(e) => switchStepType(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                >
                  <option value="terminal_run">Terminal Command</option>
                  <option value="computer_control">Computer Control</option>
                  <option value="screen_inspect">Screen Inspection</option>
                  <option value="browser_control">Browser Control</option>
                  <option value="desktop_action">Desktop Action</option>
                </select>
                <button
                  type="button"
                  onClick={addStep}
                  disabled={
                    !newMacro.name.trim() ||
                    (stepDraft.type === 'terminal_run' && !stepDraft.command.trim())
                  }
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-sm font-medium transition disabled:bg-slate-300 disabled:text-slate-500"
                >
                  Add Step
                </button>
              </div>

              {/* Step draft fields */}
              {stepDraft.type === 'terminal_run' && (
                <>
                  <label className="text-xs font-medium text-slate-600 block mb-1">Command</label>
                  <input
                    placeholder="e.g. notepad.exe"
                    value={stepDraft.command}
                    onChange={(e) => updateStepDraft('command', e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </>
              )}
              {stepDraft.type === 'computer_control' && (
                <>
                  <div className="grid grid-cols-3 gap-3">
                    <label className="text-xs font-medium text-slate-600">Action</label>
                    <select
                      value={stepDraft.action || 'click'}
                      onChange={(e) => updateStepDraft('action', e.target.value)}
                      className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    >
                      <option value="click">click</option>
                      <option value="double_click">double_click</option>
                      <option value="type_ref">type_ref</option>
                      <option value="move">move</option>
                      <option value="scroll">scroll</option>
                      <option value="key">key</option>
                    </select>

                    <label className="text-xs font-medium text-slate-600">X</label>
                    <input
                      placeholder="x"
                      value={stepDraft.x ?? ''}
                      onChange={(e) => updateStepDraft('x', e.target.value)}
                      className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    />

                    <label className="text-xs font-medium text-slate-600">Y</label>
                    <input
                      placeholder="y"
                      value={stepDraft.y ?? ''}
                      onChange={(e) => updateStepDraft('y', e.target.value)}
                      className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    />
                  </div>
                  {(stepDraft.action === 'type_ref' || stepDraft.action === 'key') && (
                    <>
                      <label className="text-xs font-medium text-slate-600 block mb-1 mt-3">
                        Text / Keys
                      </label>
                      <input
                        placeholder={
                          stepDraft.action === 'type_ref'
                            ? "ref + text"
                            : "e.g. ctrl+c"
                        }
                        value={stepDraft.text ?? stepDraft.keys ?? ''}
                        onChange={(e) =>
                          updateStepDraft(
                            stepDraft.action === 'type_ref' ? 'text' : 'keys',
                            e.target.value
                          )
                        }
                        className="w-full px-3 py-2 border border-slate-300 rounded-md focus:ring-2 focus:ring-indigo-500 outline-none"
                      />
                      {stepDraft.action === 'type_ref' && (
                        <>
                          <label className="text-xs font-medium text-slate-600 block mb-1 mt-2">
                            Element ref
                          </label>
                          <input
                            placeholder="ref_1"
                            value={stepDraft.ref ?? ''}
                            onChange={(e) => updateStepDraft('ref', e.target.value)}
                            className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                          />
                        </>
                      )}
                    </>
                  )}
                </>
              )}
              {stepDraft.type === 'screen_inspect' && (
                <>
                  <label className="text-xs font-medium text-slate-600 block mb-1">
                    Include OCR
                  </label>
                  <select
                    value={String(stepDraft.includeOcr)}
                    onChange={(e) => updateStepDraft('includeOcr', e.target.value === 'true')}
                    className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                  >
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                </>
              )}

              {/* Step draft fields: browser_control */}
              {stepDraft.type === 'browser_control' && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-xs font-medium text-slate-600">Action</label>
                    <select
                      value={stepDraft.action || 'navigate'}
                      onChange={(e) => updateStepDraft('action', e.target.value)}
                      className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    >
                      <option value="navigate">navigate</option>
                      <option value="click">click</option>
                      <option value="type">type</option>
                      <option value="select">select</option>
                      <option value="wait_for">wait_for</option>
                    </select>

                    <label className="text-xs font-medium text-slate-600">
                      URL / Selector / Text
                    </label>
                    <input
                      placeholder={
                        stepDraft.action === 'navigate'
                          ? "https://example.com"
                          : stepDraft.action === 'type'
                            ? "Text to type"
                            : "CSS selector"
                      }
                      value={
                        stepDraft.action === 'navigate'
                          ? stepDraft.url
                          : stepDraft.action === 'type'
                            ? stepDraft.text
                            : stepDraft.selector
                      }
                      onChange={(e) => {
                        if (stepDraft.action === 'navigate') updateStepDraft('url', e.target.value);
                        else if (stepDraft.action === 'type') updateStepDraft('text', e.target.value);
                        else updateStepDraft('selector', e.target.value);
                      }}
                      className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    />
                  </div>
                </>
              )}

              {/* Step draft fields: desktop_action */}
              {stepDraft.type === 'desktop_action' && (
                <>
                  <label className="text-xs font-medium text-slate-600 block mb-1">Action</label>
                  <select
                    value={stepDraft.action || 'hotkey'}
                    onChange={(e) => updateStepDraft('action', e.target.value)}
                    className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                  >
                    <option value="hotkey">hotkey</option>
                    <option value="type">type</option>
                    <option value="clipboard">clipboard</option>
                    <option value="launch">launch</option>
                  </select>
                  {(stepDraft.action === 'hotkey' || stepDraft.action === 'type') && (
                    <>
                      <label className="text-xs font-medium text-slate-600 block mb-1 mt-3">
                        Keys / Text
                      </label>
                      <input
                        placeholder={
                          stepDraft.action === 'hotkey'
                            ? "e.g. ctrl+c"
                            : "Text to type"
                        }
                        value={stepDraft.keys ?? stepDraft.text ?? ''}
                        onChange={(e) =>
                          updateStepDraft(
                            stepDraft.action === 'hotkey' ? 'keys' : 'text',
                            e.target.value
                          )
                        }
                        className="w-full px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                      />
                    </>
                  )}
                </>
              )}

              {/* Step list */}
              <div className="mt-4 space-y-2 max-h-[18rem] overflow-y-auto pr-2">
                {newMacro.steps.map((step, idx) => (
                  <div key={step.id} className="flex items-start gap-2 px-3 py-2 bg-white border border-slate-200 rounded-lg">
                    <span className="text-xs font-mono text-indigo-600 mt-1 select-none">
                      {idx + 1}.
                    </span>
                    <span className="text-xs font-medium text-slate-600 mt-[3px]">
                      {stepLabel(step)}
                    </span>
                    <span className="ml-auto flex gap-1">
                      <button
                        type="button"
                        onClick={() => removeStep(idx)}
                        className="p-1 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                        title="Remove step"
                      >
                        ✕
                      </button>
                    </span>
                    <p className="ml-auto max-w-[14rem] text-[11px] text-slate-400 truncate mt-[8px]">
                      {stepInputSummary(step)}
                    </p>
                  </div>
                ))}
                {newMacro.steps.length === 0 && (
                  <div className="text-xs text-slate-400 italic p-3 rounded bg-white/50">
                    No steps yet — add one above.
                  </div>
                )}
              </div>

              {/* Submit / Cancel */}
              {!selectedMacroId && (
                <>
                  <button
                    type="submit"
                    disabled={
                      !newMacro.name.trim() || newMacro.steps.length === 0
                    }
                    className={`px-4 py-2 rounded-md font-medium transition ${
                      !newMacro.name.trim() || newMacro.steps.length === 0
                        ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                        : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                    }`}
                  >
                    Create Macro
                  </button>
                </>
              )}

              {/* Import / Export draft buttons */}
              {!selectedMacroId && (
                <div className="mt-4 pt-4 border-t border-slate-200 flex gap-2">
                  <input
                    type="file"
                    accept=".json"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleFileImport(file);
                    }}
                    className="px-3 py-2 border border-slate-300 rounded-md text-sm focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => exportMacro(newMacro)}
                    disabled={newMacro.steps.length === 0}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-sm font-medium transition disabled:bg-slate-300 disabled:text-slate-500"
                  >
                    Export Draft
                  </button>
                </div>
              )}
            </form>
          </div>
        </div>

        {/* Right panel — execution logs */}
        <div
          className={`w-full h-full overflow-y-auto bg-white border-l border-l-transparent pl-8 ${selectedMacro ? 'border-l border-slate-200' : 'border-l-transparent'}`}
        >
          {selectedMacro && (
            <>
            <div className="p-7 flex items-center justify-between shrink-0">
              <h3 className="font-medium text-slate-700">
                Execution Log — {selectedMacro.name}
              </h3>
              <button
                onClick={() => executeMacro(selectedMacro.id)}
                disabled={isExecuting}
                className={`px-4 py-1.5 rounded-md font-medium transition ${
                  isExecuting ? 'bg-slate-300 text-slate-50 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                }`}
              >
                {isExecuting ? 'Executing…' : currentExecutionId ? 'Re-run Macro' : 'Run Macro'}
              </button>
            </div>

            {isExecuting && (
              <div className="px-7 pb-7 animate-pulse">
                <div className="flex items-center gap-3">
                  <span className="w-3 h-3 bg-indigo-400 rounded-full animate-ping"></span>
                  <span className="text-sm text-indigo-700 font-medium">
                    Executing macro steps…
                  </span>
                </div>
              </div>
            )}

            {/* Log entries */}
            <div className="space-y-4 p-7">
              {executionLogs.length === 0 && !isExecuting && (
                <div className="text-center py-16 text-slate-400 text-sm">
                  No executions yet. Click "Run Macro" to start.
                </div>
              )}

              {executionLogs.map((log, idx) => (
                <div
                  key={idx}
                  className={`p-4 rounded-lg border ${statusCardClass(log.status)}`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span
                      className={`font-mono text-xs font-bold ${statusTextClass(log.status)}`}
                    >
                      {String(log.stepType || log.type || 'step').toUpperCase()}
                    </span>
                    <span className={`text-xs font-medium ${statusTextClass(log.status)}`}>
                      {String(log.status || 'unknown').toUpperCase()}
                    </span>
                  </div>

                  {(log.input || log.command) && (
                    <div className="text-xs font-mono text-slate-600 mb-1">
                      {log.input || `> ${log.command}`}
                    </div>
                  )}

                  {(log.result || log.stdout || log.note) && (
                    <>
                      <div className="text-xs font-medium text-slate-600 mb-1">
                        Result:
                      </div>
                      <pre className="text-xs font-mono text-slate-500 mb-2">
                        {typeof (log.result ?? log.stdout ?? log.note) === 'string'
                          ? (log.result ?? log.stdout ?? log.note)
                          : JSON.stringify(log.result ?? log.stdout ?? log.note)}
                      </pre>
                    </>
                  )}

                  {log.error && (
                    <div className="mt-1 p-3 bg-red-50 rounded text-xs text-red-700">
                      Error: {log.error}
                    </div>
                  )}
                </div>
              ))}

              {currentExecutionId && (
                <div className="px-7 pb-7">
                  <p className={`text-xs font-medium ${
                    executionLogs.some((l) => l.status === 'failed')
                      ? 'text-red-700'
                      : 'text-green-700'
                  }`}>
                    Execution ID:{' '}
                    <span className={`font-mono ${
                      executionLogs.some((l) => l.status === 'failed')
                        ? 'text-red-700'
                        : 'text-green-700'
                    }`}>
                      {currentExecutionId}
                    </span>{' '}
                    {executionLogs.some((l) => l.status === 'failed')
                      ? '(completed with errors)'
                      : '(completed successfully)'}
                  </p>
                </div>
              )}
            </div>
            </>
          )}
        </div>
      </div>

      {/* Footer hint when no macro selected */}
      {!selectedMacro && (
        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 text-center">
          <p className="text-sm text-slate-500">
            Select a macro to view its execution log and run it against your desktop.
          </p>
        </div>
      )}
    </div>
  );
}