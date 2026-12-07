import React, { useState, useMemo } from 'react';

const DataTableRenderer = ({ data, title, pageSize = 12 }) => {
  const rows = Array.isArray(data) ? data : [];
  const [sortField, setSortField] = useState(null);
  const [sortDir, setSortDir] = useState('asc');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');

  const keys = useMemo(() => rows.length ? Object.keys(rows[0]) : [], [rows]);

  // Filter by search
  const filtered = useMemo(() => {
    if (!search) return rows;
    const s = search.toLowerCase();
    return rows.filter((row) =>
      keys.some((k) => {
        const v = row[k];
        return v != null && String(v).toLowerCase().includes(s);
      })
    );
  }, [rows, search, keys]);

  // Sort
  const sorted = useMemo(() => {
    if (!sortField) return filtered;
    return [...filtered].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av;
      }
      const sa = String(av ?? '').toLowerCase();
      const sb = String(bv ?? '').toLowerCase();
      if (sortDir === 'asc') return sa.localeCompare(sb);
      return sb.localeCompare(sa);
    });
  }, [filtered, sortField, sortDir]);

  if (rows.length === 0) {
    return (
      <div className="table-container bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 p-4">
        {title && <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3">{title}</h3>}
        <div className="flex items-center justify-center h-full text-sm text-gray-500 dark:text-gray-400">
          No data available for table
        </div>
      </div>
    );
  }

  // Paginate
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const start = (currentPage - 1) * pageSize;
  const pageData = sorted.slice(start, start + pageSize);

  const formatCell = (val) => {
    if (val == null) return '-';
    if (typeof val === 'number') return val.toLocaleString(undefined, { maximumFractionDigits: 2 });
    return String(val);
  };

  return (
    <div className="table-container bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 p-4 overflow-hidden">
      {title && (
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3 flex items-center gap-2">
          📊 {title}
        </h3>
      )}

      {/* Search */}
      <div className="mb-3 flex items-center gap-2">
        <input
          type="text"
          placeholder="Search rows..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          className="px-3 py-1.5 rounded border border-gray-300 dark:border-gray-600 bg-gray-50 dark:bg-gray-800 text-sm text-gray-900 dark:text-gray-100 focus:ring-2 focus:ring-blue-500 outline-none w-full sm:w-64"
        />
        <span className="text-xs text-gray-500 dark:text-gray-400">
          {sorted.length} rows
        </span>
      </div>

      {/* Table wrapper for horizontal scroll */}
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
          <thead className="bg-gray-50 dark:bg-gray-800">
            <tr>
              {keys.map((key) => (
                <th
                  key={key}
                  onClick={() => {
                    if (sortField === key) {
                      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
                    } else {
                      setSortField(key);
                      setSortDir('asc');
                    }
                  }}
                  className={`px-4 py-2 text-left text-xs font-semibold text-gray-600 dark:text-gray-300 uppercase tracking-wider cursor-pointer select-none hover:bg-gray-100 dark:hover:bg-gray-700 ${sortField === key ? 'text-blue-600 dark:text-blue-400' : ''}`}
                >
                  {key}
                  {sortField === key && (
                    <span className="ml-1">{sortDir === 'asc' ? '▲' : '▼'}</span>
                  )}
                </th>
              ))}
              <th className="px-4 py-2 text-right text-xs text-gray-400">#</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700 bg-white dark:bg-gray-900">
            {pageData.map((row, i) => (
              <tr key={i} className="hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors">
                {keys.map((key) => (
                  <td key={key} className="px-4 py-2 text-sm text-gray-900 dark:text-gray-100">
                    {formatCell(row[key])}
                  </td>
                ))}
                <td className="px-4 py-2 text-right text-xs text-gray-400">{start + i + 1}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="mt-3 flex items-center justify-between px-2">
          <div className="text-xs text-gray-500 dark:text-gray-400">
            Page {currentPage} of {totalPages}
          </div>
          <div className="flex gap-1">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-xs text-gray-600 dark:text-gray-300 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              Prev
            </button>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages}
              className="px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-xs text-gray-600 dark:text-gray-300 disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default DataTableRenderer;
