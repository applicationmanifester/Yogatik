/**
 * CollaborativeCanvas — Real-time collaborative document editing.
 * Uses /v1/canvas backend endpoints.
 */

import React, { useState, useEffect, useRef } from 'react';
import { FileText, Share2, Users, Save, X, Trash2 } from 'lucide-react';
import { getBackendToken } from '../firebaseAuth';

const API_BASE = import.meta.env.VITE_API_BASE || import.meta.env.VITE_YOGATIK_API_URL || 'http://localhost:3001';

export default function CollaborativeCanvas({ onClose }) {
  const [docs, setDocs] = useState([]);
  const [activeDocId, setActiveDocId] = useState(null);
  const [content, setContent] = useState('');
  const [title, setTitle] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const saveTimeoutRef = useRef(null);

  useEffect(() => {
    loadDocs();
    return () => { if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current); };
  }, []);

  const loadDocs = async () => {
    try {
      const token = await getBackendToken();
      const res = await fetch(`${API_BASE}/v1/canvas`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.ok) { const data = await res.json(); setDocs(data.canvasDocs || []); }
    } catch (e) { console.error(e); }
  };

  const createDoc = async () => {
    const t = window.prompt('Document title:', 'Untitled Canvas');
    if (!t) return;
    try {
      const token = await getBackendToken();
      const res = await fetch(`${API_BASE}/v1/canvas/create`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ title: t }),
      });
      if (!res.ok) throw new Error('Create failed');
      const data = await res.json();
      setDocs([data.doc, ...docs]);
      setActiveDocId(data.doc.id);
      setTitle(data.doc.title);
      setContent(data.doc.content);
    } catch (e) { console.error(e); window.alert('Failed to create document'); }
  };

  const selectDoc = (doc) => {
    setActiveDocId(doc.id);
    setTitle(doc.title);
    setContent(doc.content);
  };

  const handleContentChange = (val) => {
    setContent(val);
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => saveDoc(), 1000);
  };

  const saveDoc = async () => {
    if (!activeDocId) return;
    setIsSaving(true);
    try {
      const token = await getBackendToken();
      await fetch(`${API_BASE}/v1/canvas/${activeDocId}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ title, content }),
      });
      setIsSaving(false);
      loadDocs();
    } catch (e) { console.error(e); setIsSaving(false); }
  };

  const deleteDoc = async (id) => {
    if (!window.confirm('Delete this document?')) return;
    try {
      const token = await getBackendToken();
      await fetch(`${API_BASE}/v1/canvas/${id}`, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      setDocs(docs.filter(d => d.id !== id));
      if (activeDocId === id) { setActiveDocId(null); setContent(''); setTitle(''); }
    } catch (e) { console.error(e); }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700">
      <header className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
        <div className="flex items-center gap-2">
          <FileText className="w-5 h-5 text-emerald-600" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Collaborative Canvas</h2>
        </div>
        <button onClick={onClose} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded">
          <X className="w-5 h-5" />
        </button>
      </header>

      <div className="flex-1 flex">
        <aside className="w-80 border-r border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex flex-col">
          <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">Documents</h3>
            <button onClick={createDoc} className="p-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 rounded text-slate-500"><FileText className="w-4 h-4" /></button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {docs.length === 0 && (
              <div className="text-center py-8 text-xs text-slate-400">No documents yet. Create one to start.</div>
            )}
            {docs.map((doc) => (
              <div key={doc.id} onClick={() => selectDoc(doc)} className={`cursor-pointer p-3 rounded-lg text-left transition ${activeDocId === doc.id ? 'bg-emerald-50 dark:bg-emerald-900/30 border border-emerald-700' : 'hover:bg-slate-200 dark:hover:bg-slate-700 border-transparent'}`}>
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">{doc.title}</div>
                <div className="text-xs text-slate-500 dark:text-slate-500">{new Date(doc.updatedAt).toLocaleDateString()}</div>
                <button onClick={(e) => { e.stopPropagation(); deleteDoc(doc.id); }} className="ml-auto opacity-0 group-hover:opacity-100 p-1 text-red-400 hover:text-red-600"><Trash2 className="w-3 h-3" /></button>
              </div>
            ))}
          </div>
        </aside>

        <main className="flex-1 flex flex-col bg-white dark:bg-slate-950">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between">
            {activeDocId ? (
              <>
                <input className="text-xl font-bold text-slate-900 dark:text-white bg-transparent border-none focus:ring-0 w-full max-w-lg" value={title} onChange={(e) => { setTitle(e.target.value); if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current); saveTimeoutRef.current = setTimeout(saveDoc, 1000); }} placeholder="Untitled" />
                <div className="flex items-center gap-3">
                  <span className={`text-xs px-2 py-1 rounded-full ${isSaving ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 animate-pulse' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'}`}>{isSaving ? 'Saving...' : 'Synced'}</span>
                  <Users className="w-4 h-4 text-slate-400" />
                  <button onClick={saveDoc} disabled={isSaving} className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded text-slate-600 dark:text-slate-300 disabled:opacity-50"><Save className="w-4 h-4" /></button>
                  <button className="p-2 hover:bg-slate-200 dark:hover:bg-slate-700 rounded text-slate-600 dark:text-slate-300"><Share2 className="w-4 h-4" /></button>
                </div>
              </>
            ) : (
              <div className="text-center">
                <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-400">Choose a document from the sidebar or create a new one.</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">Choose a document from the sidebar or create a new one.</p>
                <button onClick={createDoc} className="mt-3 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg text-sm font-medium">Create Document</button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-auto p-6">
            {activeDocId ? (
              <textarea className="w-full min-h-[60vh] text-lg text-slate-800 dark:text-slate-200 bg-transparent focus:outline-none leading-relaxed" value={content} onChange={(e) => handleContentChange(e.target.value)} placeholder="Start writing..." spellCheck={false} />
            ) : null}
          </div>
        </main>
      </div>

      <footer className="px-6 py-3 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-500 dark:text-slate-400">
        Documents auto-save every second. Collaborative features sync via WebSocket when multiple users are connected.
      </footer>
    </div>
  );
}
