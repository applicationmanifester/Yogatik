/**
 * yogatik-data-convert — Data conversion: CSV/JSON streaming parse, RFC 4180, type detection, format conversion
 * Port of frontend/src/tools/dataConvert.js and dataConvert.ts
 */

use csv::{ReaderBuilder, WriterBuilder, Trim};
use encoding_rs::{Encoding, UTF_8};
use rayon::prelude::*;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Cursor, Read, Write};
use thiserror::Error;

#[derive(Error, Debug)]
pub enum ConvertError {
    #[error("CSV error: {0}")]
    CsvError(#[from] csv::Error),
    #[error("JSON error: {0}")]
    JsonError(#[from] serde_json::Error),
    #[error("IO error: {0}")]
    IoError(#[from] std::io::Error),
    #[error("Encoding error: {0}")]
    EncodingError(String),
    #[error("Type detection failed: {0}")]
    TypeDetectionError(String),
}

pub type Result<T> = std::result::Result<T, ConvertError>;

/// Detected column type
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColumnType {
    String,
    Integer,
    Float,
    Boolean,
    DateTime,
    Date,
    Time,
    Currency,
    Percentage,
    Null,
}

/// Type detection result for a column
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnProfile {
    pub name: String,
    pub detected_type: ColumnType,
    pub confidence: f32,
    pub null_count: usize,
    pub unique_count: usize,
    pub min: Option<String>,
    pub max: Option<String>,
    pub sample_values: Vec<String>,
}

/// CSV parsing options
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CsvOptions {
    pub delimiter: u8,
    pub has_headers: bool,
    pub trim: Trim,
    pub flexible: bool,
    pub comment: Option<u8>,
    pub quote: u8,
    pub escape: Option<u8>,
    pub encoding: String, // "utf-8", "latin1", etc.
}

impl Default for CsvOptions {
    fn default() -> Self {
        Self {
            delimiter: b',',
            has_headers: true,
            trim: Trim::All,
            flexible: true,
            comment: None,
            quote: b'"',
            escape: Some(b'"'),
            encoding: "utf-8".to_string(),
        }
    }
}

/// Type detector for CSV columns
pub struct TypeDetector {
    int_regex: regex::Regex,
    float_regex: regex::Regex,
    currency_regex: regex::Regex,
    percentage_regex: regex::Regex,
    bool_regex: regex::Regex,
    date_regex: regex::Regex,
    datetime_regex: regex::Regex,
    time_regex: regex::Regex,
}

impl Default for TypeDetector {
    fn default() -> Self {
        Self {
            int_regex: regex::Regex::new(r"^[-+]?\d+$").unwrap(),
            float_regex: regex::Regex::new(r"^[-+]?\d*\.\d+([eE][-+]?\d+)?$").unwrap(),
            currency_regex: regex::Regex::new(r"^[$€£₹]\s?[-+]?\d{1,3}(,\d{3})*(\.\d{2})?$").unwrap(),
            percentage_regex: regex::Regex::new(r"^[-+]?\d*\.?\d+\s?%$").unwrap(),
            bool_regex: regex::Regex::new(r"^(true|false|yes|no|y|n|1|0)$").unwrap(),
            date_regex: regex::Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap(),
            datetime_regex: regex::Regex::new(r"^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$").unwrap(),
            time_regex: regex::Regex::new(r"^\d{2}:\d{2}:\d{2}(?:\.\d+)?$").unwrap(),
        }
    }
}

impl TypeDetector {
    pub fn detect(&self, values: &[String]) -> ColumnProfile {
        let non_null: Vec<&str> = values.iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("null") && !s.eq_ignore_ascii_case("na"))
            .collect();

        let null_count = values.len() - non_null.len();
        let unique_count = non_null.iter().collect::<std::collections::HashSet<_>>().len();

        if non_null.is_empty() {
            return ColumnProfile {
                name: String::new(),
                detected_type: ColumnType::Null,
                confidence: 1.0,
                null_count,
                unique_count: 0,
                min: None,
                max: None,
                sample_values: Vec::new(),
            };
        }

        // Try each type in order of specificity
        let (detected_type, confidence) = if self.is_boolean(&non_null) {
            (ColumnType::Boolean, 0.95)
        } else if self.is_currency(&non_null) {
            (ColumnType::Currency, 0.9)
        } else if self.is_percentage(&non_null) {
            (ColumnType::Percentage, 0.9)
        } else if self.is_datetime(&non_null) {
            (ColumnType::DateTime, 0.95)
        } else if self.is_date(&non_null) {
            (ColumnType::Date, 0.95)
        } else if self.is_time(&non_null) {
            (ColumnType::Time, 0.9)
        } else if self.is_integer(&non_null) {
            (ColumnType::Integer, 0.95)
        } else if self.is_float(&non_null) {
            (ColumnType::Float, 0.9)
        } else {
            (ColumnType::String, 0.5)
        };

        let (min, max) = match detected_type {
            ColumnType::Integer => {
                let nums: Vec<i64> = non_null.iter().filter_map(|s| s.parse().ok()).collect();
                if !nums.is_empty() {
                    (Some(nums.iter().min().unwrap().to_string()), Some(nums.iter().max().unwrap().to_string()))
                } else { (None, None) }
            }
            ColumnType::Float | ColumnType::Currency | ColumnType::Percentage => {
                let nums: Vec<f64> = non_null.iter().filter_map(|s| self.parse_number(s)).collect();
                if !nums.is_empty() {
                    (Some(nums.iter().fold(f64::INFINITY, |a, &b| a.min(b)).to_string()),
                     Some(nums.iter().fold(f64::NEG_INFINITY, |a, &b| a.max(b)).to_string()))
                } else { (None, None) }
            }
            ColumnType::Date | ColumnType::DateTime | ColumnType::Time => {
                (non_null.iter().min().map(|s| s.to_string()), non_null.iter().max().map(|s| s.to_string()))
            }
            _ => {
                let lens: Vec<usize> = non_null.iter().map(|s| s.len()).collect();
                if !lens.is_empty() {
                    (Some(lens.iter().min().unwrap().to_string()), Some(lens.iter().max().unwrap().to_string()))
                } else { (None, None) }
            }
        };

        ColumnProfile {
            name: String::new(),
            detected_type,
            confidence,
            null_count,
            unique_count,
            min,
            max,
            sample_values: non_null.iter().take(5).map(|s| s.to_string()).collect(),
        }
    }

    fn is_boolean(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.bool_regex.is_match(v.to_lowercase().as_str()))
    }

    fn is_currency(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.currency_regex.is_match(v))
    }

    fn is_percentage(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.percentage_regex.is_match(v))
    }

    fn is_datetime(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.datetime_regex.is_match(v))
    }

    fn is_date(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.date_regex.is_match(v))
    }

    fn is_time(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.time_regex.is_match(v))
    }

    fn is_integer(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.int_regex.is_match(v))
    }

    fn is_float(&self, values: &[&str]) -> bool {
        values.iter().all(|v| self.float_regex.is_match(v) || self.int_regex.is_match(v))
    }

    fn parse_number(&self, s: &str) -> Option<f64> {
        let cleaned = s.replace(&['$', '€', '£', '₹', ',', '%', ' '][..], "");
        cleaned.parse().ok()
    }
}

/// Main CSV processor
pub struct CsvProcessor;

impl CsvProcessor {
    /// Parse CSV to JSON (streaming for large files)
    pub fn csv_to_json<R: Read>(reader: R, options: CsvOptions) -> Result<Vec<Value>> {
        let mut rdr = ReaderBuilder::new()
            .delimiter(options.delimiter)
            .has_headers(options.has_headers)
            .trim(options.trim)
            .flexible(options.flexible)
            .comment(options.comment)
            .quote(options.quote)
            .escape(options.escape)
            .from_reader(reader);

        let headers = if options.has_headers {
            rdr.headers()?.clone()
        } else {
            // Generate column names
            let first = rdr.records().next().transpose()?;
            let len = first.as_ref().map(|r| r.len()).unwrap_or(0);
            csv::StringRecord::from((0..len).map(|i| format!("col_{}", i)).collect::<Vec<_>>())
        };

        let mut records = Vec::new();
        for result in rdr.records() {
            let record = result?;
            let mut obj = serde_json::Map::new();
            for (i, header) in headers.iter().enumerate() {
                let value = record.get(i).unwrap_or("");
                obj.insert(header.to_string(), Value::String(value.to_string()));
            }
            records.push(Value::Object(obj));
        }
        Ok(records)
    }

    /// Parse CSV with type detection and conversion
    pub fn csv_to_typed<R: Read>(reader: R, options: CsvOptions) -> Result<(Vec<HashMap<String, Value>>, Vec<ColumnProfile>)> {
        let mut rdr = ReaderBuilder::new()
            .delimiter(options.delimiter)
            .has_headers(options.has_headers)
            .trim(options.trim)
            .flexible(options.flexible)
            .comment(options.comment)
            .quote(options.quote)
            .escape(options.escape)
            .from_reader(reader);

        let headers = if options.has_headers {
            rdr.headers()?.clone()
        } else {
            let first = rdr.records().next().transpose()?;
            let len = first.as_ref().map(|r| r.len()).unwrap_or(0);
            csv::StringRecord::from((0..len).map(|i| format!("col_{}", i)).collect::<Vec<_>>())
        };

        let mut column_data: Vec<Vec<String>> = vec![Vec::new(); headers.len()];
        let mut raw_records = Vec::new();

        // Collect all data
        for result in rdr.records() {
            let record = result?;
            let mut row = HashMap::new();
            for (i, header) in headers.iter().enumerate() {
                let value = record.get(i).unwrap_or("").to_string();
                column_data[i].push(value.clone());
                row.insert(header.to_string(), Value::String(value));
            }
            raw_records.push(row);
        }

        // Detect types
        let detector = TypeDetector::default();
        let mut profiles = Vec::new();
        for (i, header) in headers.iter().enumerate() {
            let mut profile = detector.detect(&column_data[i]);
            profile.name = header.to_string();
            profiles.push(profile);
        }

        // Convert with detected types
        let mut typed_records = Vec::new();
        for raw in raw_records {
            let mut typed = HashMap::new();
            for (i, (header, profile)) in headers.iter().zip(profiles.iter()).enumerate() {
                let value = raw.get(header).cloned().unwrap_or(Value::Null);
                let typed_value = Self::convert_value(value, &profile.detected_type);
                typed.insert(header.to_string(), typed_value);
            }
            typed_records.push(typed);
        }

        Ok((typed_records, profiles))
    }

    fn convert_value(value: Value, col_type: &ColumnType) -> Value {
        match (value, col_type) {
            (Value::String(s), ColumnType::Integer) => s.parse::<i64>().map(Value::Number).unwrap_or(Value::Null),
            (Value::String(s), ColumnType::Float) => s.parse::<f64>().map(|f| serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null)).unwrap_or(Value::Null),
            (Value::String(s), ColumnType::Boolean) => {
                let lower = s.to_lowercase();
                Value::Bool(matches!(lower.as_str(), "true" | "yes" | "y" | "1"))
            }
            (Value::String(s), ColumnType::Currency) => {
                let cleaned = s.replace(&['$', '€', '£', '₹', ',', ' '][..], "");
                cleaned.parse::<f64>().map(|f| serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null)).unwrap_or(Value::Null)
            }
            (Value::String(s), ColumnType::Percentage) => {
                let cleaned = s.replace('%', "").trim().to_string();
                cleaned.parse::<f64>().map(|f| serde_json::Number::from_f64(f / 100.0).map(Value::Number).unwrap_or(Value::Null)).unwrap_or(Value::Null)
            }
            (Value::String(s), ColumnType::Date | ColumnType::DateTime | ColumnType::Time) => {
                // Keep as ISO string
                Value::String(s)
            }
            (Value::String(s), ColumnType::Null) => Value::Null,
            _ => value,
        }
    }

    /// Write JSON to CSV
    pub fn json_to_csv<W: Write>(records: &[Value], writer: W, options: CsvOptions) -> Result<()> {
        if records.is_empty() {
            return Ok(());
        }

        let mut wtr = WriterBuilder::new()
            .delimiter(options.delimiter)
            .quote(options.quote)
            .escape(options.escape)
            .from_writer(writer);

        // Extract headers from first object
        if let Value::Object(first) = &records[0] {
            let headers: Vec<String> = first.keys().cloned().collect();
            wtr.write_record(&headers)?;

            for record in records {
                if let Value::Object(obj) = record {
                    let row: Vec<String> = headers.iter()
                        .map(|h| obj.get(h).map(|v| Self::value_to_string(v)).unwrap_or_default())
                        .collect();
                    wtr.write_record(&row)?;
                }
            }
        }
        wtr.flush()?;
        Ok(())
    }

    fn value_to_string(v: &Value) -> String {
        match v {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            Value::Bool(b) => b.to_string(),
            Value::Null => String::new(),
            _ => v.to_string(),
        }
    }

    /// Convert between formats
    pub fn convert(input: &[u8], from: &str, to: &str, options: Option<CsvOptions>) -> Result<Vec<u8>> {
        let opts = options.unwrap_or_default();

        match (from, to) {
            ("csv", "json") => {
                let records = Self::csv_to_json(Cursor::new(input), opts)?;
                Ok(serde_json::to_vec_pretty(&records)?)
            }
            ("csv", "jsonl") => {
                let records = Self::csv_to_json(Cursor::new(input), opts)?;
                let mut out = Vec::new();
                for record in records {
                    serde_json::to_writer(&mut out, &record)?;
                    out.write_all(b"\n")?;
                }
                Ok(out)
            }
            ("json", "csv") => {
                let records: Vec<Value> = serde_json::from_slice(input)?;
                let mut out = Vec::new();
                Self::json_to_csv(&records, &mut out, opts)?;
                Ok(out)
            }
            ("jsonl", "csv") => {
                let reader = BufReader::new(Cursor::new(input));
                let mut records = Vec::new();
                for line in reader.lines() {
                    records.push(serde_json::from_str(&line?)?);
                }
                let mut out = Vec::new();
                Self::json_to_csv(&records, &mut out, opts)?;
                Ok(out)
            }
            ("csv", "tsv") => {
                let mut opts = opts;
                opts.delimiter = b'\t';
                let records = Self::csv_to_json(Cursor::new(input), opts)?;
                let mut out = Vec::new();
                Self::json_to_csv(&records, &mut out, opts)?;
                Ok(out)
            }
            ("tsv", "csv") => {
                let mut opts = opts;
                opts.delimiter = b'\t';
                let records = Self::csv_to_json(Cursor::new(input), opts)?;
                let mut out = Vec::new();
                Self::json_to_csv(&records, &mut out, CsvOptions::default())?;
                Ok(out)
            }
            _ => Err(ConvertError::TypeDetectionError(format!("Unsupported conversion: {} -> {}", from, to))),
        }
    }

    /// Detect encoding
    pub fn detect_encoding(data: &[u8]) -> &'static Encoding {
        // Simple heuristic: check for BOM
        if data.starts_with(b"\xEF\xBB\xBF") { return UTF_8; }
        // Default to UTF-8
        UTF_8
    }

    /// Transcode to UTF-8
    pub fn transcode_to_utf8(data: &[u8], from_encoding: &str) -> Result<Vec<u8>> {
        let encoding = Encoding::for_label(from_encoding.as_bytes())
            .ok_or_else(|| ConvertError::EncodingError(format!("Unknown encoding: {}", from_encoding)))?;
        let (decoded, _, had_errors) = encoding.decode(data);
        if had_errors {
            return Err(ConvertError::EncodingError("Encoding errors detected".to_string()));
        }
        Ok(decoded.into_owned().into_bytes())
    }
}

/// DataFrame-like structure for in-memory analytics
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DataFrame {
    pub columns: Vec<String>,
    pub dtypes: Vec<ColumnType>,
    pub data: Vec<Vec<Value>>, // Column-major for cache efficiency
    pub row_count: usize,
}

impl DataFrame {
    pub fn new(columns: Vec<String>, dtypes: Vec<ColumnType>) -> Self {
        Self {
            columns,
            dtypes,
            data: Vec::new(),
            row_count: 0,
        }
    }

    pub fn add_row(&mut self, row: Vec<Value>) -> Result<()> {
        if row.len() != self.columns.len() {
            return Err(ConvertError::TypeDetectionError("Row length mismatch".to_string()));
        }
        for (i, val) in row.into_iter().enumerate() {
            if self.data.len() <= i {
                self.data.push(Vec::with_capacity(1024));
            }
            self.data[i].push(val);
        }
        self.row_count += 1;
        Ok(())
    }

    pub fn column(&self, name: &str) -> Option<&Vec<Value>> {
        let idx = self.columns.iter().position(|c| c == name)?;
        self.data.get(idx)
    }

    pub fn filter<F>(&self, col: &str, pred: F) -> DataFrame
    where F: Fn(&Value) -> bool {
        let idx = self.columns.iter().position(|c| c == col).unwrap();
        let mut out = DataFrame::new(self.columns.clone(), self.dtypes.clone());
        for row_idx in 0..self.row_count {
            if pred(&self.data[idx][row_idx]) {
                let row: Vec<Value> = self.data.iter().map(|col| col[row_idx].clone()).collect();
                out.add_row(row).unwrap();
            }
        }
        out
    }

    pub fn group_by(&self, col: &str) -> HashMap<Value, DataFrame> {
        let idx = self.columns.iter().position(|c| c == col).unwrap();
        let mut groups: HashMap<Value, Vec<usize>> = HashMap::new();
        for row_idx in 0..self.row_count {
            let key = self.data[idx][row_idx].clone();
            groups.entry(key).or_default().push(row_idx);
        }

        groups.into_iter().map(|(key, rows)| {
            let mut df = DataFrame::new(self.columns.clone(), self.dtypes.clone());
            for row_idx in rows {
                let row: Vec<Value> = self.data.iter().map(|col| col[row_idx].clone()).collect();
                df.add_row(row).unwrap();
            }
            (key, df)
        }).collect()
    }

    pub fn aggregate(&self, group_col: &str, agg_col: &str, op: AggregateOp) -> DataFrame {
        let groups = self.group_by(group_col);
        let mut out = DataFrame::new(
            vec![group_col.to_string(), format!("{}_{:?}", agg_col, op)],
            vec![ColumnType::String, ColumnType::Float],
        );

        for (key, df) in groups {
            let values: Vec<f64> = df.column(agg_col).unwrap().iter()
                .filter_map(|v| match v {
                    Value::Number(n) => n.as_f64(),
                    Value::String(s) => s.parse().ok(),
                    _ => None,
                }).collect();

            let result = match op {
                AggregateOp::Sum => values.iter().sum(),
                AggregateOp::Mean => values.iter().sum::<f64>() / values.len().max(1) as f64,
                AggregateOp::Min => values.iter().fold(f64::INFINITY, |a, &b| a.min(b)),
                AggregateOp::Max => values.iter().fold(f64::NEG_INFINITY, |a, &b| a.max(b)),
                AggregateOp::Count => values.len() as f64,
                AggregateOp::Std => {
                    let mean = values.iter().sum::<f64>() / values.len().max(1) as f64;
                    let var = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / values.len().max(1) as f64;
                    var.sqrt()
                }
            };

            out.add_row(vec![Value::String(key.to_string()), Value::Number(serde_json::Number::from_f64(result).unwrap())]).unwrap();
        }
        out
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub enum AggregateOp {
    Sum,
    Mean,
    Min,
    Max,
    Count,
    Std,
}

/// WASM bindings
#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;
    use js_sys::Uint8Array;

    #[wasm_bindgen]
    pub struct WasmCsvProcessor;

    #[wasm_bindgen]
    impl WasmCsvProcessor {
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            console_error_panic_hook::set_once();
            Self
        }

        #[wasm_bindgen]
        pub fn csv_to_json(&self, data: &[u8], options: JsValue) -> Result<JsValue, JsValue> {
            let opts: CsvOptions = serde_wasm_bindgen::from_value(options).unwrap_or_default();
            let records = CsvProcessor::csv_to_json(Cursor::new(data), opts)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(serde_wasm_bindgen::to_value(&records)?)
        }

        #[wasm_bindgen]
        pub fn csv_to_typed(&self, data: &[u8], options: JsValue) -> Result<JsValue, JsValue> {
            let opts: CsvOptions = serde_wasm_bindgen::from_value(options).unwrap_or_default();
            let (records, profiles) = CsvProcessor::csv_to_typed(Cursor::new(data), opts)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(serde_wasm_bindgen::to_value(&json!({ "records": records, "profiles": profiles }))?)
        }

        #[wasm_bindgen]
        pub fn json_to_csv(&self, records: JsValue, options: JsValue) -> Result<Uint8Array, JsValue> {
            let records: Vec<Value> = serde_wasm_bindgen::from_value(records)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let opts: CsvOptions = serde_wasm_bindgen::from_value(options).unwrap_or_default();
            let mut out = Vec::new();
            CsvProcessor::json_to_csv(&records, &mut out, opts)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Uint8Array::from(&out[..]))
        }

        #[wasm_bindgen]
        pub fn convert(&self, data: Uint8Array, from: String, to: String, options: JsValue) -> Result<Uint8Array, JsValue> {
            let opts: Option<CsvOptions> = if options.is_undefined() { None } else {
                Some(serde_wasm_bindgen::from_value(options).unwrap())
            };
            let out = CsvProcessor::convert(&data.to_vec(), &from, &to, opts)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(Uint8Array::from(&out[..]))
        }

        #[wasm_bindgen]
        pub fn detect_types(&self, data: &[u8], options: JsValue) -> Result<JsValue, JsValue> {
            let opts: CsvOptions = serde_wasm_bindgen::from_value(options).unwrap_or_default();
            let (_, profiles) = CsvProcessor::csv_to_typed(Cursor::new(data), opts)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            Ok(serde_wasm_bindgen::to_value(&profiles)?)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_csv_to_json() {
        let csv = "name,age,city\nAlice,30,NYC\nBob,25,LA";
        let records = CsvProcessor::csv_to_json(csv.as_bytes(), CsvOptions::default()).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0]["name"], "Alice");
        assert_eq!(records[0]["age"], "30");
    }

    #[test]
    fn test_type_detection() {
        let detector = TypeDetector::default();

        let ints = vec!["1", "2", "3", "100"];
        let profile = detector.detect(&ints);
        assert_eq!(profile.detected_type, ColumnType::Integer);

        let floats = vec!["1.5", "2.7", "3.14"];
        let profile = detector.detect(&floats);
        assert_eq!(profile.detected_type, ColumnType::Float);

        let bools = vec!["true", "false", "yes", "no"];
        let profile = detector.detect(&bools);
        assert_eq!(profile.detected_type, ColumnType::Boolean);

        let currency = vec!["$100.00", "$2,500.50", "€99.99"];
        let profile = detector.detect(&currency);
        assert_eq!(profile.detected_type, ColumnType::Currency);
    }

    #[test]
    fn test_csv_roundtrip() {
        let csv = "id,name,price\n1,Widget,19.99\n2,Gadget,29.99";
        let records = CsvProcessor::csv_to_json(csv.as_bytes(), CsvOptions::default()).unwrap();
        let mut out = Vec::new();
        CsvProcessor::json_to_csv(&records, &mut out, CsvOptions::default()).unwrap();
        let out_str = String::from_utf8(out).unwrap();
        assert!(out_str.contains("Widget"));
        assert!(out_str.contains("19.99"));
    }

    #[test]
    fn test_json_to_csv() {
        let records = vec![
            json!({"id": 1, "name": "A", "value": 100}),
            json!({"id": 2, "name": "B", "value": 200}),
        ];
        let mut out = Vec::new();
        CsvProcessor::json_to_csv(&records, &mut out, CsvOptions::default()).unwrap();
        let out_str = String::from_utf8(out).unwrap();
        assert!(out_str.contains("id,name,value"));
        assert!(out_str.contains("1,A,100"));
    }

    #[test]
    fn test_tsv_conversion() {
        let tsv = "col1\tcol2\ta\tb";
        let mut opts = CsvOptions::default();
        opts.delimiter = b'\t';
        let records = CsvProcessor::csv_to_json(tsv.as_bytes(), opts).unwrap();
        assert_eq!(records[0]["col1"], "a");
    }

    #[test]
    fn test_dataframe() {
        let mut df = DataFrame::new(
            vec!["a".into(), "b".into()],
            vec![ColumnType::Integer, ColumnType::Float],
        );
        df.add_row(vec![Value::Number(1.into()), Value::Number(serde_json::Number::from_f64(2.5).unwrap())]).unwrap();
        df.add_row(vec![Value::Number(2.into()), Value::Number(serde_json::Number::from_f64(3.5).unwrap())]).unwrap();

        assert_eq!(df.row_count, 2);
        assert_eq!(df.column("a").unwrap().len(), 2);

        let filtered = df.filter("a", |v| v.as_i64().unwrap() > 1);
        assert_eq!(filtered.row_count, 1);

        let groups = df.group_by("a");
        assert_eq!(groups.len(), 2);
    }

    #[test]
    fn test_aggregate() {
        let mut df = DataFrame::new(
            vec!["group".into(), "value".into()],
            vec![ColumnType::String, ColumnType::Float],
        );
        df.add_row(vec!["A".into(), Value::Number(10.0.into())]).unwrap();
        df.add_row(vec!["A".into(), Value::Number(20.0.into())]).unwrap();
        df.add_row(vec!["B".into(), Value::Number(30.0.into())]).unwrap();

        let agg = df.aggregate("group", "value", AggregateOp::Sum);
        assert_eq!(agg.row_count, 2);
    }
}