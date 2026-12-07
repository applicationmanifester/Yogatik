/**
 * ChatComposer — bottom input bar for the chat UI.
 *
 * Features:
 *   • Multi-line text input with auto-resize
 *   • File attachment (image / PDF / code) — shows attached file chips
 *   • Voice input button (delegates to VoiceDictationButton if available)
 *   • Slash command menu triggered by typing `/` at start of line
 *   • Model selector dropdown
 *   • Send button (disabled when empty)
 *
 * Props:
 *   value          — current input text (controlled)
 *   onChange       — (text) => void
 *   onSend         — (text, files) => void — called when user sends
 *   onAttach       — (FileList) => void — called when user picks files
 *   onSlashCommand — (command) => void — called when user selects a slash command
 *   disabled       — whether input is disabled (e.g. while streaming)
 *   attachments    — array of attached files { id, name, type, size, url }
 *   onRemoveAttachment — (id) => void
 *   models         — array of { id, name }
 *   selectedModel  — current model id
 *   onModelChange  — (modelId) => void
 *   voiceEnabled   — whether voice input is available
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  generateImageApi,
  generateVideoApi,
  getGenerationStatus,
  fetchGenerationOutput,
} from '../api';
import { Image, Video, RefreshCw, X, Play } from 'lucide-react';

export default function ChatComposer({
  value = '',
  onChange,
  onSend,
  onAttach,
  onSlashCommand,
  disabled = false,
  attachments = [],
  onRemoveAttachment,
  models = [],
  selectedModel,
  onModelChange,
  voiceEnabled = true,
}) {
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const slashAnchorRef = useRef(null);
  const textareaRef = useRef(null);

  // ── Generation panel state ──
  const [showGenPanel, setShowGenPanel] = useState(false);
  const [genType, setGenType] = useState('image');
  const [genPrompt, setGenPrompt] = useState('');
  const [genModel, setGenModel] = useState(genType === 'image' ? 'sd15' : 'svd_xt');
  const [genLoading, setGenLoading] = useState(false);
  const [genJobId, setGenJobId] = useState(null);
  const [genResult, setGenResult] = useState(null);
  const [genStatusText, setGenStatusText] = useState('');

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [value]);

  const handleKeyDown = (e) => {
    // Enter sends (Shift+Enter = newline)
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (onSend && value.trim()) onSend(value.trim(), attachments);
      return;
    }

    // `/` at start of line opens slash menu
    if (e.key === '/' && !showSlashMenu && (e.target.selectionStart === 0 || value.slice(0, e.target.selectionStart).trim() === '')) {
      e.preventDefault();
      setShowSlashMenu(true);
    }

    // Escape closes slash menu
    if (e.key === 'Escape') setShowSlashMenu(false);
  };

  const handleChange = (e) => {
    const text = e.target.value;
    if (onChange) onChange(text);

    // Close slash menu if user types non-slash char after opening
    if (showSlashMenu && !text.trim().startsWith('/')) {
      setShowSlashMenu(false);
    }
  };

  const handleFileInputChange = (e) => {
    if (e.target.files && e.target.files.length > 0 && onAttach) {
      onAttach(e.target.files);
    }
    e.target.value = ''; // reset so same file can be re-selected
  };

  const removeAttachment = (id) => {
    if (onRemoveAttachment) onRemoveAttachment(id);
  };

  const handleModelChange = (e) => {
    if (onModelChange) onModelChange(e.target.value);
  };

  const canSend = value.trim().length > 0 || attachments.length > 0;

  /* ──────── generation handlers ──────── */
  const handleGenerate = useCallback(async () => {
    if (!genPrompt.trim()) return;
    setGenLoading(true);
    setGenResult(null);
    setGenStatusText('');

    try {
      if (genType === 'image') {
        const resp = await generateImageApi({
          prompt: genPrompt,
          model: genModel,
          width: 512,
          height: 512,
          steps: 20,
        });
        if (resp.jobId) {
          setGenJobId(resp.jobId);
          setGenStatusText('Generation started — downloading model if needed, this may take a while…');
          pollGenerationStatus(resp.jobId);
        } else {
          setGenStatusText('Unexpected response from server');
          setGenLoading(false);
        }
      } else {
        const resp = await generateVideoApi({
          prompt: genPrompt,
          model: genModel,
          frames: 25,
          fps: 8,
          steps: 25,
        });
        if (resp.jobId) {
          setGenJobId(resp.jobId);
          setGenStatusText('Video generation started — this may take several minutes…');
          pollGenerationStatus(resp.jobId);
        } else {
          setGenStatusText('Unexpected response from server');
          setGenLoading(false);
        }
      }
    } catch (err) {
      console.error('Generation error:', err);
      setGenStatusText(`Error: ${err.message}`);
      setGenLoading(false);
    }
  }, [genPrompt, genType, genModel]);

  const pollGenerationStatus = useCallback(async (jobId) => {
    let attempts = 0;
    const maxAttempts = 60; // up to ~5 minutes at 5s intervals

    const tick = async () => {
      attempts += 1;
      try {
        const status = await getGenerationStatus(jobId);
        if (status.status === 'completed') {
          setGenLoading(false);
          const result = status.result || {};
          setGenResult(result);

          // Send generated media back via onSend
          if (result.outputs && result.outputs.length > 0) {
            const filename = result.outputs[0].split('/').pop();
            const mediaUrl = `/v1/generate/output/${filename}`;
            if (onSend) {
              onSend(
                genPrompt,
                [],
                genType === 'image'
                  ? { generatedImage: mediaUrl, generationPrompt: genPrompt, generationModel: genModel, nsfwContentDetected: result.nsfw_content_detected }
                  : { generatedVideo: mediaUrl, generationPrompt: genPrompt, generationModel: genModel, nsfwContentDetected: result.nsfw_content_detected }
              );
            }
          }
          setGenJobId(null);
          setShowGenPanel(false);
        } else if (status.status === 'failed') {
          setGenLoading(false);
          setGenStatusText(`Generation failed: ${status.error || 'Unknown error'}`);
          setGenJobId(null);
        } else {
          setGenStatusText(`Processing… (${Math.min(attempts * 5, 300)}s elapsed)`);
          if (attempts < maxAttempts) {
            setTimeout(tick, 5000);
          } else {
            setGenLoading(false);
            setGenStatusText('Generation taking longer than expected. Check status manually.');
            setGenJobId(null);
          }
        }
      } catch (err) {
        console.error('Status poll error:', err);
        if (attempts < maxAttempts) {
          setTimeout(tick, 5000);
        } else {
          setGenLoading(false);
          setGenJobId(null);
        }
      }
    };

    tick();
  }, []);

  const closeGenPanel = () => {
    setShowGenPanel(false);
    setGenResult(null);
    setGenJobId(null);
  };

  return (
    <div className="chat-composer" style={{
      borderTop: '1px solid #e5e7eb',
      display: 'flex', flexDirection: 'column', gap: 10,
      padding: '12px 16px', background: '#fff', color: '#111',
    }}>
      {/* Attached file chips */}
      {attachments.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {attachments.map((file) => (
            <div key={file.id} style={{
              display: 'flex', alignItems: 'center', gap: 6,
              background: '#f3f4f6', borderRadius: 20, padding: '4px 10px',
              border: '1px solid #e5e7eb',
            }}>
              <span style={{ fontSize: 12 }}>
                {file.type.startsWith('image/') ? '🖼️' : file.type === 'application/pdf' ? '📄' : '📄'}
              </span>
              <span style={{ fontSize: 12, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 180 }}>
                {file.name}
              </span>
              <button
                onClick={() => removeAttachment(file.id)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', padding: 0, fontSize: 14 }}
                title="Remove"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
        {/* Slash command menu */}
        {showSlashMenu && slashAnchorRef.current && (
          <div style={{
            position: 'absolute', bottom: 70, left: 0, right: 0,
            background: '#fff', border: '1px solid #e5e7eb', borderRadius: 8,
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)', zIndex: 50,
            maxHeight: 200, overflowY: 'auto',
          }}>
            <div style={{ padding: 6 }}>
              <div style={{ fontSize: 11, color: '#9ca3af', padding: '4px 8px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Slash commands</div>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {['/help', '/summarize', '/explain', '/code', '/translate', '/rewrite', '/clear'].map((cmd) => (
                  <button
                    key={cmd}
                    onClick={() => { if (onSlashCommand) onSlashCommand(cmd); setShowSlashMenu(false); }}
                    style={{ width: '100%', padding: '8px 12px', textAlign: 'left', border: 'none', background: 'none', cursor: 'pointer', fontSize: 13, color: '#374151' }}
                  >
                    <span style={{ fontWeight: 600, color: '#2563eb', marginRight: 8 }}>{cmd.split(' ')[0]}</span>
                    {cmd.slice(1)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Model selector */}
        {models.length > 0 && (
          <select
            value={selectedModel || ''}
            onChange={handleModelChange}
            disabled={disabled}
            style={{
              padding: '6px 10px', borderRadius: 8, border: '1px solid #d1d5db',
              background: '#f9fafb', fontSize: 13, minWidth: 130,
            }}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        )}

        {/* Textarea */}
        <div style={{ flex: 1, position: 'relative' }}>
          <textarea
            ref={textareaRef}
            placeholder={disabled ? 'Waiting for response…' : 'Type a message…'}
            value={value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            rows={1}
            style={{
              width: '100%', minHeight: 36, maxHeight: 140,
              padding: '10px 12px', borderRadius: 10, border: '1px solid #d1d5db',
              background: '#f9fafb', fontSize: 14, resize: 'none',
              fontFamily: 'inherit', outline: 'none',
            }}
          />
        </div>

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: 6 }}>
          <label style={{ cursor: 'pointer', margin: 0 }}>
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.js,.ts,.tsx,.jsx,.py,.html,.css,.json,.txt,.md"
              multiple
              onChange={handleFileInputChange}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              onClick={(e) => { e.preventDefault(); e.currentTarget.querySelector('input').click(); }}
              disabled={disabled}
              style={{
                width: 36, height: 36, borderRadius: 10, border: '1px solid #d1d5db',
                background: disabled ? '#e5e7eb' : '#f9fafb',
                cursor: disabled ? 'not-allowed' : 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 16, color: disabled ? '#9ca3af' : '#374151',
              }}
              title="Attach files"
            >
              📎
            </button>
          </label>

          {voiceEnabled && (
            <button
              type="button"
              disabled={disabled}
              style={{
                width: 36, height: 36, borderRadius: 10, border: '1px solid #d1d5db',
                background: disabled ? '#e5e7eb' : '#f9fafb',
                cursor: disabled ? 'not-allowed' : 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 16, color: disabled ? '#9ca3af' : '#374151',
              }}
              title="Voice input"
            >
              🎤
            </button>
          )}

          {/* Generate image/video button */}
          <button
            type="button"
            disabled={disabled}
            onClick={() => setShowGenPanel(!showGenPanel)}
            style={{
              width: 36, height: 36, borderRadius: 10, border: '1px solid #d1d5db',
              background: disabled ? '#e5e7eb' : '#f9fafb',
              cursor: disabled ? 'not-allowed' : 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 16, color: disabled ? '#9ca3af' : '#374151',
            }}
            title={showGenPanel ? 'Close generation panel' : 'Generate image or video'}
          >
            {showGenPanel ? <X size={16} /> : <Image size={16} />}
          </button>

          <button
            type="button"
            onClick={() => { if (onSend && value.trim()) onSend(value.trim(), attachments); }}
            disabled={disabled || !canSend}
            style={{
              padding: '0 20px', borderRadius: 10, border: 'none',
              background: disabled || !canSend ? '#d1d5db' : '#2563eb',
              color: '#fff', fontSize: 14, fontWeight: 600,
              cursor: disabled || !canSend ? 'not-allowed' : 'pointer',
            }}
          >
            Send
          </button>
        </div>
      </div>

    {/* Generation panel */}
    {showGenPanel && (
      <div style={{
        borderTop: '1px solid #e5e7eb',
        padding: '12px 16px', background: '#fff', color: '#111',
        display: 'flex', flexDirection: 'column', gap: 10,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>{genType === 'image' ? '🎨 Generate Image' : '🎬 Generate Video'}</span>
          <button
            type="button"
            onClick={closeGenPanel}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6b7280', fontSize: 12 }}
          >
            Close
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <label style={{ fontSize: 12, color: '#6b7280' }}>Type:</label>
          <button
            type="button"
            onClick={() => setGenType('image')}
            style={{
              flex: 1, padding: '6px 10px', borderRadius: 6,
              border: `1px solid ${genType === 'image' ? '#2563eb' : '#d1d5db'}`,
              background: genType === 'image' ? '#eff6ff' : '#f9fafb',
              color: genType === 'image' ? '#2563eb' : '#374151',
              cursor: 'pointer', fontSize: 13,
            }}
          >
            <Image size={14} /> Image
          </button>
          <button
            type="button"
            onClick={() => setGenType('video')}
            style={{
              flex: 1, padding: '6px 10px', borderRadius: 6,
              border: `1px solid ${genType === 'video' ? '#2563eb' : '#d1d5db'}`,
              background: genType === 'video' ? '#eff6ff' : '#f9fafb',
              color: genType === 'video' ? '#2563eb' : '#374151',
              cursor: 'pointer', fontSize: 13,
            }}
          >
            <Video size={14} /> Video
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 12, color: '#6b7280' }}>Prompt</label>
          <textarea
            value={genPrompt}
            onChange={(e) => setGenPrompt(e.target.value)}
            placeholder={`Describe the ${genType} you want to generate…`}
            rows={2}
            disabled={genLoading}
            style={{
              width: '100%', padding: '8px 10px', borderRadius: 8,
              border: '1px solid #d1d5db', background: genLoading ? '#f3f4f6' : '#fff',
              fontSize: 13, resize: 'vertical',
            }}
          />
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <label style={{ fontSize: 12, color: '#6b7280', minWidth: 50 }}>Model:</label>
          <select
            value={genModel}
            onChange={(e) => setGenModel(e.target.value)}
            disabled={genLoading}
            style={{
              padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db',
              background: '#fff', fontSize: 13, flex: 1,
            }}
          >
            {genType === 'image'
              ? ['sd15'].map(m => <option key={m} value={m}>{m.toUpperCase()}</option>)
              : ['svd_xt'].map(m => <option key={m} value={m}>{m.toUpperCase()}</option>)}
          </select>
        </div>

        {genStatusText && (
          <div style={{
            padding: '8px 10px', borderRadius: 8,
            background: genStatusText.includes('Error') || genStatusText.includes('failed')
              ? '#fef2f2' : '#fef3c7',
            color: genStatusText.includes('Error') || genStatusText.includes('failed')
              ? '#991b1b' : '#92400e',
            fontSize: 12, border: `1px solid ${
              genStatusText.includes('Error') || genStatusText.includes('failed')
                ? '#fecaca' : '#fcd34d'
            }`,
          }}>
            {genStatusText}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={genLoading || !genPrompt.trim()}
            style={{
              flex: 1, padding: '8px 14px', borderRadius: 8, border: 'none',
              background: genLoading || !genPrompt.trim() ? '#9ca3af' : '#2563eb',
              color: '#fff', fontSize: 13, fontWeight: 600,
              cursor: genLoading || !genPrompt.trim() ? 'not-allowed' : 'pointer',
            }}
          >
            {genLoading ? 'Generating…' : 'Generate'}
          </button>
          {genJobId && (
            <button
              type="button"
              onClick={() => {
                setShowGenPanel(false);
                setGenJobId(null);
              }}
              style={{
                padding: '8px 14px', borderRadius: 8, border: '1px solid #d1d5db',
                background: '#fff', color: '#374151', fontSize: 13,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
          )}
        </div>

        {genResult && (
          <div style={{
            padding: '10px 12px', borderRadius: 8, border: '1px solid #e5e7eb',
            background: '#f9fafb',
          }}>
            <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 6 }}>
              Completed in {genResult.seconds?.toFixed?.(1) || 0}s • Model: {genResult.model_used || genModel}
              {genResult.nsfw_content_detected && (
                <span style={{ color: '#dc2626', marginLeft: 8 }}>⚠️ Content filtered — fallback applied</span>
              )}
            </div>
            {genResult.outputs && genResult.outputs.length > 0 && (
              <div style={{ fontSize: 12, color: '#374151' }}>
                Output:{' '}
                {genResult.outputs.map((p, i) => (
                  <span key={i} style={{ marginLeft: 4 }}>{p.split('/').pop()}</span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    )}
    </div>
  );
}
