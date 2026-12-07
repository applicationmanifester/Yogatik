/**
 * CustomBotBuilder — Build and share GPT-style custom bots.
 * Uses /v1/bots backend endpoints.
 */

import React, { useState, useCallback, useEffect } from 'react';
import { Bot, FileText, Share2, Globe, Trash2, Save, Play, X } from 'lucide-react';

const API_BASE = import.meta.env.VITE_API_BASE || 'http://localhost:3001';

export default function CustomBotBuilder({ onClose, onBotCreated }) {
  const [bots, setBots] = useState([]);
  const [editing, setEditing] = useState(null); // null | {id,...} | 'new'
  const [form, setForm] = useState({ name: '', description: '', systemPrompt: '', model: 'gpt-4o', tools: [], isPublic: false });
  const [status, setStatus] = useState('idle');

  useEffect(() => { loadBots(); }, []);

  const loadBots = async () => {
    try {
      const token = localStorage.getItem('yogatik_token');
      const res = await fetch(`${API_BASE}/v1/bots`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) { const data = await res.json(); setBots(data.bots || []); }
    } catch (e) { console.error(e); }
  };

  const startNew = () => { setEditing('new'); setForm({ name: '', description: '', systemPrompt: '', model: 'gpt-4o', tools: [], isPublic: false }); };
  const editBot = (bot) => { setEditing(bot); setForm({ ...bot }); };

  const saveBot = async (e) => {
    e.preventDefault();
    setStatus('saving');
    try {
      const token = localStorage.getItem('yogatik_token');
      const isNew = editing === 'new';
      const res = await fetch(`${API_BASE}/v1/bots${isNew ? '' : '/' + editing.id}`, {
        method: isNew ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(form),
      });
      if (!res.ok) throw new Error('Save failed');
      const data = await res.json();
      setStatus('saved');
      setEditing(null);
      loadBots();
      if (isNew && onBotCreated) onBotCreated(data.bot);
      setTimeout(() => setStatus('idle'), 1200);
    } catch (err) { console.error(err); setStatus('error'); }
  };

  const deleteBot = async (id) => {
    if (!window.confirm('Delete this bot?')) return;
    try {
      const token = localStorage.getItem('yogatik_token');
      await fetch(`${API_BASE}/v1/bots/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      loadBots();
    } catch (e) { console.error(e); }
  };

  const runBot = async (bot) => {
    const input = window.prompt(`Enter input for "${bot.name}":`);
    if (!input) return;
    try {
      const token = localStorage.getItem('yogatik_token');
      const res = await fetch(`${API_BASE}/v1/bots/${bot.id}/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ content: input }),
      });
      if (!res.ok) throw new Error('Run failed');
      const reader = res.body.getReader(); const decoder = new TextDecoder(); let out = '';
      while (true) { const { done, value } = await reader.read(); if (done) break; out += decoder.decode(value, { stream: true }); }
      window.alert(`Result from ${bot.name}:\n\n${out}`);
    } catch (e) { console.error(e); window.alert('Failed to run bot'); }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
        <div className="flex items-center gap-2">
          <Bot className="w-5 h-5 text-indigo-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Custom Bots</h2>
        </div>
        <button onClick={onClose} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {editing && (
          <div className="max-w-xl space-y-4 bg-slate-50 dark:bg-slate-800 rounded-xl p-5 border border-slate-200 dark:border-slate-700">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-white">{editing === 'new' ? 'Create New Bot' : 'Edit Bot'}</h3>
            <form onSubmit={saveBot} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Bot Name</label>
                <input className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-2 focus:ring-2 focus:ring-indigo-500" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Description</label>
                <input className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-2 focus:ring-2 focus:ring-indigo-500" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">System Prompt</label>
                <textarea className="w-full min-h-[120px] rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-2 focus:ring-2 focus:ring-indigo-500" value={form.systemPrompt} onChange={(e) => setForm({ ...form, systemPrompt: e.target.value })} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Model</label>
                <select className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-2 focus:ring-2 focus:ring-indigo-500" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })}>
                  <option>gpt-4o</option><option>claude-3-5-sonnet</option><option>gemini-1.5-pro</option><option>llama-3.1-70b</option>
                </select>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={form.isPublic} onChange={(e) => setForm({ ...form, isPublic: e.target.checked })} className="rounded" />
                <span className="text-sm text-slate-700 dark:text-slate-300">Make public (shareable)</span>
              </label>
              <div className="flex gap-2">
                <button type="submit" disabled={status === 'saving'} className="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white py-2.5 rounded-lg font-medium">
                  {status === 'saving' ? 'Saving...' : (editing === 'new' ? 'Create Bot' : 'Save Changes')}
                </button>
                <button type="button" onClick={() => setEditing(null)} className="px-4 bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white py-2.5 rounded-lg font-medium hover:bg-slate-300 dark:hover:bg-slate-600">Cancel</button>
              </div>
              {status === 'error' && <p className="text-xs text-red-600">Save failed. Try again.</p>}
              {status === 'saved' && <p className="text-xs text-green-600">Saved!</p>}
            </form>
          </div>
        )}

        {!editing && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Your Bots</h3>
              <button onClick={startNew} className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-2 rounded-lg text-sm font-medium">
                <Bot className="w-4 h-4" /> New Bot
              </button>
            </div>

            {bots.length === 0 && (
              <div className="text-center py-12 bg-slate-50 dark:bg-slate-800 rounded-xl border border-dashed border-slate-300 dark:border-slate-600">
                <Bot className="w-12 h-12 text-slate-400 mx-auto mb-3" />
                <p className="text-slate-500 dark:text-slate-400">No custom bots yet. Create your first bot!</p>
              </div>
            )}

            <div className="space-y-2">
              {bots.map((bot) => (
                <div key={bot.id} className="flex items-center justify-between p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-indigo-300 dark:hover:border-indigo-800 transition group">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                      <FileText className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">{bot.name}</div>
                      {bot.description && <div className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[200px]">{bot.description}</div>}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-xs px-2 py-1 rounded-full ${bot.isPublic ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' : 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-400'}`}>{bot.isPublic ? 'Public' : 'Private'}</span>
                    <button onClick={() => editBot(bot)} className="p-2 text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400"><Save className="w-4 h-4" /></button>
                    <button onClick={() => runBot(bot)} className="p-2 text-slate-400 hover:text-green-600 dark:hover:text-green-400"><Play className="w-4 h-4" /></button>
                    <button onClick={() => deleteBot(bot.id)} className="p-2 text-slate-400 hover:text-red-600 dark:hover:text-red-400"><Trash2 className="w-4 h-4" /></button>
                    {bot.isPublic && <button className="p-2 text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"><Share2 className="w-4 h-4" /></button>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {!editing && (
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-500 dark:text-slate-400">
          Custom bots let you save system prompts and models for reusable tasks. Public bots can be shared with other users.
        </div>
      )}
    </div>
  );
}
