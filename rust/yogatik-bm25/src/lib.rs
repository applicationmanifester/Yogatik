/**
 * yogatik-bm25 — BM25 full-text search with tokenization, stemming, and parallel ranking
 * Port of frontend/src/retrieval.ts
 */

use dashmap::DashMap;
use lru::LruCache;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::hash::Hash;
use std::sync::Arc;
use thiserror::Error;
use unicode_segmentation::UnicodeSegmentation;
use stemmer::Stemmer;

#[derive(Error, Debug)]
pub enum Bm25Error {
    #[error("Index not found: {0}")]
    IndexNotFound(String),
    #[error("Invalid query: {0}")]
    InvalidQuery(String),
    #[error("Serialization error: {0}")]
    SerializationError(String),
}

pub type Result<T> = std::result::Result<T, Bm25Error>;

/// BM25 configuration parameters
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bm25Config {
    pub k1: f32,       // Term frequency saturation (1.2-2.0)
    pub b: f32,        // Length normalization (0.75)
    pub epsilon: f32,  // Score floor for negative IDF
}

impl Default for Bm25Config {
    fn default() -> Self {
        Self {
            k1: 1.5,
            b: 0.75,
            epsilon: 0.25,
        }
    }
}

/// Tokenizer with stemming support
pub struct Tokenizer {
    stemmer: Stemmer,
    stop_words: Arc<dashmap::DashSet<String>>,
}

impl Tokenizer {
    pub fn new(language: &str) -> Self {
        let stemmer = Stemmer::create(language).unwrap_or_else(|_| Stemmer::create("english").unwrap());
        let stop_words = Arc::new(dashmap::DashSet::new());
        // Common English stop words
        for w in ["the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for", "of", "with", "by", "from", "is", "are", "was", "were", "be", "been", "have", "has", "had", "do", "does", "did", "will", "would", "could", "should", "may", "might", "must", "can", "this", "that", "these", "those", "i", "you", "he", "she", "it", "we", "they", "what", "which", "who", "whom", "whose", "where", "when", "why", "how"] {
            stop_words.insert(w.to_string());
        }
        Self { stemmer, stop_words }
    }

    pub fn tokenize(&self, text: &str) -> Vec<String> {
        text.unicode_words()
            .map(|w| w.to_lowercase())
            .filter(|w| w.len() >= 2 && !self.stop_words.contains(w))
            .map(|w| self.stemmer.stem(&w).to_string())
            .collect()
    }

    pub fn tokenize_no_stem(&self, text: &str) -> Vec<String> {
        text.unicode_words()
            .map(|w| w.to_lowercase())
            .filter(|w| w.len() >= 2 && !self.stop_words.contains(w))
            .collect()
    }
}

/// Document in the index
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Document {
    pub id: String,
    pub title: String,
    pub content: String,
    pub metadata: HashMap<String, String>,
    #[serde(skip)]
    pub tokens: Vec<String>,
    #[serde(skip)]
    pub token_counts: HashMap<String, u32>,
    #[serde(skip)]
    pub length: usize,
}

impl Document {
    pub fn new(id: String, title: String, content: String) -> Self {
        Self {
            id,
            title,
            content,
            metadata: HashMap::new(),
            tokens: Vec::new(),
            token_counts: HashMap::new(),
            length: 0,
        }
    }
}

/// BM25 Index
pub struct Bm25Index {
    config: Bm25Config,
    tokenizer: Tokenizer,
    documents: DashMap<String, Document>,
    // Inverted index: term -> (doc_id -> term_frequency)
    inverted_index: DashMap<String, DashMap<String, u32>>,
    // Document frequencies: term -> number of docs containing term
    doc_frequencies: DashMap<String, u32>,
    // Document lengths for normalization
    doc_lengths: DashMap<String, usize>,
    total_docs: std::sync::atomic::AtomicUsize,
    avg_doc_length: std::sync::RwLock<f32>,
    // Cache for query results
    query_cache: LruCache<String, Vec<ScoredDoc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScoredDoc {
    pub doc_id: String,
    pub score: f32,
    pub title: String,
    pub snippet: String,
}

impl Bm25Index {
    pub fn new(config: Bm25Config, language: &str) -> Self {
        Self {
            config,
            tokenizer: Tokenizer::new(language),
            documents: DashMap::new(),
            inverted_index: DashMap::new(),
            doc_frequencies: DashMap::new(),
            doc_lengths: DashMap::new(),
            total_docs: std::sync::atomic::AtomicUsize::new(0),
            avg_doc_length: std::sync::RwLock::new(0.0),
            query_cache: LruCache::new(std::num::NonZeroUsize::new(1000).unwrap()),
        }
    }

    /// Add or update a document
    pub fn add_document(&self, mut doc: Document) -> Result<()> {
        // Tokenize
        let full_text = format!("{} {}", doc.title, doc.content);
        doc.tokens = self.tokenizer.tokenize(&full_text);

        // Count tokens
        let mut counts = HashMap::new();
        for token in &doc.tokens {
            *counts.entry(token.clone()).or_insert(0) += 1;
        }
        doc.token_counts = counts;
        doc.length = doc.tokens.len();

        let doc_id = doc.id.clone();

        // Remove old version if exists
        if self.documents.contains_key(&doc_id) {
            self.remove_document(&doc_id)?;
        }

        // Update inverted index
        let unique_terms: std::collections::HashSet<_> = doc.token_counts.keys().cloned().collect();
        for term in unique_terms {
            let tf = doc.token_counts[&term];

            // Update inverted index
            self.inverted_index
                .entry(term.clone())
                .or_default()
                .insert(doc_id.clone(), tf);

            // Update document frequency
            self.doc_frequencies
                .entry(term)
                .and_modify(|df| *df += 1)
                .or_insert(1);
        }

        // Update doc lengths
        self.doc_lengths.insert(doc_id.clone(), doc.length);

        // Update average doc length
        let total = self.total_docs.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let mut avg = self.avg_doc_length.write().unwrap();
        *avg = (*avg * (total - 1) as f32 + doc.length as f32) / total as f32;

        self.documents.insert(doc_id, doc);
        self.clear_cache();
        Ok(())
    }

    /// Remove a document
    pub fn remove_document(&self, doc_id: &str) -> Result<()> {
        if let Some((_, doc)) = self.documents.remove(doc_id) {
            // Update inverted index
            for term in doc.token_counts.keys() {
                if let Some(mut entry) = self.inverted_index.get_mut(term) {
                    entry.remove(doc_id);
                    if entry.is_empty() {
                        drop(entry);
                        self.inverted_index.remove(term);
                    }
                }

                // Update document frequency
                if let Some(mut df) = self.doc_frequencies.get_mut(term) {
                    if *df > 0 {
                        *df -= 1;
                    }
                    if *df == 0 {
                        drop(df);
                        self.doc_frequencies.remove(term);
                    }
                }
            }

            self.doc_lengths.remove(doc_id);
            let total = self.total_docs.fetch_sub(1, std::sync::atomic::Ordering::Relaxed) - 1;
            if total > 0 {
                let mut avg = self.avg_doc_length.write().unwrap();
                let sum: usize = self.doc_lengths.iter().map(|e| *e.value()).sum();
                *avg = sum as f32 / total as f32;
            } else {
                *self.avg_doc_length.write().unwrap() = 0.0;
            }

            self.clear_cache();
        }
        Ok(())
    }

    /// Search with BM25 scoring
    pub fn search(&self, query: &str, top_k: usize) -> Result<Vec<ScoredDoc>> {
        if query.trim().is_empty() {
            return Ok(Vec::new());
        }

        // Check cache
        let cache_key = format!("{}:{}", query, top_k);
        if let Some(cached) = self.query_cache.get(&cache_key) {
            return Ok(cached.clone());
        }

        let query_terms = self.tokenizer.tokenize(query);
        if query_terms.is_empty() {
            return Ok(Vec::new());
        }

        let n = self.total_docs.load(std::sync::atomic::Ordering::Relaxed) as f32;
        if n == 0.0 {
            return Ok(Vec::new());
        }

        let avg_len = *self.avg_doc_length.read().unwrap();
        let k1 = self.config.k1;
        let b = self.config.b;
        let epsilon = self.config.epsilon;

        // Compute IDF for each query term
        let mut term_idfs = HashMap::new();
        for term in &query_terms {
            let df = self.doc_frequencies.get(term).map(|e| *e.value()).unwrap_or(0) as f32;
            let idf = ((n - df + 0.5) / (df + 0.5)).ln().max(epsilon);
            term_idfs.insert(term.clone(), idf);
        }

        // Score documents in parallel
        let scored: Vec<ScoredDoc> = self.documents
            .par_iter()
            .filter_map(|entry| {
                let doc = entry.value();
                let doc_id = &doc.id;
                let doc_len = doc.length as f32;

                let mut score = 0.0f32;
                for term in &query_terms {
                    let idf = term_idfs.get(term).copied().unwrap_or(0.0);
                    if idf <= 0.0 { continue; }

                    let tf = self.inverted_index
                        .get(term)
                        .and_then(|idx| idx.get(doc_id).map(|e| *e.value() as f32))
                        .unwrap_or(0.0);

                    if tf == 0.0 { continue; }

                    // BM25 formula
                    let numerator = tf * (k1 + 1.0);
                    let denominator = tf + k1 * (1.0 - b + b * doc_len / avg_len.max(1.0));
                    score += idf * numerator / denominator;
                }

                if score > 0.0 {
                    // Generate snippet
                    let snippet = Self::generate_snippet(&doc.content, &query_terms, 200);
                    Some(ScoredDoc {
                        doc_id: doc_id.clone(),
                        score,
                        title: doc.title.clone(),
                        snippet,
                    })
                } else {
                    None
                }
            })
            .collect();

        // Sort by score descending
        let mut scored = scored;
        scored.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
        scored.truncate(top_k);

        // Cache results
        self.query_cache.put(cache_key, scored.clone());

        Ok(scored)
    }

    fn generate_snippet(content: &str, query_terms: &[String], max_len: usize) -> String {
        let lower = content.to_lowercase();
        let mut best_pos = 0;
        let mut best_score = 0;

        // Find position with most query terms
        for (i, window) in lower.as_bytes().windows(100).enumerate() {
            let window_str = String::from_utf8_lossy(window);
            let mut score = 0;
            for term in query_terms {
                if window_str.contains(term) {
                    score += 1;
                }
            }
            if score > best_score {
                best_score = score;
                best_pos = i;
            }
        }

        let start = best_pos.saturating_sub(50);
        let end = (best_pos + max_len).min(content.len());
        let snippet = &content[start..end];

        if start > 0 { format!("...{}", snippet) } else { snippet.to_string() }
    }

    fn clear_cache(&self) {
        self.query_cache.clear();
    }

    /// Get index statistics
    pub fn stats(&self) -> IndexStats {
        IndexStats {
            total_documents: self.total_docs.load(std::sync::atomic::Ordering::Relaxed),
            total_terms: self.inverted_index.len(),
            avg_doc_length: *self.avg_doc_length.read().unwrap(),
        }
    }

    /// Serialize index to bytes
    pub fn serialize(&self) -> Result<Vec<u8>> {
        let data = SerializableIndex {
            config: self.config.clone(),
            documents: self.documents.iter().map(|e| e.value().clone()).collect(),
        };
        bincode::serialize(&data).map_err(|e| Bm25Error::SerializationError(e.to_string()))
    }

    /// Deserialize index from bytes
    pub fn deserialize(data: &[u8], language: &str) -> Result<Self> {
        let loaded: SerializableIndex = bincode::deserialize(data)
            .map_err(|e| Bm25Error::SerializationError(e.to_string()))?;

        let index = Self::new(loaded.config, language);
        for doc in loaded.documents {
            index.add_document(doc)?;
        }
        Ok(index)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SerializableIndex {
    config: Bm25Config,
    documents: Vec<Document>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexStats {
    pub total_documents: usize,
    pub total_terms: usize,
    pub avg_doc_length: f32,
}

/// Batch indexing for bulk operations
pub struct BatchIndexer {
    index: Arc<Bm25Index>,
    buffer: Vec<Document>,
    batch_size: usize,
}

impl BatchIndexer {
    pub fn new(index: Arc<Bm25Index>, batch_size: usize) -> Self {
        Self {
            index,
            buffer: Vec::with_capacity(batch_size),
            batch_size,
        }
    }

    pub fn add(&mut self, doc: Document) -> Result<()> {
        self.buffer.push(doc);
        if self.buffer.len() >= self.batch_size {
            self.flush()?;
        }
        Ok(())
    }

    pub fn flush(&mut self) -> Result<()> {
        for doc in self.buffer.drain(..) {
            self.index.add_document(doc)?;
        }
        Ok(())
    }
}

impl Drop for BatchIndexer {
    fn drop(&mut self) {
        let _ = self.flush();
    }
}

/// WASM bindings
#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    use serde_wasm_bindgen;

    #[wasm_bindgen]
    pub struct WasmBm25Index {
        inner: Bm25Index,
    }

    #[wasm_bindgen]
    impl WasmBm25Index {
        #[wasm_bindgen(constructor)]
        pub fn new(language: String) -> Self {
            console_error_panic_hook::set_once();
            Self {
                inner: Bm25Index::new(Bm25Config::default(), &language),
            }
        }

        #[wasm_bindgen]
        pub fn add_document(&mut self, id: String, title: String, content: String) -> Result<(), JsValue> {
            let doc = Document::new(id, title, content);
            self.inner.add_document(doc).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen]
        pub fn remove_document(&mut self, id: String) -> Result<(), JsValue> {
            self.inner.remove_document(&id).map_err(|e| JsValue::from_str(&e.to_string()))
        }

        #[wasm_bindgen]
        pub fn search(&self, query: String, top_k: usize) -> Result<JsValue, JsValue> {
            let results = self.inner.search(&query, top_k)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(serde_wasm_bindgen::to_value(&results)?)
        }

        #[wasm_bindgen]
        pub fn stats(&self) -> Result<JsValue, JsValue> {
            let stats = self.inner.stats();
            Ok(serde_wasm_bindgen::to_value(&stats)?)
        }

        #[wasm_bindgen]
        pub fn serialize(&self) -> Result<Uint8Array, JsValue> {
            let data = self.inner.serialize()
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Uint8Array::from(&data[..]))
        }

        #[wasm_bindgen]
        pub fn deserialize(data: &[u8], language: String) -> Result<WasmBm25Index, JsValue> {
            let inner = Bm25Index::deserialize(data, &language)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(WasmBm25Index { inner })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_tokenizer() {
        let tok = Tokenizer::new("english");
        let tokens = tok.tokenize("The quick brown fox jumps over the lazy dog");
        assert!(tokens.contains(&"quick".to_string()));
        assert!(tokens.contains(&"brown".to_string()));
        assert!(tokens.contains(&"fox".to_string()));
        assert!(!tokens.contains(&"the".to_string())); // stop word
    }

    #[test]
    fn test_bm25_basic() {
        let index = Bm25Index::new(Bm25Config::default(), "english");

        index.add_document(Document::new(
            "1".to_string(),
            "Rust Programming".to_string(),
            "Rust is a systems programming language focused on safety and performance".to_string(),
        )).unwrap();

        index.add_document(Document::new(
            "2".to_string(),
            "Python Programming".to_string(),
            "Python is a high-level programming language for data science and web development".to_string(),
        )).unwrap();

        let results = index.search("programming language", 10).unwrap();
        assert_eq!(results.len(), 2);
        assert!(results[0].score > 0.0);
    }

    #[test]
    fn test_bm25_ranking() {
        let index = Bm25Index::new(Bm25Config::default(), "english");

        // Doc 1: mentions "rust" many times
        index.add_document(Document::new(
            "1".to_string(),
            "Rust Guide".to_string(),
            "Rust Rust Rust programming language Rust safety Rust performance".to_string(),
        )).unwrap();

        // Doc 2: mentions "rust" once
        index.add_document(Document::new(
            "2".to_string(),
            "Language Comparison".to_string(),
            "Python and Rust are different languages".to_string(),
        )).unwrap();

        let results = index.search("Rust", 10).unwrap();
        assert_eq!(results.len(), 2);
        assert!(results[0].doc_id == "1"); // Should rank higher
    }

    #[test]
    fn test_remove_document() {
        let index = Bm25Index::new(Bm25Config::default(), "english");

        index.add_document(Document::new(
            "1".to_string(),
            "Test".to_string(),
            "Test content".to_string(),
        )).unwrap();

        index.remove_document("1").unwrap();
        let results = index.search("test", 10).unwrap();
        assert_eq!(results.len(), 0);
    }

    #[test]
    fn test_serialization() {
        let index = Bm25Index::new(Bm25Config::default(), "english");
        index.add_document(Document::new(
            "1".to_string(),
            "Test".to_string(),
            "Test content for serialization".to_string(),
        )).unwrap();

        let data = index.serialize().unwrap();
        let loaded = Bm25Index::deserialize(&data, "english").unwrap();

        let results = loaded.search("serialization", 10).unwrap();
        assert_eq!(results.len(), 1);
    }
}