import React from 'react';
import KaTeX from 'katex';
import 'katex/dist/katex.min.css';

const MathRenderer = ({ expression, inline = false }) => {
  if (!expression) return null;

  try {
    const html = KaTeX.renderToString(expression, {
      throwOnError: false,
      displayMode: !inline,
      trust: true,
      output: 'html',
    });

    return (
      <span
        className={`math-expression ${inline ? 'inline' : ''}`}
        style={{ display: inline ? 'inline-block' : 'block', marginBottom: inline ? 4 : 16 }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch (err) {
    console.error('KaTeX render error:', err);
    return (
      <span className="text-xs text-red-500 font-mono">`{expression}`</span>
    );
  }
};

export default MathRenderer;
