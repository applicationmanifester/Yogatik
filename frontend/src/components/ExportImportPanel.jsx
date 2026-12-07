/**
 * ExportImportPanel.jsx — Conversation export / import UI.
 *
 * Reuses chatExport.js for the actual serialisation and exposes two actions:
 *   • Export current conversation to a .json file (download)
 *   • Import a previously exported conversation from a .json file
 *
 * All file I/O happens on-device — nothing is uploaded anywhere.
 */

import React, { useState, useCallback } from 'react';
import { exportConversation, importConversation } from '../chatExport';
import { sanitise } from '../security';

export function ExportImportPanel({ onImported }) {
  const [status, setStatus] = useState(null); // 'success' | 'error' | null
  const [message, setMessage] = useState('');
  const [importing, setImporting] = useState(false);

  const handleExport = useCallback(() => {
    try {
      const blob = exportConversation();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `yogatik-conversation-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setStatus('success');
      setMessage('Conversation exported successfully.');
      setTimeout(() => setStatus(null), 4000);
    } catch (err) {
      setStatus('error');
      setMessage('Export failed: ' + sanitise(String(err.message)));
      setTimeout(() => setStatus(null), 4000);
    }
  }, []);

  const handleImport = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setImporting(true);
      try {
        const text = await file.text();
        const result = await importConversation(text);
        if (result.ok) {
          onImported?.(result.conversation);
          setStatus('success');
          setMessage('Conversation imported — ' + result.messageCount + ' messages restored.');
        } else {
          setStatus('error');
          setMessage('Import failed: ' + sanitise(String(result.reason)));
        }
      } catch (err) {
        setStatus('error');
        setMessage('Import failed: ' + sanitise(String(err.message)));
      } finally {
        setImporting(false);
        e.target.value = '';
        setTimeout(() => setStatus(null), 4000);
      }
    },
    [onImported]
  );

  const alertBox =
    status && (
      <div
        className={
          'fixed bottom-4 right-4 px-4 py-3 rounded-lg shadow-lg border ' +
          (status === 'success'
            ? 'bg-green-900/90 text-green-100 border-green-500'
            : 'bg-red-900/90 text-red-100 border-red-500')
        }
        role="alert"
      >
        {message}
      </div>
    );

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={handleExport}
        className="px-4 py-2 bg-slate-800 text-white rounded hover:bg-slate-700 transition flex items-center gap-2"
        title="Export conversation to JSON"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
        </svg>
        Export
      </button>

      <label className="px-4 py-2 bg-slate-800 text-white rounded hover:bg-slate-700 transition flex items-center gap-2 cursor-pointer">
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
        </svg>
        Import
        <input
          type="file"
          accept=".json"
          onChange={handleImport}
          className="hidden"
          disabled={importing}
        />
      </label>

      {alertBox}
    </div>
  );
}
