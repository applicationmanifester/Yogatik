import React, { useEffect, useRef, useState } from 'react';
import mermaid from 'mermaid';

const DiagramRenderer = ({ code, theme = 'default', width = '100%', height = '100%' }) => {
  const containerRef = useRef(null);
  const [svg, setSvg] = useState(null);
  const [error, setError] = useState(null);
  const [renderedCode, setRenderedCode] = useState('');

  useEffect(() => {
    if (!containerRef.current) return;

    const renderDiagram = async () => {
      containerRef.current.innerHTML = '';
      setError(null);
      setSvg(null);

      try {
        // Initialize mermaid with the selected theme
        mermaid.initialize({
          startOnLoad: false,
          theme: theme === 'dark' ? 'dark' : 'default',
          securityLevel: 'loose',
          fontFamily: 'Inter, system-ui, sans-serif',
        });

        const { svg: svgResult } = await mermaid.render('mermaid-diagram', code);
        setSvg(svgResult);
        setRenderedCode(code);
      } catch (err) {
        console.error('Mermaid render error:', err);
        setError(err.message || 'Failed to render diagram');
      }
    };

    renderDiagram();
  }, [code, theme]);

  if (error) {
    return (
      <div className="diagram-container bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl p-4 text-sm">
        <div className="flex items-start gap-3">
          <span className="text-red-500 dark:text-red-400">⚠️</span>
          <div>
            <div className="font-medium text-red-800 dark:text-red-200">Diagram Render Error</div>
            <div className="text-red-600 dark:text-red-400 mt-1">{error}</div>
          </div>
        </div>
        <div className="mt-3 bg-red-900/30 dark:bg-red-900/50 rounded p-3 text-xs font-mono text-red-300 overflow-x-auto whitespace-pre-wrap break-all">
          {code}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="diagram-container bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 p-4 overflow-x-auto min-h-[250px]"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

export default DiagramRenderer;
