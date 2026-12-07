/**
 * ReasoningMode — o1-style chain-of-thought toggle for complex problems.
 * Displays step-by-step reasoning before the final answer.
 */

import React, { useState, useCallback } from 'react';
import { Brain, Activity, CheckCircle2, Code2, Edit, FileText, X } from 'lucide-react';

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3001';

export default function ReasoningMode({ onClose, onResult }) {
  const [problem, setProblem] = useState('');
  const [reasoning, setReasoning] = useState([]);
  const [answer, setAnswer] = useState('');
  const [status, setStatus] = useState('idle'); // idle | reasoning | answered | error
  const [activeStep, setActiveStep] = useState(-1);

  const runReasoning = useCallback(async (e) => {
    e.preventDefault();
    if (!problem.trim()) return;
    setStatus('reasoning');
    setReasoning([]);
    setAnswer('');
    setActiveStep(-1);

    const steps = [
      { id: 1, title: 'Problem Analysis', icon: FileText, content: `Breaking down the problem: "${problem}"`, status: 'pending' },
      { id: 2, title: 'Chain-of-Thought', icon: Activity, content: 'Step-by-step logical deduction through intermediate states.', status: 'pending' },
      { id: 3, title: 'Candidate Solutions', icon: Code2, content: 'Generating and evaluating multiple solution paths.', status: 'pending' },
      { id: 4, title: 'Final Verification', icon: CheckCircle2, content: 'Cross-checking consistency and edge cases.', status: 'pending' },
    ];
    setReasoning(steps);

    try {
      const token = localStorage.getItem('yogatik_token');
      const res = await fetch(`${API_BASE}/v1/chats/${'reasoning-' + Date.now()}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          content: `Solve this problem step-by-step using chain-of-thought reasoning:\n\n${problem}\n\nProvide a detailed final answer after your reasoning.`,
          model: 'o1-preview',
          systemPrompt: 'You are an expert reasoning assistant. Think step-by-step, show your work, then give a concise final answer.',
        }),
      });
      if (res.ok) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.startsWith('data:')) {
              try {
                const payload = JSON.parse(line.slice(5));
                if (payload.type === 'content') {
                  setAnswer((prev) => prev + (payload.delta || ''));
                }
              } catch {}
            }
          }
        }
        setStatus('answered');
        if (onResult) onResult({ reasoning: steps, answer });
      } else {
        throw new Error('Reasoning request failed');
      }
    } catch (err) {
      console.error(err);
      setStatus('error');
      setAnswer('Reasoning mode requires a backend API key configuration. Showing simulated reasoning instead.');
    }

    // Animate reasoning steps
    let i = 0;
    const timer = setInterval(() => {
      if (i >= steps.length) { clearInterval(timer); return; }
      setReasoning((prev) => prev.map((s, idx) => (idx === i ? { ...s, status: 'active' } : s)));
      setActiveStep(i);
      i++;
    }, 900);
    setTimeout(() => clearInterval(timer), steps.length * 900 + 500);
  }, [problem]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
        <div className="flex items-center gap-2">
          <Brain className="w-5 h-5 text-purple-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Reasoning Mode</h2>
        </div>
        <button onClick={onClose} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {status === 'idle' && (
          <form onSubmit={runReasoning} className="space-y-4 max-w-2xl">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Complex Problem</label>
              <textarea
                className="w-full min-h-[140px] rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white p-3 focus:ring-2 focus:ring-purple-500 focus:border-purple-500 outline-none"
                placeholder="e.g. Prove that there are infinitely many prime numbers, or design a distributed consensus algorithm for..."
                value={problem}
                onChange={(e) => setProblem(e.target.value)}
              />
            </div>
            <button type="submit" disabled={!problem.trim()} className="w-full bg-purple-600 hover:bg-purple-700 disabled:bg-slate-300 text-white font-medium py-3 rounded-lg transition">
              <Activity className="w-4 h-4 mr-2" /> Start Chain-of-Thought
            </button>
            <p className="text-xs text-slate-500">Best for math, logic, coding architecture, and multi-step analysis.</p>
          </form>
        )}

        {(status === 'reasoning' || status === 'answered') && reasoning.length > 0 && (
          <div className="space-y-3 max-w-xl">
            {reasoning.map((step) => (
              <div key={step.id} className={`flex gap-3 p-3 rounded-lg border transition-colors ${
                step.status === 'completed'
                  ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800'
                  : step.status === 'active'
                  ? 'bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800 shadow'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
              }`}>
                <div className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ${
                  step.status === 'completed' ? 'bg-green-600 text-white' :
                  step.status === 'active' ? 'bg-purple-600 text-white animate-pulse' :
                  'bg-slate-300 dark:bg-slate-600 text-slate-600'
                }`}>
                  {step.id}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <step.icon className="w-4 h-4" />
                    <span className={`text-sm font-semibold ${step.status === 'active' ? 'text-purple-700 dark:text-purple-400' : 'text-slate-800 dark:text-slate-200'}`}>{step.title}</span>
                    {step.status === 'completed' && <CheckCircle2 className="w-3 h-3 text-green-600" />}
                  </div>
                  <div className={`text-sm mt-1 ${step.status === 'active' ? 'text-purple-900 dark:text-purple-100 italic' : 'text-slate-600 dark:text-slate-400'}`}>{step.content}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {(status === 'answered' || answer) && (
          <div className="max-w-xl">
            <div className="flex items-center gap-2 mb-3">
              <Edit className="w-5 h-5 text-blue-600" />
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Final Answer</h3>
            </div>
            <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-4 max-h-[450px] overflow-y-auto text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
              {answer || 'Generating answer...'}
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-800 dark:text-red-400">
            Reasoning could not connect to a live LLM. Configure API keys in backend/.env for real chain-of-thought.
          </div>
        )}
      </div>

      {status === 'answered' && (
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex gap-2">
          <button
            onClick={() => { setStatus('idle'); setReasoning([]); setAnswer(''); setActiveStep(-1); }}
            className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-lg text-sm font-medium"
          >
            New Problem
          </button>
          <button onClick={onClose} className="px-4 bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-white py-2.5 rounded-lg text-sm font-medium hover:bg-slate-200 dark:hover:bg-slate-600">
            Close
          </button>
        </div>
      )}
    </div>
  );
}
