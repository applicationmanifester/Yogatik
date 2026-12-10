import React, { useState, useEffect } from 'react';
import {
  Plus,
  Download,
  RefreshCw,
  CheckCircle,
  XCircle,
  Package,
  Play,
  Stop,
  Wifi,
  CloudDownload,
  AlertTriangle,
  Info,
  Settings,
  GitBranch,
  Zap,
  Database,
  Search,
} from 'lucide-react';

const CATEGORIES = [
  'All',
  'Animation',
  'Audio',
  'Automation',
  'Browser',
  'Code',
  'RAG',
  'Workflow',
  'Voice',
  'MCP',
];

const INITIAL_PLUGINS = [
  {
    id: 'yogatik-animation-studio',
    name: 'Animation Studio',
    version: '2.4.0',
    author: 'Yogatik Labs',
    description: 'ComfyUI-based keyframe animation with lip-sync and local video generation.',
    category: 'Animation',
    downloads: 12400,
    rating: 4.8,
    capabilities: ['video.generate', 'keyframes.create', 'lipsync.apply'],
    installed: false,
    official: true,
  },
  {
    id: 'yogatik-workflow-builder',
    name: 'Visual Workflow Builder',
    version: '1.8.0',
    author: 'Yogatik Labs',
    description: 'Drag-and-drop agent workflow composition with MCP server integration.',
    category: 'Workflow',
    downloads: 8900,
    rating: 4.6,
    capabilities: ['workflow.create', 'mcp.connect', 'agent.compose'],
    installed: false,
    official: true,
  },
  {
    id: 'yogatik-rag-enhancer',
    name: 'RAG Enhancer',
    version: '3.1.2',
    author: 'Yogatik Labs',
    description: 'Hybrid BM25 + dense search with source citations and document persistence.',
    category: 'RAG',
    downloads: 15600,
    rating: 4.9,
    capabilities: ['rag.index', 'rag.search', 'rag.cite'],
    installed: false,
    official: true,
  },
  {
    id: 'yogatik-voice-cloner',
    name: 'Voice Cloner',
    version: '2.0.1',
    author: 'Yogatik Labs',
    description: 'Multi-speaker TTS with ElevenLabs/Kokoro voice cloning.',
    category: 'Voice',
    downloads: 7300,
    rating: 4.5,
    capabilities: ['tts.generate', 'voice.clone', 'audio.edit'],
    installed: false,
    official: true,
  },
  {
    id: 'yogatik-browser-agent',
    name: 'Browser Agent',
    version: '1.5.0',
    author: 'Yogatik Labs',
    description: 'Web automation and browser control for agentic tasks.',
    category: 'Browser',
    downloads: 6200,
    rating: 4.3,
    capabilities: ['browser.navigate', 'browser.click', 'browser.extract'],
    installed: false,
    official: true,
  },
  {
    id: 'yogatik-code-agent',
    name: 'Code Agent',
    version: '2.2.0',
    author: 'Yogatik Labs',
    description: 'Agentic code generation, refactoring, and self-healing loops.',
    category: 'Code',
    downloads: 18900,
    rating: 4.7,
    capabilities: ['code.generate', 'code.refactor', 'code.heal'],
    installed: false,
    official: true,
  },
];

export default function PluginMarketplace() {
  const [plugins, setPlugins] = useState(INITIAL_PLUGINS);
  const [category, setCategory] = useState('All');
  const [search, setSearch] = useState('');
  const [installing, setInstalling] = useState(new Set());
  const [installedPlugins, setInstalledPlugins] = useState(new Set());
  const [notifications, setNotifications] = useState([]);

  useEffect(() => {
    // Load installed plugins from localStorage
    const stored = localStorage.getItem('yogatik-installed-plugins');
    if (stored) {
      try {
        setInstalledPlugins(new Set(JSON.parse(stored)));
      } catch (_e) {}
    }
  }, []);

  const filteredPlugins = plugins.filter((p) => {
    const matchesCategory = category === 'All' || p.category === category;
    const matchesSearch =
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.description.toLowerCase().includes(search.toLowerCase()) ||
      p.author.toLowerCase().includes(search.toLowerCase());
    return matchesCategory && matchesSearch;
  });

  const handleInstall = async (plugin) => {
    if (installing.has(plugin.id)) return;
    setInstalling((prev) => new Set([...prev, plugin.id]));

    try {
      const res = await fetch(`${window.location.origin}/api/v1/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: plugin.id,
          version: plugin.version,
          description: plugin.description,
          capabilities: plugin.capabilities,
          author: plugin.author,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setInstalledPlugins((prev) => new Set([...prev, data.id]));
        localStorage.setItem(
          'yogatik-installed-plugins',
          JSON.stringify([...installedPlugins, data.id])
        );
        setNotifications((prev) => [
          ...prev,
          { id: Date.now(), type: 'success', message: `Installed ${plugin.name} v${plugin.version}` },
        ]);
        setTimeout(() => setNotifications((prev) => prev.filter((n) => n.id !== Date.now())), 5000);
      } else {
        const err = await res.json();
        throw new Error(err.error || 'Install failed');
      }
    } catch (err) {
      setNotifications((prev) => [
        ...prev,
        { id: Date.now(), type: 'error', message: `Failed to install ${plugin.name}: ${err.message}` },
      ]);
      setTimeout(() => setNotifications((prev) => prev.filter((n) => n.id !== Date.now())), 5000);
    } finally {
      setInstalling((prev) => {
        const next = new Set(prev);
        next.delete(plugin.id);
        return next;
      });
    }
  };

  const handleUninstall = (pluginId) => {
    setInstalledPlugins((prev) => {
      const next = new Set(prev);
      next.delete(pluginId);
      localStorage.setItem('yogatik-installed-plugins', JSON.stringify([...next]));
      return next;
    });
    setNotifications((prev) => [
      ...prev,
      { id: Date.now(), type: 'info', message: 'Plugin uninstalled' },
    ]);
  };

  return (
    <div className="p-6 bg-slate-50 min-h-screen">
      <div className="max-w-7xl mx-auto">
        <header className="mb-6 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Plugin Marketplace</h1>
            <p className="text-slate-500 text-sm">
              Extend Yogatik with community and official plugins
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPlugins(INITIAL_PLUGINS)}
              className="text-sm text-slate-600 hover:text-slate-800"
            >
              <RefreshCw className="w-4 h-4 mr-1" /> Refresh
            </button>
          </div>
        </header>

        {/* Notifications */}
        <div className="mb-4 space-y-2">
          {notifications.map((n) => (
            <div
              key={n.id}
              className={`px-4 py-3 rounded-lg text-sm flex items-start gap-3 ${
                n.type === 'success'
                  ? 'bg-green-50 border border-green-200 text-green-800'
                  : n.type === 'error'
                    ? 'bg-red-50 border border-red-200 text-red-800'
                    : 'bg-blue-50 border border-blue-200 text-blue-800'
              }`}
            >
              {n.type === 'success' ? (
                <CheckCircle className="w-4 h-4 mt-0.5 shrink-0" />
              ) : n.type === 'error' ? (
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              ) : (
                <Info className="w-4 h-4 mt-0.5 shrink-0" />
              )}
              <span>{n.message}</span>
            </div>
          ))}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap gap-3 mb-6">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                category === cat
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              {cat}
            </button>
          ))}
          <div className="flex-1 min-w-[200px]">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 w-4 h-4 text-slate-400 transform -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search plugins..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500 focus:border-transparent outline-none"
              />
            </div>
          </div>
        </div>

        {/* Plugin Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredPlugins.length === 0 ? (
            <div className="col-span-full py-12 text-center">
              <Package className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <p className="text-slate-500">No plugins found</p>
            </div>
          ) : (
            filteredPlugins.map((plugin) => {
              const isInstalled = installedPlugins.has(plugin.id);
              return (
                <div
                  key={plugin.id}
                  className="bg-white rounded-xl border border-slate-200 p-5 hover:border-indigo-200 hover:shadow-md transition-all duration-200"
                >
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex items-center gap-2">
                      {plugin.official && (
                        <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 text-xs font-semibold">
                          <Zap className="w-3 h-3" /> Official
                        </span>
                      )}
                      <Package className="w-5 h-5 text-slate-400" />
                    </div>
                    <span className="text-xs font-mono text-slate-400">v{plugin.version}</span>
                  </div>

                  <h3 className="text-lg font-bold text-slate-900 mb-1">{plugin.name}</h3>
                  <p className="text-sm text-slate-600 mb-3 line-clamp-2">{plugin.description}</p>

                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-1 text-xs text-slate-500">
                      {plugin.author}
                      <span className="mx-1">•</span>
                      {plugin.downloads.toLocaleString()} downloads
                      <span className="mx-1">•</span>
                      {plugin.rating} <span className="text-yellow-500">★</span>
                    </div>
                  </div>

                  <div className="flex gap-2 mb-3">
                    {plugin.capabilities.map((cap) => (
                      <span key={cap} className="px-2 py-1 rounded bg-slate-100 text-xs text-slate-600 font-mono">
                        {cap}
                      </span>
                    ))}
                  </div>

                  <div className="flex gap-2">
                    {isInstalled ? (
                      <>
                        <button
                          onClick={() => handleUninstall(plugin.id)}
                          className="flex-1 py-2 rounded-lg border border-red-200 text-red-600 text-sm font-medium hover:bg-red-50"
                        >
                          Uninstall
                        </button>
                        <button
                          disabled
                          className="flex-1 py-2 rounded-lg bg-slate-200 text-slate-400 text-sm font-medium cursor-not-allowed"
                        >
                          Installed
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          onClick={() => handleInstall(plugin)}
                          disabled={installing.has(plugin.id)}
                          className="flex-1 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:bg-slate-300"
                        >
                          {installing.has(plugin.id) ? (
                            <>
                              <Download className="w-4 h-4 animate-spin mr-1" />
                              Installing...
                            </>
                          ) : (
                            <>
                              <Download className="w-4 h-4 mr-1" />
                              Install
                            </>
                          )}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <footer className="mt-8 pt-6 border-t border-slate-200 text-center text-xs text-slate-500">
          Yogatik Plugin Marketplace • Built by Yogatik Labs •{' '}
          <a href="#" className="text-indigo-600 hover:text-indigo-500">
            Submit your plugin
          </a>
        </footer>
      </div>
    </div>
  );
}
