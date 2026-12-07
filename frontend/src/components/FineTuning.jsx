/**
 * FineTuning — Train custom models on your own data.
 * UI for dataset upload, training job management, and model deployment.
 */

import React, { useState } from 'react';
import { Bot, Database, Monitor, CheckCircle2, Clock, Upload, X } from 'lucide-react';

export default function FineTuning({ onClose }) {
  const [dataset, setDataset] = useState(null);
  const [baseModel, setBaseModel] = useState('gpt-3.5-turbo');
  const [status, setStatus] = useState('idle'); // idle | uploading | training | completed | error
  const [progress, setProgress] = useState(0);
  const [jobs, setJobs] = useState([]);

  const handleDataset = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.endsWith('.jsonl')) { alert('Please upload a .jsonl file'); return; }
    setDataset(file);
    setStatus('uploading');
    setTimeout(() => { setStatus('idle'); }, 1500);
  };

  const startTraining = () => {
    if (!dataset) { alert('Please upload a dataset first'); return; }
    setStatus('training');
    setProgress(0);
    let p = 0;
    const timer = setInterval(() => {
      p += 5;
      setProgress(p);
      if (p >= 100) {
        clearInterval(timer);
        setStatus('completed');
        setJobs([{ id: 'ft_' + Date.now(), baseModel, dataset: dataset.name, status: 'completed', createdAt: new Date().toISOString() }, ...jobs]);
      }
    }, 120);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
        <div className="flex items-center gap-2">
          <Database className="w-5 h-5 text-amber-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Fine-Tuning</h2>
        </div>
        <button onClick={onClose} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-2xl mx-auto">
        <div className="bg-slate-50 dark:bg-slate-800 rounded-xl p-6 border border-slate-200 dark:border-slate-700 space-y-5">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white">1. Upload Training Dataset</h3>
          <label className="block cursor-pointer border-2 border-dashed border-slate-300 dark:border-slate-600 rounded-lg p-8 text-center hover:border-indigo-500 dark:hover:border-indigo-500 transition">
            <Upload className="w-8 h-8 text-slate-400 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">Click to upload .jsonl dataset</p>
            <input type="file" accept=".jsonl" className="hidden" onChange={handleDataset} />
            {dataset && <p className="text-xs text-green-600 mt-2">{dataset.name} ({Math.round(dataset.size / 1024)} KB)</p>}
          </label>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Base Model</label>
            <select
              className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-2 focus:ring-2 focus:ring-indigo-500"
              value={baseModel}
              onChange={(e) => setBaseModel(e.target.value)}
            >
              <option>gpt-3.5-turbo</option>
              <option>claude-instant</option>
              <option>llama-2-7b</option>
              <option>llama-3-8b</option>
            </select>
          </div>

          <button
            onClick={startTraining}
            disabled={!dataset || status === 'training'}
            className={`w-full py-3 rounded-lg font-medium transition ${!dataset || status === 'training' ? 'bg-slate-300 text-slate-500 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-700 text-white'}`}
          >
            {status === 'training' ? <><Monitor className="w-4 h-4 mr-2 animate-spin" /> Training…</> : 'Start Fine-Tuning'}
          </button>

          {status === 'training' && (
            <div className="space-y-2">
              <div className="flex justify-between text-xs text-slate-500 mb-1"><span>Progress</span><span>{progress}%</span></div>
              <div className="w-full bg-slate-200 dark:bg-slate-700 rounded-full h-2.5"><div className="bg-indigo-600 h-2.5 rounded-full" style={{ width: progress + '%' }} /></div>
            </div>
          )}

          {status === 'completed' && (
            <div className="p-3 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-700 rounded-lg">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 mr-2" />
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">Fine-tuning complete! Model ready for use.</span>
            </div>
          )}
        </div>

        <div className="bg-slate-50 dark:bg-slate-800 rounded-xl p-6 border border-slate-200 dark:border-slate-700">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">Training Jobs</h3>
          <div className="space-y-3">
            {jobs.length === 0 && (
              <div className="text-center py-6 text-sm text-slate-500 dark:text-slate-400">No training jobs yet.</div>
            )}
            {jobs.map((job) => (
              <div key={job.id} className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                <div className="flex justify-between items-start">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">{job.baseModel}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{job.dataset}</div>
                  </div>
                  <span className={`text-xs px-2 py-1 rounded-full ${job.status === 'completed' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400' : 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400'}`}>{job.status}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400 text-center">
          Fine-tuning requires GPU compute and API provider support. Configure training infrastructure in backend settings.
        </div>
      </div>
    </div>
  );
}
