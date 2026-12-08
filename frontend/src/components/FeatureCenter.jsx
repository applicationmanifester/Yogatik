/**
 * Yogatik — Feature Center (P0-P4 Unified Hub)
 * Central dashboard providing access to all implemented feature domains.
 * Wires backend API routes → Zustand stores → React UI.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  useVoiceStore,
  useRAGStore,
  useWorkflowStore,
  useAutomationStore,
  useCollabStore,
  usePluginStore,
  useModelStore,
  useCodeStore,
  useAgenticCodeStore,
  useLipsyncStore,
  useAudioStudioStore,
  useKeyframeStore,
  useSyncStore,
  useEnterpriseStore,
  useTemplateStore,
  useCronStore,
  useBrowserAgentStore,
  useAgentTemplateStore,
} from '../stores';
import { audioStudioAPI } from '../apiClient';
import { textToAudioTool } from '../tools/textToAudio';
import { encodeAudioBlobToMp3 } from '../audio/encodeToMp3';

const FEATURES = [
  { id: 'voice', label: 'Voice & Audio Studio', icon: '🎙️', desc: 'Text-to-speech with available voices' },
  { id: 'rag', label: 'RAG / Knowledge Base', icon: '📚', desc: 'Document indexing & semantic search' },
  { id: 'workflow', label: 'Node Workflow Studio', icon: '🔗', desc: 'Visual node-graph automation' },
  { id: 'automation', label: 'OS Automation', icon: '🤖', desc: 'Macros, cron, browser agent' },
  { id: 'collab', label: 'Collaboration Rooms', icon: '👥', desc: 'Real-time multi-user rooms' },
  { id: 'plugins', label: 'Plugin Marketplace', icon: '🧩', desc: 'Third-party plugin registry' },
  { id: 'models', label: 'Model Marketplace', icon: '📦', desc: 'LLM, diffusion, TTS model catalog' },
  { id: 'code', label: 'Code Intelligence', icon: '💻', desc: 'Completions, refactor, symbols' },
  { id: 'agenticCode', label: 'Agentic Coding', icon: '🧑‍💻', desc: 'Autonomous pair programmer' },
  { id: 'lipsync', label: 'Lip-Sync Avatars', icon: '🗣️', desc: 'Audio/video mux; lip animation model not connected' },
  { id: 'audioStudio', label: 'Audio Studio', icon: '🎵', desc: 'MP3/WAV narration, music and ambience' },
  { id: 'keyframe', label: 'Keyframe / Video Extend', icon: '⏯️', desc: 'Video extension needs a compatible model service' },
  { id: 'sync', label: 'Cloud Sync', icon: '☁️', desc: 'Encrypted cross-device sync' },
  { id: 'enterprise', label: 'Enterprise Security', icon: '🔐', desc: 'Audit logs, RBAC, SSO' },
  { id: 'templates', label: 'Project Templates', icon: '🏗️', desc: 'One-click project scaffolding' },
  { id: 'cron', label: 'Scheduled Jobs', icon: '⏰', desc: 'Cron automation jobs' },
  { id: 'browserAgent', label: 'Browser Agent', icon: '🌐', desc: 'Autonomous web navigation' },
  { id: 'agentTemplate', label: 'Agent Swarms', icon: '🐝', desc: 'Multi-agent crew templates' },
];

export default function FeatureCenter() {
  const [activeFeature, setActiveFeature] = useState(null);

  const voice = useVoiceStore();
  const rag = useRAGStore();
  const workflow = useWorkflowStore();
  const automation = useAutomationStore();
  const collab = useCollabStore();
  const plugin = usePluginStore();
  const model = useModelStore();
  const code = useCodeStore();
  const agenticCode = useAgenticCodeStore();
  const sync = useSyncStore();
  const enterprise = useEnterpriseStore();
  const template = useTemplateStore();
  const cron = useCronStore();
  const browserAgent = useBrowserAgentStore();
  const agentTemplate = useAgentTemplateStore();

  useEffect(() => {
    voice.fetchVoices();
    rag.fetchDocuments();
    workflow.fetchWorkflows();
    automation.fetchMacros();
    automation.fetchCronJobs();
    collab.fetchRooms();
    plugin.fetchPlugins();
    model.fetchModels();
    cron.fetchJobs();
    agentTemplate.fetchTemplates();
    sync.fetchStatus();
    enterprise.fetchAuditLogs();
    enterprise.fetchRBAC();
    template.fetchTemplates();
  }, []);

  return (
    <div style={styles.container}>
      <header style={styles.header}>
        <h1 style={styles.title}>Yogatik Feature Center</h1>
        <p style={styles.subtitle}>
          A unified hub for Yogatik features. Some media tools need a configured local model or provider.
        </p>
      </header>

      <div style={styles.grid}>
        {FEATURES.map((f) => (
          <button
            key={f.id}
            onClick={() => setActiveFeature(activeFeature === f.id ? null : f.id)}
            style={{
              ...styles.card,
              ...(activeFeature === f.id ? styles.activeCard : {}),
            }}
          >
            <div style={styles.icon}>{f.icon}</div>
            <h3 style={styles.cardTitle}>{f.label}</h3>
            <p style={styles.cardDesc}>{f.desc}</p>
          </button>
        ))}
      </div>

      {activeFeature && (
        <div style={styles.detailPanel}>
          <button onClick={() => setActiveFeature(null)} style={styles.closeBtn}>
            ← Back
          </button>
          <FeatureDetail featureId={activeFeature} />
        </div>
      )}
    </div>
  );
}

function FeatureDetail({ featureId }) {
  const detailComponents = {
    voice: VoiceDetail,
    rag: RAGDetail,
    workflow: WorkflowDetail,
    automation: AutomationDetail,
    collab: CollabDetail,
    plugins: PluginDetail,
    models: ModelDetail,
    code: CodeDetail,
    agenticCode: AgenticCodeDetail,
    lipsync: LipsyncDetail,
    audioStudio: AudioStudioDetail,
    keyframe: KeyframeDetail,
    sync: SyncDetail,
    enterprise: EnterpriseDetail,
    templates: TemplateDetail,
    cron: CronDetail,
    browserAgent: BrowserAgentDetail,
    agentTemplate: AgentTemplateDetail,
  };

  const Comp = detailComponents[featureId];
  return Comp ? <Comp /> : <div>Feature not yet wired.</div>;
}

// ══════════════════════════════════════════════════════════════
// FEATURE DETAIL COMPONENTS
// ══════════════════════════════════════════════════════════

function VoiceDetail() {
  const store = useVoiceStore();
  const [text, setText] = useState('Hello from Yogatik AI');
  const [voiceName, setVoiceName] = useState('default');

  const handleSynthesize = async () => {
    try {
      await store.synthesize({ text, voice: voiceName });
    } catch (e) {
      alert(e.message);
    }
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🎙️ Voice & Audio Studio</h2>
      <p style={styles.detailP}>Text-to-speech with the available local and cloud voices.</p>
      <textarea
        style={styles.textarea}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Enter text to synthesize..."
      ></textarea>
      <select
        style={styles.select}
        value={voiceName}
        onChange={(e) => setVoiceName(e.target.value)}
      >
        <option value="default">Default Voice</option>
        <option value="alloy">Alloy (OpenAI)</option>
        <option value="nova">Nova (OpenAI)</option>
      </select>
      <button onClick={handleSynthesize} style={styles.button}>
        Synthesize Speech
      </button>
      <h3 style={styles.detailH3}>Available Voices ({store.voices.length})</h3>
      <ul style={styles.list}>
        {store.voices.map((v) => (
          <li key={v.id} style={styles.jobItem}>
            {v.name} ({v.provider})
          </li>
        ))}
      </ul>
      <h3 style={styles.detailH3}>Recent Jobs</h3>
      <ul style={styles.list}>
        {store.jobs.map((j) => (
          <li key={j.id} style={styles.jobItem}>
            <strong>{j.type.toUpperCase()}</strong>: {j.status}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RAGDetail() {
  const store = useRAGStore();
  const [query, setQuery] = useState('');

  const handleSearch = async () => {
    await store.searchDocuments(query);
  };

  const handleIndex = async () => {
    await store.indexDocument({
      content:
        'Yogatik is an autonomous AI engineering platform for desktop automation, multimedia generation, and collaborative workflows.',
      title: 'Yogatik Overview',
    });
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>📚 RAG / Knowledge Base</h2>
      <p style={styles.detailP}>Index documents and search them semantically</p>
      <button onClick={handleIndex} style={styles.button}>
        Index Sample Document
      </button>
      <input
        style={styles.input}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search your documents..."
      />
      <button onClick={handleSearch} style={styles.button}>
        Search
      </button>
      {store.isSearching && <span style={styles.detailP}>Searching...</span>}
      <h3 style={styles.detailH3}>Search Results</h3>
      <ul style={styles.list}>
        {store.searchResults.map((r) => (
          <li key={r.id} style={styles.resultItem}>
            <strong>{r.title}</strong> (score: {r.score}) — {r.snippet}
          </li>
        ))}
      </ul>
      <h3 style={styles.detailH3}>Indexed Documents ({store.documents.length})</h3>
      <ul style={styles.list}>
        {store.documents.map((d) => (
          <li key={d.id} style={styles.jobItem}>{d.title}</li>
        ))}
      </ul>
    </div>
  );
}

function WorkflowDetail() {
  const store = useWorkflowStore();
  const [name, setName] = useState('My Workflow');

  const handleCreate = async () => {
    await store.createWorkflow({ name, nodes: [], edges: [] });
  };

  const handleExecute = async (id) => {
    await store.executeWorkflow(id, {});
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🔗 Node Workflow Studio</h2>
      <p style={styles.detailP}>Visual node-graph automation engine</p>
      <input
        style={styles.input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Workflow name"
      />
      <button onClick={handleCreate} style={styles.button}>
        Create Workflow
      </button>
      <h3 style={styles.detailH3}>Workflows</h3>
      <ul style={styles.list}>
        {store.workflows.map((w) => (
          <li key={w.id} style={styles.jobItem}>
            {w.name} ({w.nodeCount} nodes)
            {' '}
            <button
              onClick={() => handleExecute(w.id)}
              style={{ ...styles.button, fontSize: '0.8rem', marginLeft: '0.5rem' }}
            >
              Execute
            </button>
          </li>
        ))}
      </ul>
      {store.isExecuting && <span style={styles.detailP}>Executing workflow...</span>}
      {store.executionResult && (
        <pre style={styles.pre}>
          Execution result:{' '}
          {JSON.stringify(store.executionResult, null, 2)}
        </pre>
      )}
    </div>
  );
}

function AutomationDetail() {
  const store = useAutomationStore();
  const [macroName, setMacroName] = useState('My Macro');

  const handleCreateMacro = async () => {
    await store.createMacro({
      name: macroName,
      steps: [{ action: 'click', selector: '#btn' }],
    });
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🤖 OS Automation</h2>
      <p style={styles.detailP}>Macro recorder, cron jobs, browser agent</p>
      <input
        style={styles.input}
        value={macroName}
        onChange={(e) => setMacroName(e.target.value)}
        placeholder="Macro name"
      />
      <button onClick={handleCreateMacro} style={styles.button}>
        Create Macro
      </button>
      <h3 style={styles.detailH3}>Macros ({store.macros.length})</h3>
      <ul style={styles.list}>
        {store.macros.map((m) => (
          <li key={m.id} style={styles.jobItem}>
            {m.name}
            {' '}
            <button
              onClick={() => store.executeMacro(m.id)}
              style={{ ...styles.button, fontSize: '0.8rem', marginLeft: '0.5rem' }}
            >
              Run
            </button>
          </li>
        ))}
      </ul>
      <h3 style={styles.detailH3}>Scheduled Cron Jobs ({store.cronJobs.length})</h3>
      <ul style={styles.list}>
        {store.cronJobs.map((j) => (
          <li key={j.id} style={styles.jobItem}>
            {j.name} — {j.cronPattern}
          </li>
        ))}
      </ul>
      {store.isExecutingMacro && <span style={styles.detailP}>Executing macro...</span>}
    </div>
  );
}

function CollabDetail() {
  const store = useCollabStore();
  const [roomName, setRoomName] = useState('Project Room');
  const [message, setMessage] = useState('');

  const handleCreateRoom = async () => {
    await store.createRoom({ name: roomName });
  };

  const handleSend = async () => {
    if (store.activeRoomId) {
      await store.sendMessage(store.activeRoomId, message);
    }
    setMessage('');
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>👥 Collaboration Rooms</h2>
      <p style={styles.detailP}>Real-time multi-user chat rooms</p>
      <input
        style={styles.input}
        value={roomName}
        onChange={(e) => setRoomName(e.target.value)}
        placeholder="Room name"
      />
      <button onClick={handleCreateRoom} style={styles.button}>
        Create Room
      </button>
      <h3 style={styles.detailH3}>Rooms ({store.rooms.length})</h3>
      <ul style={styles.list}>
        {store.rooms.map((r) => (
          <li key={r.id} style={styles.jobItem} onClick={() => store.selectRoom(r.id)}>
            {r.name} ({r.members?.length || 0} members)
          </li>
        ))}
      </ul>
      {store.activeRoomId && (
        <>
          <h4 style={styles.detailH4}>Room: {store.activeRoomId}</h4>
          <input
            style={styles.input}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Type a message..."
          />
          <button
            onClick={handleSend}
            style={styles.button}
            disabled={store.isSending}
          >
            {store.isSending ? 'Sending...' : 'Send'}
          </button>
          <ul style={styles.list}>
            {store.activeRoomMessages.map((m) => (
              <li key={m.id} style={styles.messageItem}>{m.text}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function PluginDetail() {
  const store = usePluginStore();
  const [name, setName] = useState('My Plugin');
  const [version, setVersion] = useState('1.0.0');

  const handleRegister = async () => {
    await store.registerPlugin({ name, version, capabilities: ['fs.read'] });
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🧩 Plugin Marketplace</h2>
      <p style={styles.detailP}>Register and manage third-party plugins</p>
      <input
        style={styles.input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Plugin name"
      />
      <input
        style={styles.input}
        value={version}
        onChange={(e) => setVersion(e.target.value)}
        placeholder="Version"
      />
      <button onClick={handleRegister} style={styles.button}>
        Register Plugin
      </button>
      <ul style={styles.list}>
        {store.plugins.map((p) => (
          <li key={p.id} style={styles.jobItem}>
            {p.name} v{p.version} — {p.status}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ModelDetail() {
  const store = useModelStore();

  const handleInstall = async (id) => {
    await store.installModel(id);
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>📦 Model Marketplace</h2>
      <p style={styles.detailP}>Browse and install LLM, diffusion, TTS models</p>
      <ul style={styles.list}>
        {store.models.map((m) => (
          <li key={m.id} style={styles.jobItem}>
            {m.name} ({m.type}, {m.sizeGB} GB)
            {!m.installed ? (
              <button
                onClick={() => handleInstall(m.id)}
                style={{ ...styles.button, fontSize: '0.8rem' }}
              >
                Install
              </button>
            ) : (
              <span style={{ color: '#4ade80' }}>(installed)</span>
            )}
          </li>
        ))}
      </ul>
      <h3 style={styles.detailH3}>Installed ({store.installedModels.length})</h3>
      <ul style={styles.list}>
        {store.installedModels.map((m) => (
          <li key={m.id} style={styles.jobItem}>
            {m.name}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CodeDetail() {
  const store = useCodeStore();
  const [codeInput, setCodeInput] = useState('const x = ');

  const handleComplete = async () => {
    await store.completeCode({
      filePath: 'example.js',
      content: codeInput,
      cursorPosition: codeInput.length,
    });
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>💻 Code Intelligence</h2>
      <p style={styles.detailP}>
        Inline completions, refactor suggestions, symbol lookup
      </p>
      <textarea
        style={styles.textarea}
        value={codeInput}
        onChange={(e) => setCodeInput(e.target.value)}
      ></textarea>
      <button onClick={handleComplete} style={styles.button}>
        Get Completion
      </button>
      {store.completion && (
        <pre style={styles.pre}>
          {JSON.stringify(store.completion, null, 2)}
        </pre>
      )}
    </div>
  );
}

function AgenticCodeDetail() {
  const store = useAgenticCodeStore();
  const [objective, setObjective] = useState('Build a login page');

  const handleCreate = async () => {
    await store.createSession({ objective });
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🧑‍💻 Agentic Coding</h2>
      <p style={styles.detailP}>
        Autonomous pair programmer — reads files, writes code, runs tests
      </p>
      <input
        style={styles.input}
        value={objective}
        onChange={(e) => setObjective(e.target.value)}
        placeholder="What should I build?"
      />
      <button onClick={handleCreate} style={styles.button}>
        Start Agentic Session
      </button>
      {store.isRunningStep && <span style={styles.detailP}>Agent working...</span>}
    </div>
  );
}

function LipsyncDetail() {
  const store = useLipsyncStore();

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🗣️ Lip-Sync Avatars</h2>
      <p style={styles.detailP}>
        The current backend can replace a video’s audio track. True mouth animation needs Wav2Lip, SadTalker, or a connected cloud provider and is not configured.
      </p>
      <ul style={styles.list}>
        {store.jobs.map((j) => (
          <li key={j.id} style={styles.jobItem}>{j.status}</li>
        ))}
      </ul>
    </div>
  );
}

function AudioStudioDetail() {
  const store = useAudioStudioStore();
  const [mode, setMode] = useState('music');
  const [audioType, setAudioType] = useState('music');
  const [prompt, setPrompt] = useState('Warm cinematic ambient soundtrack with soft strings and a gentle pulse');
  const [duration, setDuration] = useState(20);
  const [format, setFormat] = useState('mp3');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [audioUrl, setAudioUrl] = useState('');
  const [filename, setFilename] = useState('');
  const [musicReady, setMusicReady] = useState(null);
  const [musicChecking, setMusicChecking] = useState(false);

  const refreshMusicStatus = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.__YOGATIK_MEDIA__ : null;
    if (!bridge?.musicStatus) {
      setMusicReady(false);
      return;
    }
    setMusicChecking(true);
    try {
      const status = await bridge.musicStatus();
      setMusicReady(!!status?.running);
    } catch {
      setMusicReady(false);
    } finally {
      setMusicChecking(false);
    }
  }, []);

  useEffect(() => { refreshMusicStatus(); }, [refreshMusicStatus]);

  useEffect(() => () => {
    if (audioUrl.startsWith('blob:')) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  const handleGenerate = async () => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError('');
    setAudioUrl('');
    setFilename('');
    try {
      if (mode === 'voice') {
        const result = await textToAudioTool.execute({ text: prompt, output_format: format, engine: 'auto' });
        if (!result?.success || !result.audio_url) throw new Error(result?.error || 'Narration did not produce an audio file.');
        setAudioUrl(result.audio_url);
        setFilename(result.filename || `yogatik-narration.${format}`);
      } else {
        let blob;
        const mediaBridge = typeof window !== 'undefined' ? window.__YOGATIK_MEDIA__ : null;
        if (mediaBridge?.musicGenerate) {
          const result = await mediaBridge.musicGenerate({ prompt, durationSeconds: duration, genre: audioType === 'ambient' ? 'ambient' : '' });
          if (!result?.success || !result.bytes) throw new Error(result?.error || 'The local audio service returned no soundtrack.');
          const binary = atob(result.bytes);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          blob = new Blob([bytes], { type: result.mime || 'audio/wav' });
          if (result.filename) setFilename(result.filename);
        } else {
          const jobId = await store.generateAudio({ prompt, type: audioType, duration, genre: audioType === 'ambient' ? 'ambient' : '' });
          let job = null;
          for (let attempt = 0; attempt < 480; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 1000));
            job = await store.checkStatus(jobId);
            if (job?.status === 'completed' || job?.status === 'failed') break;
          }
          if (!job || job.status === 'failed') throw new Error(job?.error || 'Music generation failed. Check that the local MusicGen or Stable Audio service is running.');
          if (job.status !== 'completed' || !job.outputUrl) throw new Error('Music generation is still running. Reopen Audio Studio and check the job status.');
          blob = await audioStudioAPI.downloadOutput(job.outputUrl);
        }
        if (format === 'mp3' && blob.type !== 'audio/mpeg') blob = await encodeAudioBlobToMp3(blob);
        setAudioUrl(URL.createObjectURL(blob));
        setFilename(`yogatik-${audioType}-${Date.now()}.${format}`);
      }
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🎵 Audio Studio</h2>
      <p style={styles.detailP}>Generate narrated MP3/WAV files or original music and ambience.</p>
      <select style={styles.input} value={mode} onChange={(e) => setMode(e.target.value)}>
        <option value="music">Music / ambience (local MusicGen)</option>
        <option value="voice">Narration (Kokoro / ElevenLabs)</option>
      </select>
      {mode === 'music' && (
        <>
          <select style={styles.input} value={audioType} onChange={(e) => setAudioType(e.target.value)}>
            <option value="music">Music bed</option>
            <option value="ambient">Ambient bed</option>
          </select>
          <select style={styles.input} value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            <option value={10}>10 seconds</option><option value={20}>20 seconds</option><option value={30}>30 seconds</option><option value={60}>60 seconds</option>
          </select>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <p style={styles.detailP}>
              {musicReady === true
                ? 'Local music generation service is connected.'
                : musicReady === false
                  ? (typeof window !== 'undefined' && window.__YOGATIK_MEDIA__?.musicStatus
                    ? 'No local MusicGen/Stable Audio service is responding. Start the service, then check again.'
                    : 'Music uses the backend’s local MusicGen/Stable Audio service; availability is checked when you generate.')
                  : 'Checking the local audio service…'}
            </p>
            {typeof window !== 'undefined' && window.__YOGATIK_MEDIA__?.musicStatus && (
              <button type="button" style={styles.button} onClick={refreshMusicStatus} disabled={musicChecking}>
                {musicChecking ? 'Checking…' : 'Check service'}
              </button>
            )}
          </div>
        </>
      )}
      <textarea
        style={styles.textarea}
        rows={mode === 'voice' ? 4 : 3}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        placeholder={mode === 'voice' ? 'Text to narrate…' : 'Describe the soundtrack…'}
      />
      <select style={styles.input} value={format} onChange={(e) => setFormat(e.target.value)} aria-label="Output format">
        <option value="mp3">MP3 output</option><option value="wav">WAV output</option>
      </select>
      <button onClick={handleGenerate} style={styles.button} disabled={busy || !prompt.trim()}>
        {busy ? 'Generating…' : mode === 'voice' ? `Create ${format.toUpperCase()}` : 'Generate soundtrack'}
      </button>
      {error && <p role="alert" style={{ ...styles.detailP, color: '#b91c1c' }}>{error}</p>}
      {audioUrl && (
        <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
          <audio controls src={audioUrl} style={{ width: '100%' }} />
          <a href={audioUrl} download={filename} style={styles.button}>Download {filename}</a>
        </div>
      )}
      <p style={styles.detailP}>Dedicated text-to-SFX generation is not configured yet. Music prompts will never be returned as spoken words.</p>
    </div>
  );
}

function KeyframeDetail() {
  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>⏯️ Keyframe / Video Extend</h2>
      <p style={styles.detailP}>Video continuation is not configured yet. Yogatik will report this clearly instead of saving a placeholder clip.</p>
    </div>
  );
}

function SyncDetail() {
  const store = useSyncStore();

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>☁️ Cloud Sync</h2>
      <p style={styles.detailP}>Encrypted cross-device project sync</p>
      <p style={styles.detailP}>Sync enabled: {String(store.syncEnabled)}</p>
      <button
        onClick={() => store.toggleSync(!store.syncEnabled)}
        style={styles.button}
      >
        {store.syncEnabled ? 'Disable Sync' : 'Enable Sync'}
      </button>
    </div>
  );
}

function EnterpriseDetail() {
  const store = useEnterpriseStore();

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🔐 Enterprise Security</h2>
      <p style={styles.detailP}>Audit logs, RBAC, SSO integration</p>
      {store.rbac && (
        <>
          <p style={styles.detailP}>Role: {store.rbac.role}</p>
          <p style={styles.detailP}>
            Permissions: {(store.rbac.permissions || []).join(', ')}
          </p>
        </>
      )}
    </div>
  );
}

function TemplateDetail() {
  const store = useTemplateStore();
  const [projectName, setProjectName] = useState('MyProject');

  const handleScaffold = async (id) => {
    await store.scaffoldProject(id, { projectName });
  };

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🏗️ Project Templates</h2>
      <p style={styles.detailP}>One-click project scaffolding</p>
      <input
        style={styles.input}
        value={projectName}
        onChange={(e) => setProjectName(e.target.value)}
        placeholder="Project name"
      />
      <ul style={styles.list}>
        {store.templates.map((t) => (
          <li key={t.id} style={styles.jobItem}>
            {t.name}
            {' '}
            <button
              onClick={() => handleScaffold(t.id)}
              style={{ ...styles.button, fontSize: '0.8rem' }}
            >
              Scaffold
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CronDetail() {
  const store = useCronStore();

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>⏰ Scheduled Jobs</h2>
      <p style={styles.detailP}>
        Cron automation for LLM, workflow, video, audio jobs
      </p>
      <ul style={styles.list}>
        {store.jobs.map((j) => (
          <li key={j.id} style={styles.jobItem}>
            {j.name} — {j.cronPattern}
          </li>
        ))}
      </ul>
    </div>
  );
}

function BrowserAgentDetail() {
  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🌐 Browser Agent</h2>
      <p style={styles.detailP}>Autonomous web navigation and form filling</p>
    </div>
  );
}

function AgentTemplateDetail() {
  const store = useAgentTemplateStore();

  return (
    <div style={styles.detail}>
      <h2 style={styles.detailH2}>🐝 Agent Swarms</h2>
      <p style={styles.detailP}>
        Multi-agent crew templates (Movie Studio, Dev Crew, Research Crew)
      </p>
      <ul style={styles.list}>
        {store.templates.map((t) => (
          <li key={t.id} style={styles.jobItem}>{t.name}</li>
        ))}
      </ul>
    </div>
  );
}

// ════════════════════════════════════════════════════════
// STYLES (inline for portability)
// ═

const sharedButton = {
  backgroundColor: '#3b82f6',
  color: '#fff',
  border: 'none',
  padding: '0.6rem 1.2rem',
  borderRadius: '0.5rem',
  cursor: 'pointer',
  fontSize: '0.95rem',
};

const sharedInput = {
  padding: '0.6rem',
  borderRadius: '0.5rem',
  border: '1px solid #cbd5e1',
  fontSize: '0.95rem',
};

const sharedTextarea = {
 ...sharedInput,
 width:'100%',
 height:'100px',
 fontFamily:'inherit',
 resize:'vertical',
};

const sharedSelect = {...sharedInput};
const sharedListBase = { listStyle:'none', padding:'0', margin:'0.5rem 0' };
const sharedItemBase = { padding:'0.5rem', borderBottom:'1px solid #f1f5f9' };
const sharedJobBase = {...sharedItemBase, display:'flex', justifyContent:'space-between', alignItems:'center'};
const sharedPreBase = { backgroundColor:'#f1f5f9', padding:'1rem', borderRadius:'0.5rem', overflowX:'auto' };

const styles = {
  container: {
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    padding: '2rem',
    maxWidth: '1200px',
    margin: '0 auto',
    backgroundColor: '#f8fafc',
    minHeight: '100vh',
  },
  header: {
    marginBottom: '2rem',
    paddingBottom: '1rem',
    borderBottom: '1px solid #e2e8f0',
  },
  title: {
    fontSize: '2rem',
    margin: '0',
    color: '#1e293b',
  },
  subtitle: {
    color: '#64748b',
    marginTop: '0.5rem',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
    gap: '1rem',
    marginBottom: '2rem',
  },
  card: {
    backgroundColor: '#ffffff',
    border: '1px solid #e2e8f0',
    borderRadius: '0.75rem',
    padding: '1.5rem',
    cursor: 'pointer',
    transition: 'all 0.2s',
    textAlign: 'left',
    WebkitAppearance:'none',
   },
   activeCard:{
   borderColor:'#3b82f6',
   backgroundColor:'#eff6ff',
   boxShadow:'04px6px-1pxrgba(59,130,246,0.1)',
   },
   icon:{fontSize:'2rem',marginBottom:'0.75rem',display:'block'},
   cardTitle:{margin:'000.5rem',fontSize:'1.125rem',color:'#1e293b'},
   cardDesc:{margin:'0',fontSize:'0.875rem',color:'#64748b',lineHeight:'1.5'},
   detailPanel:{backgroundColor:'#ffffff',borderRadius:'0.75rem',padding:'1.5rem',marginTop:'1rem',border:'1pxsolid#e2e8f0'},
   closeBtn:{backgroundColor:'#ef4444',color:'#fff',border:'none',padding:'0.5rem1rem',borderRadius:'0.5rem',cursor:'pointer',marginBottom:'1rem'},
   detail:{},
   detailH2:{marginTop:'0',fontSize:'1.5rem',color:'#1e293b'},
   detailP:{color:'#64748b',marginBottom:'1rem'},
   detailH3:{fontSize:'1rem',color:'#475569',marginBottom:'0.5rem'},
   detailH4:{fontSize:'0.9rem',color:'#475569',marginBottom:'0.5rem'},
   button:{...sharedButton},
   input:{...sharedInput},
   textarea:{...sharedTextarea},
   select:{...sharedSelect},
   list:{...sharedListBase},
   jobItem:{...sharedJobBase},
   resultItem:{...sharedItemBase},
   messageItem:{...sharedItemBase},
   pre:{...sharedPreBase},
};

Object.assign(styles.card,{...sharedInput?{}:{}});
