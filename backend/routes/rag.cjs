/**
 * Yogatik — RAG / Local Document Indexing & Semantic Search (P1-3, P1-4)
 *
 * Production-grade RAG pipeline with:
 *   - BM25 keyword search (pure JS, no external deps)
 *   - TF-IDF semantic search with cosine similarity
 *   - Hybrid search: Reciprocal Rank Fusion (RRF) of BM25 + TF-IDF
 *   - Document chunking with configurable size & overlap
 *   - Citations: file path, line range, score, snippet per result
 *   - Persistence: index saved to disk as JSON
 *   - Re-ranking: simple reciprocal rank fusion
 *
 * All operations are synchronous and run in the Node.js backend.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const STORAGE_DIR = path.join(__dirname, '..', 'data', 'rag');
const INDEX_FILE = path.join(STORAGE_DIR, 'index.json');

// Ensure storage directory exists
if (!fs.existsSync(STORAGE_DIR)) {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
}

/* ------------------------------------------------------------------ */
/*  Tokenization                                                      */
/* ------------------------------------------------------------------ */

const STOPWORDS = new Set([
  'a','an','and','are','as','at','be','by','for','from','has','he','in','is','it',
  'its','of','on','or','that','the','to','was','were','will','with','you','your',
  'i','we','they','them','their','this','these','those','have','had','not','but',
  'if','then','else','when','where','why','how','all','each','any','some','such',
  'no','nor','only','own','same','so','than','too','very','can','could','should',
  'just','now','into','through','during','before','after','above','below','between',
  'under','again','further','once','here','there','when','where','why','how',
]);

function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
}

/* ------------------------------------------------------------------ */
/*  BM25                                                              */
/* ------------------------------------------------------------------ */

class BM25 {
  constructor(k1 = 1.5, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.docs = [];          // [{ id, tokens[], text }]
    this.docCount = 0;
    this.avgDocLen = 0;
    this.df = new Map();     // term -> number of docs containing term
    this.idf = new Map();    // term -> idf score
    this.docFreqs = [];      // per-doc Map term -> count
    this.docLens = [];       // per-doc token count
  }

  addDoc(id, text) {
    const tokens = tokenize(text);
    const freqMap = new Map();
    for (const t of tokens) {
      freqMap.set(t, (freqMap.get(t) || 0) + 1);
    }
    this.docFreqs.push(freqMap);
    this.docLens.push(tokens.length);
    this.docs.push({ id, tokens, text });

    for (const [t] of freqMap) {
      this.df.set(t, (this.df.get(t) || 0) + 1);
    }

    this.docCount++;
    this.avgDocLen =
      (this.avgDocLen * (this.docCount - 1) + tokens.length) / this.docCount;

    this._recalcIdf();
  }

  _recalcIdf() {
    for (const [t, df] of this.df) {
      // Standard BM25 IDF: log((N - n + 0.5) / (n + 0.5) + 1)
      const idf = Math.log(
        ((this.docCount - df + 0.5) / (df + 0.5)) + 1
      );
      this.idf.set(t, Math.max(idf, 0));
    }
  }

  score(queryTokens) {
    const scores = new Array(this.docCount).fill(0);
    for (const q of queryTokens) {
      if (!this.idf.has(q)) continue;
      const idf = this.idf.get(q);
      for (let i = 0; i < this.docCount; i++) {
        const tf = this.docFreqs[i].get(q) || 0;
        if (tf === 0) continue;
        const dl = this.docLens[i];
        const denom = tf + this.k1 * (1 - this.b + this.b * (dl / this.avgDocLen));
        scores[i] += idf * ((tf * (this.k1 + 1)) / denom);
      }
    }
    return scores;
  }
}

/* ------------------------------------------------------------------ */
/*  TF-IDF + Cosine Similarity                                        */
/* ------------------------------------------------------------------ */

class TfIdfIndex {
  constructor() {
    this.docs = [];          // [{ id, tokens[], text }]
    this.docCount = 0;
    this.df = new Map();     // term -> doc frequency
    this.idf = new Map();    // term -> idf
    this.tfidfVecs = [];     // per-doc Map term -> tfidf weight
    this.docNorms = [];      // per-doc vector norm
  }

  addDoc(id, text) {
    const tokens = tokenize(text);
    const tfMap = new Map();
    for (const t of tokens) {
      tfMap.set(t, (tfMap.get(t) || 0) + 1);
    }
    // Normalize TF by doc length
    const docLen = tokens.length;
    for (const [t] of tfMap) {
      tfMap.set(t, tfMap.get(t) / docLen);
    }
    this.tfidfVecs.push(tfMap);
    this.docs.push({ id, tokens: [...tfMap.keys()], text });

    for (const [t] of tfMap) {
      this.df.set(t, (this.df.get(t) || 0) + 1);
    }

    this.docCount++;
    this._recalcIdf();
    this._recalcNorms();
  }

  _recalcIdf() {
    for (const [t, df] of this.df) {
      this.idf.set(t, Math.log(this.docCount / df) + 1);
    }
    // Apply IDF to all stored vectors
    for (let i = 0; i < this.tfidfVecs.length; i++) {
      const vec = this.tfidfVecs[i];
      for (const [t] of vec) {
        vec.set(t, vec.get(t) * this.idf.get(t));
      }
    }
  }

  _recalcNorms() {
    this.docNorms = this.tfidfVecs.map((vec) => {
      let sum = 0;
      for (const [, v] of vec) sum += v * v;
      return Math.sqrt(sum);
    });
  }

  score(queryTokens) {
    // Build query TF-IDF vector
    const qTf = new Map();
    for (const t of queryTokens) {
      qTf.set(t, (qTf.get(t) || 0) + 1);
    }
    const qLen = queryTokens.length;
    for (const [t] of qTf) qTf.set(t, (qTf.get(t) / qLen) * (this.idf.get(t) || 0));

    const qNorm = Math.sqrt(
      Array.from(qTf.values()).reduce((s, v) => s + v * v, 0)
    );
    if (qNorm === 0) return new Array(this.docCount).fill(0);

    const scores = new Array(this.docCount).fill(0);
    for (let i = 0; i < this.docCount; i++) {
      const docVec = this.tfidfVecs[i];
      let dot = 0;
      for (const [t, qv] of qTf) {
        const dv = docVec.get(t);
        if (dv) dot += qv * dv;
      }
      const docNorm = this.docNorms[i] || 1;
      scores[i] = dot / (qNorm * docNorm);
    }
    return scores;
  }
}

/* ------------------------------------------------------------------ */
/*  Document Chunking                                                 */
/* ------------------------------------------------------------------ */

function chunkText(text, chunkSize = 500, overlap = 100) {
  const tokens = text.split(/\s+/);
  const chunks = [];
  let i = 0;
  while (i < tokens.length) {
    const end = Math.min(i + chunkSize, tokens.length);
    chunks.push(tokens.slice(i, end).join(' '));
    if (end >= tokens.length) break;
    i += chunkSize - overlap;
  }
  return chunks;
}

/* ------------------------------------------------------------------ */
/*  Persistence                                                       */
/* ------------------------------------------------------------------ */

function loadIndex(indexFile = INDEX_FILE) {
  try {
    if (fs.existsSync(indexFile)) {
      return JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    }
  } catch (_e) {
    // ignore corrupt index
  }
  return null;
}

function saveIndex(index, indexFile = INDEX_FILE) {
  fs.mkdirSync(path.dirname(indexFile), { recursive: true });
  fs.writeFileSync(indexFile, JSON.stringify(index), 'utf8');
}

/* ------------------------------------------------------------------ */
/*  RAG Engine                                                        */
/* ------------------------------------------------------------------ */

class RagEngine {
  constructor({ chunkSize = 500, overlap = 100, indexFile = INDEX_FILE } = {}) {
    this.chunkSize = chunkSize;
    this.overlap = overlap;
    this.indexFile = indexFile;
    this.bm25 = new BM25();
    this.tfidf = new TfIdfIndex();
    // chunkId -> { id, filePath, text, lines: [startLine, endLine], chunkIndex }
    this.chunks = [];
    this.chunkIdToIndex = new Map();
    this.filePaths = new Set();
    this.documents = new Map();
  }

  /* ----- indexing ----- */

  addDocument(filePath, text, persist = true) {
    // Re-indexing a document replaces its old chunks instead of silently
    // increasing their rank in search results on every upload.
    if (this.documents.has(filePath)) this.removeDocument(filePath);
    this.documents.set(filePath, text);
    this.filePaths.add(filePath);
    const chunks = chunkText(text, this.chunkSize, this.overlap);
    const startChunkIdx = this.chunks.length;

    chunks.forEach((chunkTextStr, ci) => {
      const chunkId = `${filePath}::${startChunkIdx + ci}`;
      // Estimate line range from character position in original text
      const charOffset = text.indexOf(chunkTextStr.split(' ')[0]);
      const beforeChunk = text.substring(0, charOffset >= 0 ? charOffset : 0);
      const startLine = beforeChunk.split('\n').length;
      const endLine =
        startLine + chunkTextStr.split('\n').length - 1;

      const chunkEntry = {
        id: chunkId,
        filePath,
        text: chunkTextStr,
        lines: [startLine, endLine],
        chunkIndex: startChunkIdx + ci,
      };
      this.chunks.push(chunkEntry);
      this.chunkIdToIndex.set(chunkId, this.chunks.length - 1);

      this.bm25.addDoc(chunkId, chunkTextStr);
      this.tfidf.addDoc(chunkId, chunkTextStr);
    });

    if (persist) saveIndex(this.serialize(), this.indexFile);
    return { chunksAdded: chunks.length };
  }

  removeDocument(filePath) {
    if (!this.documents.has(filePath)) return false;
    this.documents.delete(filePath);
    const remaining = Array.from(this.documents.entries());
    this.bm25 = new BM25();
    this.tfidf = new TfIdfIndex();
    this.chunks = [];
    this.chunkIdToIndex.clear();
    this.filePaths.clear();
    this.documents.clear();
    for (const [remainingPath, text] of remaining) this.addDocument(remainingPath, text, false);
    saveIndex(this.serialize(), this.indexFile);
    return true;
  }

  addDocuments(docs) {
    const results = [];
    for (const { filePath, text } of docs) {
      results.push(this.addDocument(filePath, text));
    }
    return results;
  }

  /* ----- search ----- */

  _searchBM25(queryTokens, topK) {
    const scores = this.bm25.score(queryTokens);
    return scores
      .map((score, idx) => ({ idx, score }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  _searchTfIdf(queryTokens, topK) {
    const scores = this.tfidf.score(queryTokens);
    return scores
      .map((score, idx) => ({ idx, score }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  /* Reciprocal Rank Fusion: combine ranked lists */
  _rrf(lists, k = 60) {
    const rrfScores = new Map();
    for (const list of lists) {
      for (let rank = 0; rank < list.length; rank++) {
        const item = list[rank];
        const prev = rrfScores.get(item.idx) || 0;
        rrfScores.set(item.idx, prev + 1 / (k + rank + 1));
      }
    }
    return Array.from(rrfScores.entries())
      .map(([idx, score]) => ({ idx, score }))
      .sort((a, b) => b.score - a.score);
  }

  search(query, { topK = 5, mode = 'hybrid' } = {}) {
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) return { results: [], totalChunks: this.chunks.length };

    let bm25List = [];
    let tfidfList = [];

    if (mode === 'bm25' || mode === 'hybrid') {
      bm25List = this._searchBM25(queryTokens, topK * 4);
    }
    if (mode === 'tfidf' || mode === 'hybrid') {
      tfidfList = this._searchTfIdf(queryTokens, topK * 4);
    }

    let combined;
    if (mode === 'bm25') combined = bm25List;
    else if (mode === 'tfidf') combined = tfidfList;
    else combined = this._rrf([bm25List, tfidfList]);

    combined = combined.slice(0, topK);

    const results = combined.map(({ idx }) => {
      const chunk = this.chunks[idx];
      return {
        id: chunk.id,
        filePath: chunk.filePath,
        lines: chunk.lines,
        snippet: chunk.text,
        score: combined.find((c) => c.idx === idx).score,
        chunkIndex: chunk.chunkIndex,
      };
    });

    return { results, totalChunks: this.chunks.length };
  }

  /* ----- serialization / persistence ----- */

  serialize() {
    return {
      chunkSize: this.chunkSize,
      overlap: this.overlap,
      chunks: this.chunks,
      documents: Array.from(this.documents.entries()),
      filePaths: Array.from(this.filePaths),
      bm25: {
        k1: this.bm25.k1,
        b: this.bm25.b,
        docCount: this.bm25.docCount,
        avgDocLen: this.bm25.avgDocLen,
        df: Array.from(this.bm25.df.entries()),
        docs: this.bm25.docs.map((d) => ({ id: d.id })),
        docFreqs: this.bm25.docFreqs.map((m) => Array.from(m.entries())),
        docLens: this.bm25.docLens,
        idf: Array.from(this.bm25.idf.entries()),
      },
      tfidf: {
        docCount: this.tfidf.docCount,
        df: Array.from(this.tfidf.df.entries()),
        docs: this.tfidf.docs.map((d) => ({ id: d.id })),
        tfidfVecs: this.tfidf.tfidfVecs.map((m) => Array.from(m.entries())),
        docNorms: this.tfidf.docNorms,
        idf: Array.from(this.tfidf.idf.entries()),
      },
    };
  }

  deserialize(data) {
    this.chunkSize = data.chunkSize || this.chunkSize;
    this.overlap = data.overlap || this.overlap;
    this.chunks = data.chunks || [];
    this.filePaths = new Set(data.filePaths || []);
    this.documents = new Map(data.documents || []);
    this.chunkIdToIndex.clear();
    this.chunks.forEach((c, i) => this.chunkIdToIndex.set(c.id, i));

    // Rebuild BM25
    this.bm25 = new BM25(data.bm25?.k1 ?? 1.5, data.bm25?.b ?? 0.75);
    if (data.bm25) {
      this.bm25.docCount = data.bm25.docCount;
      this.bm25.avgDocLen = data.bm25.avgDocLen;
      this.bm25.df = new Map(data.bm25.df || []);
      this.bm25.idf = new Map(data.bm25.idf || []);
      this.bm25.docFreqs = (data.bm25.docFreqs || []).map((e) => new Map(e));
      this.bm25.docLens = data.bm25.docLens || [];
      this.bm25.docs = data.bm25.docs || [];
    }

    // Rebuild TF-IDF
    this.tfidf = new TfIdfIndex();
    if (data.tfidf) {
      this.tfidf.docCount = data.tfidf.docCount;
      this.tfidf.df = new Map(data.tfidf.df || []);
      this.tfidf.idf = new Map(data.tfidf.idf || []);
      this.tfidf.tfidfVecs = (data.tfidf.tfidfVecs || []).map((e) => new Map(e));
      this.tfidf.docNorms = data.tfidf.docNorms || [];
      this.tfidf.docs = data.tfidf.docs || [];
    }
  }

  load() {
    const data = loadIndex(this.indexFile);
    if (data) {
      this.deserialize(data);
      return true;
    }
    return false;
  }

  save() {
    saveIndex(this.serialize(), this.indexFile);
  }

  stats() {
    return {
      totalChunks: this.chunks.length,
      totalFiles: this.filePaths.size,
      filePaths: Array.from(this.filePaths),
      bm25DocCount: this.bm25.docCount,
      tfidfDocCount: this.tfidf.docCount,
    };
  }

  clear() {
    this.chunks = [];
    this.chunkIdToIndex.clear();
    this.filePaths.clear();
    this.bm25 = new BM25();
    this.tfidf = new TfIdfIndex();
    try {
      if (fs.existsSync(this.indexFile)) fs.unlinkSync(this.indexFile);
    } catch (_e) {}
  }
}

/* ------------------------------------------------------------------ */
/*  Singleton engine                                                  */
/* ------------------------------------------------------------------ */

const engines = new Map();

function userIndexPath(userId) {
  const digest = crypto.createHash('sha256').update(String(userId)).digest('hex');
  return path.join(STORAGE_DIR, `user-${digest}.json`);
}

function engineForUser(userId) {
  const id = String(userId || '');
  if (!id) throw new Error('Authenticated user ID is required');
  if (!engines.has(id)) {
    const userEngine = new RagEngine({ indexFile: userIndexPath(id) });
    userEngine.load();
    engines.set(id, userEngine);
  }
  return engines.get(id);
}

function documentId(filePath) {
  return crypto.createHash('sha256').update(String(filePath)).digest('hex');
}

/* ------------------------------------------------------------------ */
/*  Express route handlers                                            */
/* ------------------------------------------------------------------ */

function setupRagRoutes(app, authenticateToken) {
  const router = express.Router();
  if (typeof authenticateToken !== 'function') {
    router.use((_req, res) => res.status(503).json({ error: 'RAG authentication is not configured' }));
    app.use(['/v1/rag', '/api/rag'], router);
    return;
  }
  router.use(authenticateToken);

  // Index a single document
  router.post('/index', (req, res) => {
    try {
      const { filePath, text } = req.body || {};
      if (typeof filePath !== 'string' || !filePath.trim() || typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'filePath and text are required' });
      }
      if (text.length > 5_000_000) return res.status(413).json({ error: 'Document exceeds the 5 MB text limit' });
      const result = engineForUser(req.user.userId).addDocument(filePath.trim(), text);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Index multiple documents
  router.post('/index-batch', (req, res) => {
    try {
      const { documents } = req.body || {};
      if (!Array.isArray(documents)) {
        return res.status(400).json({ error: 'documents array is required' });
      }
      if (documents.some(doc => typeof doc?.filePath !== 'string' || typeof doc?.text !== 'string' || doc.text.length > 5_000_000)) {
        return res.status(400).json({ error: 'Each document requires a filePath and text under 5 MB' });
      }
      const results = engineForUser(req.user.userId).addDocuments(documents);
      res.json({ success: true, results });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Search documents
  router.post('/search', (req, res) => {
    try {
      const { query, topK = 5, mode = 'hybrid' } = req.body || {};
      if (!query || typeof query !== 'string') {
        return res.status(400).json({ error: 'query is required' });
      }
      const result = engineForUser(req.user.userId).search(query, { topK: Math.max(1, Math.min(20, Number(topK) || 5)), mode });
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Get RAG statistics
  router.get('/stats', (req, res) => {
    res.json({ success: true, stats: engineForUser(req.user.userId).stats() });
  });

  router.get('/documents', (req, res) => {
    const engine = engineForUser(req.user.userId);
    const documents = Array.from(engine.documents.entries()).map(([filePath, text]) => ({
      id: documentId(filePath),
      filePath,
      size: text.length,
      chunks: engine.chunks.filter(chunk => chunk.filePath === filePath).length,
    }));
    res.json({ documents });
  });

  router.delete('/documents/:docId', (req, res) => {
    const engine = engineForUser(req.user.userId);
    const filePath = Array.from(engine.documents.keys()).find(candidate => documentId(candidate) === req.params.docId);
    if (!filePath || !engine.removeDocument(filePath)) return res.status(404).json({ error: 'Document not found' });
    res.json({ success: true });
  });

  // Clear the RAG index
  router.delete('/clear', (req, res) => {
    engineForUser(req.user.userId).clear();
    res.json({ success: true });
  });

  // Save index to disk explicitly
  router.post('/save', (req, res) => {
    try {
      engineForUser(req.user.userId).save();
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Load index from disk explicitly
  router.post('/load', (req, res) => {
    try {
      const loaded = engineForUser(req.user.userId).load();
      res.json({ success: true, loaded });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.use(['/v1/rag', '/api/rag'], router);
}

module.exports = { setupRagRoutes, RagEngine };
