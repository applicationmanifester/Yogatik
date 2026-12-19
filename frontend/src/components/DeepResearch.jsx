/**
 * DeepResearch — Run the app's existing browser research agent and retain a
 * small local history. No separate backend research worker is required.
 */

import React, { useState, useEffect } from 'react';
import { Search, Bot, FileText, Clock, Link, Copy, CheckCircle2, AlertCircle, RefreshCw, X } from 'lucide-react';
import { streamMessage } from '../api';

const HISTORY_KEY = 'yogatik_research_history';

export default function DeepResearch({ onClose, onResearchComplete }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('idle'); // idle | running | completed | failed
  const [job, setJob] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [report, setReport] = useState('');
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      setJobs(Array.isArray(stored) ? stored.filter(item => item && item.status !== 'running').slice(0, 20) : []);
    } catch { setJobs([]); }
  }, []);

  const persistJobs = (next) => {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next.slice(0, 20))); } catch {}
  };

  const startResearch = async (e) => {
    e.preventDefault();
    if (!query.trim()) return;
    setStatus('running');
    const id = globalThis.crypto?.randomUUID?.() || `research-${Date.now()}`;
    const initialJob = { id, query: query.trim(), status: 'running', steps: [], report: '', sources: [], createdAt: Date.now() };
    setJob(initialJob);
    setReport('');
    let streamedText = '';
    try {
      await streamMessage(
        {
          message: `Conduct deep research on this question. Search multiple credible sources, compare evidence, and write a cited report with direct links.\n\nQuestion: ${initialJob.query}`,
          channel: `deep-research-${id}`,
          tools: true,
          use_web_search: true,
          noFallback: false,
        },
        token => { streamedText += token; },
        sources => { initialJob.sources = Array.isArray(sources) ? sources : []; },
        (content, metadata = {}) => {
          const completed = { ...initialJob, status: 'completed', report: content || streamedText, sources: metadata.sources || initialJob.sources, completedAt: Date.now() };
          setJob(completed);
          setReport(completed.report);
          setStatus('completed');
          setJobs(previous => {
            const next = [completed, ...previous.filter(item => item.id !== id)].slice(0, 20);
            persistJobs(next);
            return next;
          });
          onResearchComplete?.(completed);
        },
        err => {
          const failed = { ...initialJob, status: 'failed', report: streamedText, error: err?.message || String(err), completedAt: Date.now() };
          setJob(failed);
          setStatus('failed');
          setJobs(previous => {
            const next = [failed, ...previous.filter(item => item.id !== id)].slice(0, 20);
            persistJobs(next);
            return next;
          });
        },
        message => setJob(current => current?.id === id ? { ...current, progressMessage: message } : current),
      );
    } catch (err) {
      setStatus('failed');
      const failed = { ...initialJob, status: 'failed', report: streamedText, error: err?.message || String(err), completedAt: Date.now() };
      setJob(failed);
      setJobs(previous => {
        const next = [failed, ...previous.filter(item => item.id !== id)].slice(0, 20);
        persistJobs(next);
        return next;
      });
    }
  };

  const copyReport = () => {
    navigator.clipboard.writeText(report || '');
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
        <div className="flex items-center gap-2">
          <Search className="w-5 h-5 text-blue-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Deep Research</h2>
        </div>
        <button onClick={onClose} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {status === 'idle' && (
          <form onSubmit={startResearch} className="space-y-4 max-w-2xl">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Research Query</label>
              <textarea
                className="w-full min-h-[120px] rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white p-3 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                placeholder="e.g. What are the latest developments in quantum computing error correction?"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <button
              type="submit"
              disabled={!query.trim() || status === 'running'}
              className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-medium py-3 rounded-lg transition"
            >
              <Bot className="w-4 h-4 mr-2" /> Start Deep Research
            </button>
            <p className="text-xs text-slate-500">
              This will run a multi-step autonomous research agent that searches, synthesizes, and cites sources.
            </p>
          </form>
        )}

        {status === 'running' && job && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-medium text-blue-600">
              <RefreshCw className="w-4 h-4 animate-spin" />
              Research in progress…
            </div>
            {job.progressMessage && <p className="text-sm text-slate-500">{job.progressMessage}</p>}
            <div className="bg-slate-100 dark:bg-slate-800 rounded-lg p-4 max-h-[400px] overflow-y-auto">
              {(job.steps || []).map((step) => (
                <div key={step.stepNumber} className="flex gap-3 mb-3 last:mb-0">
                  <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400 flex items-center justify-center text-xs font-bold">
                    {step.stepNumber}
                  </div>
                  <div>
                    <div className="text-sm font-medium text-slate-800 dark:text-slate-100">{step.details}</div>
                    <div className="text-xs text-slate-500">{step.action} • {step.status}</div>
                    {step.sourcesFound && <div className="text-xs text-slate-400 mt-1">{step.sourcesFound} sources found</div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {status === 'completed' && job && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-green-600" />
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Research Complete</h3>
            </div>
            <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-4 max-h-[500px] overflow-y-auto text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
              {report}
            </div>
            <div className="flex gap-2">
              <button onClick={copyReport} className="flex-1 bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-white py-2.5 rounded-lg text-sm font-medium hover:bg-slate-200 dark:hover:bg-slate-600">
                <Copy className="w-4 h-4 mr-2" /> Copy Report
              </button>
              <button
                onClick={() => { setStatus('idle'); setJob(null); setReport(''); }}
                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white py-2.5 rounded-lg text-sm font-medium"
              >
                New Research
              </button>
            </div>
          </div>
        )}

        {status === 'failed' && (
          <div className="flex items-center gap-3 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <AlertCircle className="w-5 h-5 text-red-600" />
            <div className="text-sm text-red-800 dark:text-red-400">{job?.error || 'Research failed. Please try again.'}</div>
            <button
              onClick={() => setStatus('idle')}
              className="ml-auto text-xs text-red-600 dark:text-red-400 underline"
            >
              Dismiss
            </button>
          </div>
        )}
      </div>

      {jobs.length > 0 && status !== 'running' && status !== 'completed' && (
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
          <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 mb-3">Recent Research</h3>
          <div className="space-y-2">
            {jobs.slice(0, 5).map((j) => (
              <div key={j.id} className="flex items-center justify-between p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 transition" onClick={() => {
                setJob(j);
                setStatus(j.status === 'completed' ? 'completed' : 'idle');
                if (j.report) setReport(j.report);
              }}>
                <div className="text-sm text-slate-800 dark:text-slate-200 truncate max-w-[220px]">{j.query}</div>
                <span className={`text-xs px-2 py-1 rounded-full ${
                  j.status === 'completed' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
                  j.status === 'failed' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' :
                  'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400'
                }`}>{j.status}</span>
                <Clock className="w-3 h-3 text-slate-400 ml-2" />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
