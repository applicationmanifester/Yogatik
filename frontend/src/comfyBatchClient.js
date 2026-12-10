/**
 * ComfyUI Batch Client — concurrent workflow execution with semaphore.
 *
 * Design goals:
 *  - Respect ComfyUI's queue (don't overwhelm it)
 *  - Per-item progress + aggregated progress
 *  - Automatic retry with exponential backoff
 *  - Clean cancellation via AbortSignal
 */

export class ComfyUIBatchClient {
  /**
   * @param {Object} opts
   * @param {string} opts.baseUrl - e.g. 'http://127.0.0.1:8188'
   * @param {number} opts.concurrency - max parallel requests (default 2)
   * @param {number} opts.timeoutMs - per-request timeout (default 5 min)
   * @param {number} opts.retryAttempts - max retries per item (default 2)
   * @param {number} opts.retryBaseMs - base backoff (default 2000)
   */
  constructor({
    baseUrl = 'http://127.0.0.1:8188',
    concurrency = 2,
    timeoutMs = 5 * 60 * 1000,
    retryAttempts = 2,
    retryBaseMs = 2000,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.concurrency = Math.max(1, Math.floor(concurrency));
    this.timeoutMs = timeoutMs;
    this.retryAttempts = retryAttempts;
    this.retryBaseMs = retryBaseMs;
    this._semaphore = null;
  }

  /**
   * Execute multiple prompts concurrently with semaphore.
   *
   * @param {Array<{prompt: string, options?: object, meta?: any}>} items
   * @param {Object} opts
   * @param {function} opts.onItemProgress - (index, { status, progress, result?, error? }) => void
   * @param {function} opts.onOverallProgress - (completed, total) => void
   * @param {AbortSignal} opts.signal - optional external abor
   * @returns {Promise<{ results: Array, summary: { succeeded, failed, total } }>}
   */
  async executeBatch(items, { onItemProgress, onOverallProgress, signal } = {}) {
    if (!items?.length) return { results: [], summary: { succeeded: 0, failed: 0, total: 0 } };

    this._semaphore = new Semaphore(this.concurrency);
    const controller = new AbortController();
    const abortSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

    const results = new Array(items.length).fill(null);
    let completed = 0;

    const runOne = async (index, item) => {
      await this._semaphore.acquire();
      try {
        if (abortSignal.aborted) throw new DOMException('Aborted', 'AbortError');

        onItemProgress?.(index, { status: 'starting', progress: 0 });

        const result = await this._executeWithRetry(item, index, abortSignal, (progress) => {
          onItemProgress?.(index, { status: 'running', progress });
        });

        results[index] = { success: true, ...result, meta: item.meta };
        onItemProgress?.(index, { status: 'succeeded', progress: 1, result });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        results[index] = { success: false, error: err.message, meta: item.meta };
        onItemProgress?.(index, { status: 'failed', progress: 1, error: err.message });
      } finally {
        completed++;
        onOverallProgress?.(completed, items.length);
        this._semaphore.release();
      }
    };

    // Fire all with semaphore gating
    await Promise.all(items.map((item, i) => runOne(i, item)));

    if (signal?.aborted) controller.abort();

    const succeeded = results.filter(r => r?.success).length;
    const failed = results.filter(r => r?.success === false).length;
    return { results, summary: { succeeded, failed, total: items.length } };
  }

  async _executeWithRetry(item, index, abortSignal, onProgress) {
    const { prompt, options = {}, workflowOverrides } = item;
    let lastError;

    for (let attempt = 0; attempt <= this.retryAttempts; attempt++) {
      if (abortSignal.aborted) throw new DOMException('Aborted', 'AbortError');

      try {
        const promptId = await this._queuePrompt(prompt, workflowOverrides, abortSignal);
        if (!promptId) throw new Error('No prompt_id returned from ComfyUI');

        const result = await this._waitForCompletion(promptId, abortSignal, onProgress);
        return result;
      } catch (err) {
        lastError = err;
        if (err.name === 'AbortError' || attempt === this.retryAttempts) throw err;

        // Exponential backoff with jitter
        const delay = this.retryBaseMs * Math.pow(2, attempt) + Math.random() * 500;
        await this._sleep(delay, abortSignal);
      }
    }
    throw lastError;
  }

  async _queuePrompt(prompt, workflowOverrides, abortSignal) {
    const payload = workflowOverrides
      ? this._applyOverrides(prompt, workflowOverrides)
      : prompt;

    const response = await this._fetchWithTimeout(`${this.baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: payload, client_id: `yogatik-batch-${Date.now()}` }),
      signal: abortSignal,
    });

    const data = await response.json();
    return data.prompt_id;
  }

  _applyOverrides(prompt, overrides) {
    // Deep merge workflowOverrides into prompt nodes
    const cloned = JSON.parse(JSON.stringify(prompt));
    for (const [nodeId, nodeInputs] of Object.entries(overrides)) {
      if (cloned[nodeId]?.inputs && nodeInputs && typeof nodeInputs === 'object') {
        Object.assign(cloned[nodeId].inputs, nodeInputs);
      }
    }
    return cloned;
  }

  async _waitForCompletion(promptId, abortSignal, onProgress) {
    let lastProgress = 0;
    const maxPolls = Math.ceil(this.timeoutMs / 1000);

    for (let i = 0; i < maxPolls; i++) {
      if (abortSignal.aborted) throw new DOMException('Aborted', 'AbortError');

      const history = await this._fetchWithTimeout(`${this.baseUrl}/history/${promptId}`, { signal: abortSignal });
      const data = await history.json();
      const entry = data[promptId];

      if (entry?.outputs) {
        const outputs = Object.values(entry.outputs).flatMap(o =>
          o.images?.map(img => ({ type: 'image', filename: img.filename, subfolder: img.subfolder, type: img.type })) ||
          o.videos?.map(vid => ({ type: 'video', filename: vid.filename, subfolder: vid.subfolder })) ||
          []
        );
        return { prompt_id: promptId, outputs };
      }

      if (entry?.status?.status_str === 'error') {
        throw new Error(entry.status.exception_message || 'ComfyUI reported error');
      }

      // Estimate progress from queue position if available
      const progress = entry?.status?.queue_remaining !== undefined
        ? Math.max(0, 1 - entry.status.queue_remaining / Math.max(1, entry.status.queue_size))
        : Math.min(0.95, lastProgress + 0.05);

      if (progress > lastProgress) {
        lastProgress = progress;
        onProgress?.(progress);
      }

      await this._sleep(1000, abortSignal);
    }
    throw new Error(`Timeout waiting for ComfyUI (prompt_id: ${promptId})`);
  }

  async _fetchWithTimeout(url, { signal } = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);

    const combinedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

    try {
      const response = await fetch(url, { signal: combinedSignal });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`HTTP ${response.status}: ${text}`);
      }
      return response;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  _sleep(ms, abortSignal) {
    return new Promise((resolve, reject) => {
      const id = setTimeout(resolve, ms);
      abortSignal?.addEventListener('abort', () => {
        clearTimeout(id);
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });
  }

  cancelAll() {
    this._semaphore?.drain();
  }
}

/**
 * Simple counting semaphore for concurrency control.
 */
class Semaphore {
  constructor(limit) {
    this.limit = limit;
    this.current = 0;
    this.queue = [];
  }

  acquire() {
    return new Promise((resolve) => {
      if (this.current < this.limit) {
        this.current++;
        resolve();
      } else {
        this.queue.push(resolve);
      }
    });
  }

  release() {
    this.current--;
    if (this.queue.length > 0) {
      this.current++;
      this.queue.shift()();
    }
  }

  drain() {
    while (this.queue.length) this.queue.shift()(() => {});
    this.current = 0;
  }
}