/**
 * ReasoningMode — streamed problem solving with a concise, checkable rationale.
 */

import React, { useState, useCallback } from 'react';
import { Brain, Activity, CheckCircle2, Edit, FileText, X } from 'lucide-react';
import { streamMessage } from '../api';

export default function ReasoningMode({ onClose, onResult }) {
  const [problem, setProblem] = useState('');
  const [reasoning, setReasoning] = useState([]);
  const [answer, setAnswer] = useState('');
  const [status, setStatus] = useState('idle'); // idle | reasoning | answered | error
  const [errorMessage, setErrorMessage] = useState('');

  const runReasoning = useCallback(async (e) => {
    e.preventDefault();
    if (!problem.trim()) return;
    setStatus('reasoning');
    setReasoning([]);
    setAnswer('');
    setErrorMessage('');

    const steps = [
      { id: 1, title: 'Request prepared', icon: FileText, content: 'The problem and constraints are ready to send.', status: 'completed' },
      { id: 2, title: 'Generating answer', icon: Activity, content: 'Writing an answer with a concise, checkable rationale.', status: 'active' },
      { id: 3, title: 'Answer ready', icon: CheckCircle2, content: 'The response will appear below when generation finishes.', status: 'pending' },
    ];
    setReasoning(steps);

    try {
      let streamedAnswer = '';
      let streamError = null;
      await streamMessage(
        {
          message: `Solve this problem. Give the answer with a concise rationale, relevant assumptions, calculations, and checks so the result can be verified. Do not reveal private internal chain-of-thought.\n\n${problem}`,
          system_prompt: 'You are an expert problem-solving assistant. Provide a correct, concise solution with enough explanation to verify it.',
          tools: false,
          use_web_search: false,
          maxRounds: 1,
          channel: `reasoning-${Date.now()}`,
        },
        token => {
          streamedAnswer += token;
          setAnswer(streamedAnswer);
        },
        null,
        content => {
          const finalAnswer = content || streamedAnswer;
          setAnswer(finalAnswer);
          setReasoning(previous => previous.map(step => ({ ...step, status: 'completed' })));
          setStatus('answered');
          onResult?.({ reasoning: steps.map(step => ({ ...step, status: 'completed' })), answer: finalAnswer });
        },
        err => { streamError = err?.message || String(err); },
        message => setReasoning(previous => previous.map((step, index) => (
          index === 1 ? { ...step, content: message || step.content } : step
        ))),
      );
      if (streamError) throw new Error(streamError);
    } catch (err) {
      console.error(err);
      setStatus('error');
      setErrorMessage(err?.message || 'Could not generate a live answer. Check your provider and API key settings.');
    }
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
              <Activity className="w-4 h-4 mr-2" /> Start Analysis
            </button>
            <p className="text-xs text-slate-500">Get a worked answer with a concise rationale for math, logic, and architecture problems.</p>
          </form>
        )}

        {(status === 'reasoning' || status === 'answered') && reasoning.length > 0 && (
          <div className="space-y-3 max-w-xl">
            <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300">Progress</h3>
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
            {errorMessage || 'Could not generate an answer. Check your provider and API key settings.'}
            <button onClick={() => { setStatus('idle'); setErrorMessage(''); }} className="ml-3 underline">Try again</button>
          </div>
        )}
      </div>

      {status === 'answered' && (
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex gap-2">
          <button
            onClick={() => { setStatus('idle'); setReasoning([]); setAnswer(''); setErrorMessage(''); }}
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
