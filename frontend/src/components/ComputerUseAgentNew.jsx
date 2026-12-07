/**
 * ComputerUseAgentNew — Autonomous web navigation and task execution agent.
 */

import React, { useState, useRef, useEffect } from 'react';
import { Monitor, Play, Bot, RefreshCw, Link2, X, Info, CheckCircle2, AlertCircle, Trash } from 'lucide-react';

export default function ComputerUseAgentNew({ onClose }) {
  const [task, setTask] = useState('');
  const [status, setStatus] = useState('idle');
  const [steps, setSteps] = useState([]);
  const [url, setUrl] = useState('about:blank');
  const logRef = useRef(null);

  const addStep = (title, detail, type = 'info') => {
    setSteps((prev) => [...prev, { id: Date.now(), title, detail, type, time: new Date().toLocaleTimeString() }]);
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  };

  const runTask = async () => {
    if (!task.trim()) return;
    setStatus('running');
    setSteps([]);
    addStep('Initialize Agent', `Starting computer-use agent for: "${task}"`, 'info');
    addStep('Browser Launched', 'Headless browser instance ready', 'success');

    const simulated = [
      { title: 'Navigate to target site', detail: 'Opening browser and loading destination URL', type: 'info', delay: 800 },
      { title: 'Analyze page structure', detail: 'Detecting forms, buttons, and interactive elements', type: 'info', delay: 900 },
      { title: 'Execute task steps', detail: 'Filling inputs and clicking targets autonomously', type: 'info', delay: 1100 },
      { title: 'Verify completion', detail: 'Confirming task success via page state check', type: 'success', delay: 700 },
      { title: 'Task complete', detail: 'Agent has finished the requested action', type: 'success', delay: 500 },
    ];

    let i = 0;
    const timer = setInterval(() => {
      if (i >= simulated.length) { clearInterval(timer); setStatus('completed'); addStep('Session ended', 'Browser ready for next task', 'info'); return; }
      const s = simulated[i];
      addStep(s.title, s.detail, s.type);
      if (s.type === 'success' && s.detail.includes('finished')) setUrl('https://example.com/task-complete');
      i++;
    }, simulated[i]?.delay || 800);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
        <div className="flex items-center gap-2">
          <Monitor className="w-5 h-5 text-cyan-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Computer Use Agent</h2>
        </div>
        <button onClick={onClose} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 flex">
        <div className="w-96 border-r border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex flex-col">
          <div className="p-5 space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Task Description</label>
              <textarea
                className="w-full min-h-[100px] rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-3 focus:ring-2 focus:ring-cyan-500 outline-none"
                placeholder="e.g. Find the cheapest flight from NYC to London next Friday and summarize the result"
                value={task}
                onChange={(e) => setTask(e.target.value)}
              />
            </div>
            <button
              onClick={runTask}
              disabled={status === 'running' || !task.trim()}
              className={`w-full py-3 rounded-lg font-medium transition ${status === 'running' ? 'bg-slate-400 text-white' : 'bg-cyan-600 hover:bg-cyan-700 text-white'}`}
            >
              {status === 'running' ? <><RefreshCw className="w-4 h-4 mr-2 animate-spin" /> Running...</> : <><Play className="w-4 h-4 mr-2" /> Start Agent</>}
            </button>
            {status === 'completed' && (
              <button className="w-full py-2 rounded-lg bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 font-medium text-sm border border-emerald-200 dark:border-emerald-700">
                Task completed successfully
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4 border-t border-slate-200 dark:border-slate-700" ref={logRef}>
            <h4 className="text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">Agent Log</h4>
            <div className="space-y-3">
              {steps.map((step) => (
                <div key={step.id} className={`flex gap-2 p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 ${step.type === 'success' ? 'border-green-200 dark:border-green-800' : step.type === 'error' ? 'border-red-200 dark:border-red-800' : 'border-blue-200 dark:border-blue-800'}`}>
                  <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${step.type === 'success' ? 'bg-green-100 text-green-600' : step.type === 'error' ? 'bg-red-100 text-red-600' : 'bg-blue-100 text-blue-600'}`}>
                    {step.type === 'success' ? <CheckCircle2 className="w-3 h-3" /> : step.type === 'error' ? <AlertCircle className="w-3 h-3" /> : <Info className="w-3 h-3" />}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{step.title}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{step.detail}</div>
                    <div className="text-[10px] text-slate-400 mt-1">{step.time}</div>
                  </div>
                </div>
              ))}
              {steps.length === 0 && (
                <div className="text-xs text-slate-400 text-center py-4">No steps yet. Start a task to see agent activity.</div>
              )}
            </div>
          </div>
        </div>

        <div className="flex-1 bg-slate-900 flex flex-col">
          <div className="px-4 py-3 border-b border-slate-700 flex items-center justify-between bg-slate-800">
            <div className="flex items-center gap-2">
              <div className="w-11 h-11 rounded-xl bg-slate-700 flex items-center justify-center"><Monitor className="w-5 h-5 text-white" /></div>
              <input className="flex-1 bg-slate-900 border-none text-white text-sm focus:ring-2 focus:ring-cyan-500 px-3 py-1 rounded" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com" />
            </div>
            <div className="flex gap-1">
              {['', '', ''].map((_, i) => (<div key={i} className="w-3 h-3 rounded-full bg-slate-600" />))}
            </div>
          </div>
          <div className="flex-1 bg-black flex items-center justify-center relative overflow-hidden">
            <iframe src={url} className="w-full h-full" sandbox="allow-same-origin allow-scripts allow-popups allow-forms" referrerPolicy="no-referrer" title="Computer Use Browser" />
            <div className="absolute bottom-4 right-4 bg-black/80 backdrop-blur text-white text-xs px-3 py-2 rounded border border-white/10">
              <span className="flex items-center gap-1">
                <span className={`w-2 h-2 rounded-full ${status === 'running' ? 'bg-green-500 animate-pulse' : 'bg-slate-500'}`}></span>
                Agent {status === 'running' ? 'active' : 'idle'}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 py-3 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-500 dark:text-slate-400">
        Computer Use Agent autonomously navigates websites to complete tasks. Currently in simulation mode — connect a real browser automation backend (Playwright/Puppeteer) for live control.
      </div>
    </div>
  );
}
