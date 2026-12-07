import React, { useState, useEffect, useCallback } from 'react';

let rechartsModulePromise;

function loadRecharts() {
  if (!rechartsModulePromise) {
    rechartsModulePromise = import('recharts')
      .catch((error) => {
        rechartsModulePromise = undefined;
        throw error;
      });
  }
  return rechartsModulePromise;
}

const COLORS = [
  '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6',
  '#EC4899', '#06B6D4', '#84CC16', '#F97316', '#6366F1',
];

const formatValue = (val) => {
  if (val == null) return '-';
  if (typeof val === 'number') {
    if (Math.abs(val) >= 1e6) return (val / 1e6).toFixed(2) + 'M';
    if (Math.abs(val) >= 1e3) return (val / 1e3).toFixed(2) + 'K';
    return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return String(val);
};

const ChartRenderer = ({ data, chartType = 'line', xField, yField, seriesField, title, width = 600, height = 300 }) => {
  const [recharts, setRecharts] = useState(null);
  const [rechartsError, setRechartsError] = useState(null);
  const [config, setConfig] = useState({
    chartType,
    xField,
    yField,
    seriesField,
    title,
    showGrid: true,
    showLegend: true,
    smooth: false,
  });

  const detectFields = useCallback((rows) => {
    if (!rows || rows.length === 0) return { xField: null, yField: null, seriesField: null };
    const keys = Object.keys(rows[0]);
    // Heuristic: first non-numeric column as X, first numeric as Y
    let xField = keys[0];
    let yField = null;
    let seriesField = null;
    for (const k of keys) {
      if (k === xField) continue;
      const sample = rows[0][k];
      if (typeof sample === 'number') {
        yField = k;
        break;
      }
    }
    // If there are more than 2 columns and third is categorical, use as series
    if (keys.length >= 3) {
      const thirdSample = rows[0][keys[2]];
      if (typeof thirdSample === 'string' || typeof thirdSample === 'number') {
        seriesField = keys[2];
      }
    }
    return { xField, yField, seriesField };
  }, []);

  const hasData = Boolean(data && data.length > 0);
  useEffect(() => {
    if (!hasData) return undefined;
    let cancelled = false;
    loadRecharts()
      .then((module) => {
        if (!cancelled) setRecharts(module);
      })
      .catch((error) => {
        if (!cancelled) setRechartsError(error.message || 'Chart renderer could not be loaded');
      });
    return () => {
      cancelled = true;
    };
  }, [hasData]);

  const resolvedX = config.xField || (data && data.length > 0 ? detectFields(data).xField : null);
  const resolvedY = config.yField || (data && data.length > 0 ? detectFields(data).yField : null);
  if (!data || data.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-gray-500 dark:text-gray-400">
        No data available for chart
      </div>
    );
  }

  if (rechartsError) {
    return <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">Chart rendering is unavailable: {rechartsError}</div>;
  }
  if (!recharts) {
    return <div role="status" className="flex min-h-[250px] items-center justify-center text-sm text-gray-500 dark:text-gray-400">Loading chart…</div>;
  }

  const {
    ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
    Bar, BarChart, PieChart, Pie, Cell, AreaChart, Area, ScatterChart, Scatter,
  } = recharts;

  const getTooltipContent = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const item = payload[0].payload;
      const xVal = item[resolvedX] ?? item.name;
      const yVal = item[resolvedY] ?? item.value;
      return (
        <div className="p-3 bg-gray-900 text-white rounded-lg shadow-lg border border-gray-700">
          <div className="text-xs font-semibold mb-1">{formatValue(xVal)}</div>
          <div className="text-sm">{formatValue(yVal)}</div>
        </div>
      );
    }
    return null;
  };

  const renderChart = () => {
    const commonProps = {
      data,
      margin: { top: 20, right: 30, left: 20, bottom: 20 },
    };

    switch (config.chartType) {
      case 'bar':
        return (
          <BarChart {...commonProps}>
            <CartesianGrid strokeDasharray="3 3" vertical={config.showGrid} horizontal={config.showGrid} />
            <XAxis dataKey={resolvedX} />
            <YAxis />
            <Tooltip content={getTooltipContent} />
            <Legend />
            {data.map((row, i) => (
              <Bar key={i} dataKey={resolvedY} fill={COLORS[i % COLORS.length]} radius={[4, 4, 0, 0]} />
            ))}
          </BarChart>
        );
      case 'pie': {
        const nameField = resolvedX || Object.keys(data[0])[0];
        const valueField = resolvedY || Object.keys(data[0])[1];
        return (
          <PieChart width={width} height={height}>
            <Pie
              data={data}
              dataKey={valueField}
              nameKey={nameField}
              cx="50%"
              cy="50%"
              outerRadius={80}
              fill="#8884d8"
              label
            >
              {data.map((entry, index) => (
                <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
              ))}
            </Pie>
            <Tooltip />
            <Legend />
          </PieChart>
        );
      }
      case 'area':
        return (
          <AreaChart {...commonProps}>
            <CartesianGrid strokeDasharray="3 3" vertical={config.showGrid} horizontal={config.showGrid} />
            <XAxis dataKey={resolvedX} />
            <YAxis />
            <Tooltip content={getTooltipContent} />
            <Legend />
            <Area type="monotone" dataKey={resolvedY} stroke={COLORS[0]} fill={COLORS[0]} fillOpacity={0.6} />
          </AreaChart>
        );
      case 'scatter':
        return (
          <ScatterChart {...commonProps}>
            <CartesianGrid strokeDasharray="3 3" vertical={config.showGrid} horizontal={config.showGrid} />
            <XAxis dataKey={resolvedX} />
            <YAxis />
            <Tooltip content={getTooltipContent} />
            <Legend />
            {data.map((row, i) => (
              <Scatter key={i} name={`series-${i}`} data={[row]} fill={COLORS[i % COLORS.length]} />
            ))}
          </ScatterChart>
        );
      case 'line':
      default:
        return (
          <LineChart {...commonProps}>
            <CartesianGrid strokeDasharray="3 3" vertical={config.showGrid} horizontal={config.showGrid} />
            <XAxis dataKey={resolvedX} />
            <YAxis />
            <Tooltip content={getTooltipContent} />
            <Legend />
            <Line
              type={config.smooth ? 'monotone' : 'linear'}
              dataKey={resolvedY}
              stroke={COLORS[0]}
              strokeWidth={2}
              dot={false}
            />
          </LineChart>
        );
    }
  };

  return (
    <div className="chart-container bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 p-4 shadow-sm overflow-hidden">
      {config.title && (
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{config.title}</h3>
          <div className="flex gap-2 text-xs">
            <button
              onClick={() => setConfig((c) => ({ ...c, chartType: 'line' }))}
              className={`px-2 py-1 rounded border ${config.chartType === 'line' ? 'bg-blue-500 text-white border-blue-500' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-200 dark:hover:bg-gray-700'}`}
            >
              Line
            </button>
            <button
              onClick={() => setConfig((c) => ({ ...c, chartType: 'bar' }))}
              className={`px-2 py-1 rounded border ${config.chartType === 'bar' ? 'bg-blue-500 text-white border-blue-500' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-200 dark:hover:bg-gray-700'}`}
            >
              Bar
            </button>
            <button
              onClick={() => setConfig((c) => ({ ...c, chartType: 'pie' }))}
              className={`px-2 py-1 rounded border ${config.chartType === 'pie' ? 'bg-blue-500 text-white border-blue-500' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-200 dark:hover:bg-gray-700'}`}
            >
              Pie
            </button>
          </div>
        </div>
      )}
      <div className="min-h-[250px]">
        <ResponsiveContainer width="100%" height={height}>
          {renderChart()}
        </ResponsiveContainer>
      </div>
    </div>
  );
};

export default ChartRenderer;
