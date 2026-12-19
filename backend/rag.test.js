import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RagEngine } from './routes/rag.js';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('RagEngine', () => {
  let engine;

  beforeEach(() => {
    engine = new RagEngine({ chunkSize: 50, overlap: 10 });
  });

  afterEach(() => {
    engine.clear();
  });

  it('should add a document and return chunk count', () => {
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(20);
    const result = engine.addDocument('/test/doc1.txt', text);
    expect(result.chunksAdded).toBeGreaterThan(0);
  });

  it('should index multiple documents in batch', () => {
    const docs = [
      { filePath: '/test/a.txt', text: 'Alpha beta gamma delta epsilon.' },
      { filePath: '/test/b.txt', text: 'Zeta eta theta iota kappa lambda.' },
    ];
    const results = engine.addDocuments(docs);
    expect(results.length).toBe(2);
    expect(results[0].chunksAdded).toBeGreaterThan(0);
    expect(results[1].chunksAdded).toBeGreaterThan(0);
  });

  it('should search and return results with citations', () => {
    engine.addDocument('/test/poem.txt', 'Roses are red, violets are blue. Sugar is sweet and so are you.');
    engine.addDocument('/test/code.txt', 'function hello() { return "world"; } const x = 42;');

    const res = engine.search('roses red violets', { topK: 3, mode: 'hybrid' });
    expect(res.results.length).toBeGreaterThan(0);
    const first = res.results[0];
    expect(first).toHaveProperty('id');
    expect(first).toHaveProperty('filePath');
    expect(first).toHaveProperty('lines');
    expect(first).toHaveProperty('snippet');
    expect(first).toHaveProperty('score');
    expect(first.filePath).toContain('poem');
  });

  it('should return empty results for unrelated query', () => {
    engine.addDocument('/test/doc.txt', 'The cat sat on the mat.');
    const res = engine.search('quantum physics relativity', { topK: 3, mode: 'hybrid' });
    expect(res.results.length).toBe(0);
  });

  it('should support bm25-only mode', () => {
    engine.addDocument('/test/d1.txt', 'apple banana cherry date elderberry');
    engine.addDocument('/test/d2.txt', 'fig grape honeydew jackfruit kiwi');
    const res = engine.search('apple banana', { topK: 5, mode: 'bm25' });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results[0].filePath).toBe('/test/d1.txt');
  });

  it('should support tfidf-only mode', () => {
    engine.addDocument('/test/d1.txt', 'apple banana cherry date elderberry');
    engine.addDocument('/test/d2.txt', 'fig grape honeydew jackfruit kiwi');
    const res = engine.search('apple banana', { topK: 5, mode: 'tfidf' });
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results[0].filePath).toBe('/test/d1.txt');
  });

  it('should persist and load index from disk', () => {
    engine.addDocument('/test/persist.txt', 'Persistence test data for save and load.');
    engine.save();

    const indexPath = path.join(__dirname, 'data', 'rag', 'index.json');
    const data = fs.readFileSync(indexPath, 'utf8');
    const parsed = JSON.parse(data);

    const engine2 = new RagEngine({ chunkSize: 50, overlap: 10 });
    engine2.deserialize(parsed);

    const res = engine2.search('persistence test data', { topK: 3, mode: 'hybrid' });
    expect(res.results.length).toBeGreaterThan(0);
  });

  it('should return stats about the index', () => {
    engine.addDocument('/test/stats1.txt', 'Stats test document one.');
    engine.addDocument('/test/stats2.txt', 'Stats test document two.');
    const stats = engine.stats();
    expect(stats).toHaveProperty('totalChunks');
    expect(stats).toHaveProperty('totalFiles');
    expect(stats.totalFiles).toBe(2);
    expect(stats.totalChunks).toBeGreaterThanOrEqual(2);
  });

  it('should clear the index', () => {
    engine.addDocument('/test/clear.txt', 'To be cleared.');
    expect(engine.stats().totalChunks).toBeGreaterThan(0);
    engine.clear();
    expect(engine.stats().totalChunks).toBe(0);
    expect(engine.stats().totalFiles).toBe(0);
  });

  it('should handle empty query gracefully', () => {
    engine.addDocument('/test/e.txt', 'something here');
    const res = engine.search('', { topK: 5, mode: 'hybrid' });
    expect(res.results.length).toBe(0);
  });

  it('should handle query with only stopwords', () => {
    engine.addDocument('/test/sw.txt', 'The quick brown fox.');
    const res = engine.search('the and is a of', { topK: 5, mode: 'hybrid' });
    expect(res.results.length).toBe(0);
  });
});