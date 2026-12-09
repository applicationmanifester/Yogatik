/**
 * yogatik-lip-sync — Lip-sync: phoneme-to-viseme mapping, timing alignment, mouth shape generation
 * Port of frontend/src/video/lipSync.ts
 */

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum LipSyncError {
    #[error("Phoneme not found: {0}")]
    PhonemeNotFound(String),
    #[error("Invalid timing: {0}")]
    InvalidTiming(String),
    #[error("Viseme mapping error: {0}")]
    VisemeMappingError(String),
}

pub type Result<T> = std::result::Result<T, LipSyncError>;

/// Viseme (visual phoneme) - mouth shape for lip-sync
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Viseme {
    /// Silent / closed mouth
    Sil,
    /// Bilabial: P, B, M
    PP,
    /// Labiodental: F, V
    FF,
    /// Dental: TH (voiced/unvoiced)
    TH,
    /// Alveolar: T, D, N, L, S, Z
    DD,
    /// Palatal: SH, CH, J, ZH
    KK,
    /// Velar: K, G, NG
    GG,
    /// Vowels - high front: EE, IH
    EE,
    /// Vowels - mid front: EH, AE
    EH,
    /// Vowels - low front: AA
    AA,
    /// Vowels - mid central: AH, UH
    AH,
    /// Vowels - high back: OO, UW
    OO,
    /// Vowels - mid back: OH, AO
    OH,
    /// Diphthongs: AY, AW, OY
    AY,
    /// R-colored vowels: ER
    ER,
}

impl Viseme {
    pub fn all() -> Vec<Viseme> {
        vec![
            Viseme::Sil, Viseme::PP, Viseme::FF, Viseme::TH, Viseme::DD,
            Viseme::KK, Viseme::GG, Viseme::EE, Viseme::EH, Viseme::AA,
            Viseme::AH, Viseme::OO, Viseme::OH, Viseme::AY, Viseme::ER,
        ]
    }

    /// Get mouth shape parameters for rendering
    pub fn mouth_shape(&self) -> MouthShape {
        match self {
            Viseme::Sil => MouthShape { openness: 0.0, width: 0.1, teeth_visible: false, tongue_visible: false },
            Viseme::PP => MouthShape { openness: 0.0, width: 0.3, teeth_visible: false, tongue_visible: false },
            Viseme::FF => MouthShape { openness: 0.15, width: 0.4, teeth_visible: true, tongue_visible: false },
            Viseme::TH => MouthShape { openness: 0.2, width: 0.35, teeth_visible: true, tongue_visible: true },
            Viseme::DD => MouthShape { openness: 0.3, width: 0.5, teeth_visible: false, tongue_visible: true },
            Viseme::KK => MouthShape { openness: 0.25, width: 0.45, teeth_visible: false, tongue_visible: true },
            Viseme::GG => MouthShape { openness: 0.2, width: 0.4, teeth_visible: false, tongue_visible: true },
            Viseme::EE => MouthShape { openness: 0.2, width: 0.8, teeth_visible: true, tongue_visible: false },
            Viseme::EH => MouthShape { openness: 0.35, width: 0.7, teeth_visible: true, tongue_visible: false },
            Viseme::AA => MouthShape { openness: 0.8, width: 0.6, teeth_visible: false, tongue_visible: false },
            Viseme::AH => MouthShape { openness: 0.5, width: 0.5, teeth_visible: false, tongue_visible: false },
            Viseme::OO => MouthShape { openness: 0.2, width: 0.2, teeth_visible: false, tongue_visible: false },
            Viseme::OH => MouthShape { openness: 0.4, width: 0.35, teeth_visible: false, tongue_visible: false },
            Viseme::AY => MouthShape { openness: 0.6, width: 0.7, teeth_visible: true, tongue_visible: false },
            Viseme::ER => MouthShape { openness: 0.3, width: 0.4, teeth_visible: false, tongue_visible: true },
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct MouthShape {
    pub openness: f32,      // 0.0 = closed, 1.0 = fully open
    pub width: f32,         // 0.0 = narrow, 1.0 = wide smile
    pub teeth_visible: bool,
    pub tongue_visible: bool,
}

/// Phoneme with timing
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Phoneme {
    pub symbol: String,     // IPA symbol
    pub start_time: f32,    // Seconds
    pub end_time: f32,      // Seconds
    pub stress: u8,         // 0=none, 1=primary, 2=secondary
}

impl Phoneme {
    pub fn duration(&self) -> f32 {
        self.end_time - self.start_time
    }
}

/// Viseme with timing (for animation)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimedViseme {
    pub viseme: Viseme,
    pub start_time: f32,
    pub end_time: f32,
    pub mouth_shape: MouthShape,
}

impl TimedViseme {
    pub fn duration(&self) -> f32 {
        self.end_time - self.start_time
    }

    pub fn interpolate_at(&self, time: f32, next: Option<&TimedViseme>) -> MouthShape {
        if let Some(next_viseme) = next {
            let total = next_viseme.end_time - self.start_time;
            let elapsed = time - self.start_time;
            if total <= 0.0 { return self.mouth_shape; }
            let t = (elapsed / total).clamp(0.0, 1.0);
            lerp_mouth_shape(&self.mouth_shape, &next_viseme.mouth_shape, t)
        } else {
            self.mouth_shape
        }
    }
}

fn lerp_mouth_shape(a: &MouthShape, b: &MouthShape, t: f32) -> MouthShape {
    MouthShape {
        openness: a.openness + (b.openness - a.openness) * t,
        width: a.width + (b.width - a.width) * t,
        teeth_visible: if t > 0.5 { b.teeth_visible } else { a.teeth_visible },
        tongue_visible: if t > 0.5 { b.tongue_visible } else { a.tongue_visible },
    }
}

/// Phoneme to viseme mapping (English - based on standard viseme sets)
pub struct PhonemeToVisemeMapper {
    mapping: HashMap<String, Viseme>,
}

impl Default for PhonemeToVisemeMapper {
    fn default() -> Self {
        let mut mapping = HashMap::new();

        // Vowels
        mapping.insert("i".to_string(), Viseme::EE);       // beat
        mapping.insert("ɪ".to_string(), Viseme::EH);       // bit
        mapping.insert("e".to_string(), Viseme::EH);       // bait
        mapping.insert("ɛ".to_string(), Viseme::EH);       // bet
        mapping.insert("æ".to_string(), Viseme::AA);       // bat
        mapping.insert("ɑ".to_string(), Viseme::AA);       // bot (US)
        mapping.insert("ɔ".to_string(), Viseme::OH);       // bought
        mapping.insert("o".to_string(), Viseme::OH);       // boat
        mapping.insert("ʊ".to_string(), Viseme::OO);       // book
        mapping.insert("u".to_string(), Viseme::OO);       // boot
        mapping.insert("ʌ".to_string(), Viseme::AH);       // but
        mapping.insert("ə".to_string(), Viseme::AH);       // about (schwa)
        mapping.insert("ɜ".to_string(), Viseme::ER);       // bird
        mapping.insert("aɪ".to_string(), Viseme::AY);      // bite
        mapping.insert("aʊ".to_string(), Viseme::AY);      // bout
        mapping.insert("ɔɪ".to_string(), Viseme::AY);      // boy
        mapping.insert("oʊ".to_string(), Viseme::OH);      // boat
        mapping.insert("eɪ".to_string(), Viseme::AY);      // bait

        // Consonants - Bilabial
        mapping.insert("p".to_string(), Viseme::PP);
        mapping.insert("b".to_string(), Viseme::PP);
        mapping.insert("m".to_string(), Viseme::PP);

        // Labiodental
        mapping.insert("f".to_string(), Viseme::FF);
        mapping.insert("v".to_string(), Viseme::FF);

        // Dental
        mapping.insert("θ".to_string(), Viseme::TH);  // think
        mapping.insert("ð".to_string(), Viseme::TH);  // this

        // Alveolar
        mapping.insert("t".to_string(), Viseme::DD);
        mapping.insert("d".to_string(), Viseme::DD);
        mapping.insert("n".to_string(), Viseme::DD);
        mapping.insert("l".to_string(), Viseme::DD);
        mapping.insert("s".to_string(), Viseme::DD);
        mapping.insert("z".to_string(), Viseme::DD);
        mapping.insert("ɾ".to_string(), Viseme::DD);  // flap

        // Post-alveolar / Palatal
        mapping.insert("ʃ".to_string(), Viseme::KK);  // ship
        mapping.insert("ʒ".to_string(), Viseme::KK);  // measure
        mapping.insert("tʃ".to_string(), Viseme::KK); // church
        mapping.insert("dʒ".to_string(), Viseme::KK); // judge

        // Velar
        mapping.insert("k".to_string(), Viseme::GG);
        mapping.insert("g".to_string(), Viseme::GG);
        mapping.insert("ŋ".to_string(), Viseme::GG);

        // Glottal
        mapping.insert("h".to_string(), Viseme::AH);
        mapping.insert("ʔ".to_string(), Viseme::Sil);

        // Approximants
        mapping.insert("w".to_string(), Viseme::OO);
        mapping.insert("j".to_string(), Viseme::EE);  // yes
        mapping.insert("ɹ".to_string(), Viseme::ER);  // red

        // Common English phoneme variations (ARPAbet style)
        mapping.insert("IY".to_string(), Viseme::EE);
        mapping.insert("IH".to_string(), Viseme::EH);
        mapping.insert("EY".to_string(), Viseme::AY);
        mapping.insert("EH".to_string(), Viseme::EH);
        mapping.insert("AE".to_string(), Viseme::AA);
        mapping.insert("AA".to_string(), Viseme::AA);
        mapping.insert("AO".to_string(), Viseme::OH);
        mapping.insert("OW".to_string(), Viseme::OH);
        mapping.insert("UH".to_string(), Viseme::OO);
        mapping.insert("UW".to_string(), Viseme::OO);
        mapping.insert("AX".to_string(), Viseme::AH);
        mapping.insert("AH".to_string(), Viseme::AH);
        mapping.insert("ER".to_string(), Viseme::ER);
        mapping.insert("AY".to_string(), Viseme::AY);
        mapping.insert("AW".to_string(), Viseme::AY);
        mapping.insert("OY".to_string(), Viseme::AY);

        mapping.insert("P".to_string(), Viseme::PP);
        mapping.insert("B".to_string(), Viseme::PP);
        mapping.insert("M".to_string(), Viseme::PP);
        mapping.insert("F".to_string(), Viseme::FF);
        mapping.insert("V".to_string(), Viseme::FF);
        mapping.insert("TH".to_string(), Viseme::TH);
        mapping.insert("DH".to_string(), Viseme::TH);
        mapping.insert("T".to_string(), Viseme::DD);
        mapping.insert("D".to_string(), Viseme::DD);
        mapping.insert("N".to_string(), Viseme::DD);
        mapping.insert("L".to_string(), Viseme::DD);
        mapping.insert("S".to_string(), Viseme::DD);
        mapping.insert("Z".to_string(), Viseme::DD);
        mapping.insert("SH".to_string(), Viseme::KK);
        mapping.insert("ZH".to_string(), Viseme::KK);
        mapping.insert("CH".to_string(), Viseme::KK);
        mapping.insert("JH".to_string(), Viseme::KK);
        mapping.insert("K".to_string(), Viseme::GG);
        mapping.insert("G".to_string(), Viseme::GG);
        mapping.insert("NG".to_string(), Viseme::GG);
        mapping.insert("HH".to_string(), Viseme::AH);
        mapping.insert("W".to_string(), Viseme::OO);
        mapping.insert("Y".to_string(), Viseme::EE);
        mapping.insert("R".to_string(), Viseme::ER);

        Self { mapping }
    }
}

impl PhonemeToVisemeMapper {
    pub fn map(&self, phoneme: &str) -> Viseme {
        self.mapping.get(phoneme).copied().unwrap_or(Viseme::Sil)
    }

    pub fn map_sequence(&self, phonemes: &[Phoneme]) -> Vec<TimedViseme> {
        phonemes.iter().map(|p| {
            let viseme = self.map(&p.symbol);
            TimedViseme {
                viseme,
                start_time: p.start_time,
                end_time: p.end_time,
                mouth_shape: viseme.mouth_shape(),
            }
        }).collect()
    }
}

/// Lip-sync animation timeline
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LipSyncTimeline {
    pub visemes: Vec<TimedViseme>,
    pub total_duration: f32,
    pub fps: u32,
}

impl LipSyncTimeline {
    pub fn new(visemes: Vec<TimedViseme>, fps: u32) -> Self {
        let total_duration = visemes.last().map(|v| v.end_time).unwrap_or(0.0);
        Self { visemes, total_duration, fps }
    }

    pub fn from_phonemes(phonemes: &[Phoneme], fps: u32) -> Self {
        let mapper = PhonemeToVisemeMapper::default();
        let visemes = mapper.map_sequence(phonemes);
        Self::new(visemes, fps)
    }

    /// Get mouth shape at specific time
    pub fn mouth_shape_at(&self, time: f32) -> MouthShape {
        for (i, v) in self.visemes.iter().enumerate() {
            if time >= v.start_time && time < v.end_time {
                let next = self.visemes.get(i + 1);
                return v.interpolate_at(time, next);
            }
        }
        // Return last or silent
        self.visemes.last().map(|v| v.mouth_shape).unwrap_or(Viseme::Sil.mouth_shape())
    }

    /// Get all keyframes for animation export
    pub fn keyframes(&self) -> Vec<LipSyncKeyframe> {
        self.visemes.iter().map(|v| LipSyncKeyframe {
            time: v.start_time,
            viseme: v.viseme,
            mouth_shape: v.mouth_shape,
        }).collect()
    }

    /// Merge consecutive identical visemes
    pub fn optimize(&mut self) {
        let mut optimized = Vec::new();
        for v in self.visemes.drain(..) {
            if let Some(last) = optimized.last_mut() {
                if last.viseme == v.viseme && (v.start_time - last.end_time).abs() < 0.01 {
                    last.end_time = v.end_time;
                } else {
                    optimized.push(v);
                }
            } else {
                optimized.push(v);
            }
        }
        self.visemes = optimized;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LipSyncKeyframe {
    pub time: f32,
    pub viseme: Viseme,
    pub mouth_shape: MouthShape,
}

/// High-level lip-sync processor
pub struct LipSyncProcessor {
    mapper: PhonemeToVisemeMapper,
    smoothing_window: f32,  // Seconds
}

impl Default for LipSyncProcessor {
    fn default() -> Self {
        Self {
            mapper: PhonemeToVisemeMapper::default(),
            smoothing_window: 0.05, // 50ms smoothing
        }
    }
}

impl LipSyncProcessor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_smoothing(mut self, window: f32) -> Self {
        self.smoothing_window = window;
        self
    }

    /// Process phonemes into lip-sync timeline
    pub fn process(&self, phonemes: &[Phoneme]) -> LipSyncTimeline {
        LipSyncTimeline::from_phonemes(phonemes, 60)
    }

    /// Process text directly (uses simple heuristics, not full TTS)
    pub fn process_text(&self, text: &str, words_per_minute: f32) -> LipSyncTimeline {
        let phonemes = self.text_to_phonemes(text, words_per_minute);
        self.process(&phonemes)
    }

    /// Very rough text-to-phoneme conversion (for demos only)
    fn text_to_phonemes(&self, text: &str, wpm: f32) -> Vec<Phoneme> {
        let words: Vec<&str> = text.split_whitespace().collect();
        let ms_per_word = 60000.0 / wpm;
        let mut phonemes = Vec::new();
        let mut time = 0.0;

        for word in words {
            let word_lower = word.to_lowercase();
            let word_phonemes = self.word_to_phonemes(&word_lower);

            for (i, p) in word_phonemes.iter().enumerate() {
                let duration = ms_per_word / word_phonemes.len() as f32 / 1000.0;
                phonemes.push(Phoneme {
                    symbol: p.clone(),
                    start_time: time,
                    end_time: time + duration,
                    stress: if i == 0 { 1 } else { 0 },
                });
                time += duration;
            }

            // Pause between words
            time += 0.05;
        }

        phonemes
    }

    fn word_to_phonemes(&self, word: &str) -> Vec<String> {
        // Very simplified - real implementation would use a dictionary
        let mapper = PhonemeToVisemeMapper::default();
        word.chars()
            .filter_map(|c| {
                let s = c.to_string();
                if mapper.mapping.contains_key(&s) {
                    Some(s)
                } else {
                    None
                }
            })
            .collect()
    }

    /// Generate keyframes for animation export (e.g., for Live2D, Spine, etc.)
    pub fn generate_keyframes(&self, phonemes: &[Phoneme], fps: u32) -> Vec<LipSyncKeyframe> {
        let timeline = self.process(phonemes);
        timeline.keyframes()
    }

    /// Export for specific animation formats
    pub fn export_json(&self, phonemes: &[Phoneme]) -> String {
        let timeline = self.process(phonemes);
        serde_json::to_string_pretty(&timeline).unwrap()
    }
}

/// Viseme blendshape weights for 3D/morph targets
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisemeBlendshapes {
    pub weights: HashMap<Viseme, f32>,
}

impl VisemeBlendshapes {
    pub fn new() -> Self {
        let mut weights = HashMap::new();
        for v in Viseme::all() {
            weights.insert(v, 0.0);
        }
        Self { weights }
    }

    pub fn set(&mut self, viseme: Viseme, weight: f32) {
        self.weights.insert(viseme, weight.clamp(0.0, 1.0));
    }

    pub fn get(&self, viseme: Viseme) -> f32 {
        self.weights.get(&viseme).copied().unwrap_or(0.0)
    }

    /// Interpolate between two viseme sets
    pub fn lerp(&self, other: &VisemeBlendshapes, t: f32) -> VisemeBlendshapes {
        let mut result = Self::new();
        for v in Viseme::all() {
            let a = self.get(v);
            let b = other.get(v);
            result.set(v, a + (b - a) * t);
        }
        result
    }

    /// Apply coarticulation (blend with neighbors)
    pub fn apply_coarticulation(&mut self, context: &[Viseme], index: usize, strength: f32) {
        if context.is_empty() { return; }

        let current = context[index];
        let mut blended = self.weights.get(&current).copied().unwrap_or(0.0);

        // Blend with previous
        if index > 0 {
            let prev = context[index - 1];
            let prev_weight = self.weights.get(&prev).copied().unwrap_or(0.0);
            blended = blended * (1.0 - strength) + prev_weight * strength * 0.3;
        }

        // Blend with next
        if index + 1 < context.len() {
            let next = context[index + 1];
            let next_weight = self.weights.get(&next).copied().unwrap_or(0.0);
            blended = blended * (1.0 - strength) + next_weight * strength * 0.3;
        }

        self.weights.insert(current, blended.clamp(0.0, 1.0));
    }
}

/// Coarticulation model for smooth transitions
#[derive(Debug, Clone)]
pub struct CoarticulationModel {
    pub anticipation: f32,  // How much next viseme affects current
    pub carryover: f32,     // How much previous viseme affects current
}

impl Default for CoarticulationModel {
    fn default() -> Self {
        Self {
            anticipation: 0.3,
            carryover: 0.2,
        }
    }
}

impl CoarticulationModel {
    pub fn apply(&self, visemes: &mut [TimedViseme]) {
        if visemes.len() < 3 { return; }

        for i in 1..visemes.len() - 1 {
            let prev = visemes[i - 1].mouth_shape;
            let curr = &mut visemes[i].mouth_shape;
            let next = visemes[i + 1].mouth_shape;

            // Anticipation: pull toward next
            curr.openness = curr.openness * (1.0 - self.anticipation) + next.openness * self.anticipation;
            curr.width = curr.width * (1.0 - self.anticipation) + next.width * self.anticipation;

            // Carryover: pull toward previous
            curr.openness = curr.openness * (1.0 - self.carryover) + prev.openness * self.carryover;
            curr.width = curr.width * (1.0 - self.carryover) + prev.width * self.carryover;
        }
    }
}

/// WASM bindings
#[cfg(all(target_arch = "wasm32", not(target_os = "wasi")))]
mod wasm {
    use super::*;
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    pub struct WasmLipSyncProcessor;

    #[wasm_bindgen]
    impl WasmLipSyncProcessor {
        #[wasm_bindgen(constructor)]
        pub fn new() -> Self {
            console_error_panic_hook::set_once();
            Self
        }

        #[wasm_bindgen]
        pub fn process_text(&self, text: String, wpm: f32) -> Result<JsValue, JsValue> {
            let processor = LipSyncProcessor::new();
            let timeline = processor.process_text(&text, wpm);
            Ok(serde_wasm_bindgen::to_value(&timeline)?)
        }

        #[wasm_bindgen]
        pub fn process_phonemes(&self, phonemes: JsValue) -> Result<JsValue, JsValue> {
            let phonemes: Vec<Phoneme> = serde_wasm_bindgen::from_value(phonemes)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let processor = LipSyncProcessor::new();
            let timeline = processor.process(&phonemes);
            Ok(serde_wasm_bindgen::to_value(&timeline)?)
        }

        #[wasm_bindgen]
        pub fn mouth_shape_at(&self, timeline: JsValue, time: f32) -> Result<JsValue, JsValue> {
            let timeline: LipSyncTimeline = serde_wasm_bindgen::from_value(timeline)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let shape = timeline.mouth_shape_at(time);
            Ok(serde_wasm_bindgen::to_value(&shape)?)
        }

        #[wasm_bindgen]
        pub fn generate_keyframes(&self, phonemes: JsValue, fps: u32) -> Result<JsValue, JsValue> {
            let phonemes: Vec<Phoneme> = serde_wasm_bindgen::from_value(phonemes)
                .map_err(|e| JsValue::from_str(&e.to_string()))?;
            let processor = LipSyncProcessor::new();
            let keyframes = processor.generate_keyframes(&phonemes, fps);
            Ok(serde_wasm_bindgen::to_value(&keyframes)?)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_viseme_mouth_shapes() {
        assert_eq!(Viseme::Sil.mouth_shape().openness, 0.0);
        assert_eq!(Viseme::AA.mouth_shape().openness, 0.8);
        assert_eq!(Viseme::OO.mouth_shape().width, 0.2);
        assert!(Viseme::EE.mouth_shape().teeth_visible);
        assert!(Viseme::TH.mouth_shape().tongue_visible);
    }

    #[test]
    fn test_phoneme_mapping() {
        let mapper = PhonemeToVisemeMapper::default();

        assert_eq!(mapper.map("p"), Viseme::PP);
        assert_eq!(mapper.map("b"), Viseme::PP);
        assert_eq!(mapper.map("m"), Viseme::PP);

        assert_eq!(mapper.map("f"), Viseme::FF);
        assert_eq!(mapper.map("v"), Viseme::FF);

        assert_eq!(mapper.map("t"), Viseme::DD);
        assert_eq!(mapper.map("d"), Viseme::DD);
        assert_eq!(mapper.map("n"), Viseme::DD);

        assert_eq!(mapper.map("k"), Viseme::GG);
        assert_eq!(mapper.map("g"), Viseme::GG);

        assert_eq!(mapper.map("i"), Viseme::EE);
        assert_eq!(mapper.map("a"), Viseme::AA);
        assert_eq!(mapper.map("u"), Viseme::OO);

        assert_eq!(mapper.map("aɪ"), Viseme::AY);
    }

    #[test]
    fn test_lip_sync_timeline() {
        let phonemes = vec![
            Phoneme { symbol: "h".to_string(), start_time: 0.0, end_time: 0.1, stress: 0 },
            Phoneme { symbol: "ɛ".to_string(), start_time: 0.1, end_time: 0.3, stress: 1 },
            Phoneme { symbol: "l".to_string(), start_time: 0.3, end_time: 0.4, stress: 0 },
            Phoneme { symbol: "oʊ".to_string(), start_time: 0.4, end_time: 0.6, stress: 0 },
        ];

        let timeline = LipSyncTimeline::from_phonemes(&phonemes, 60);
        assert_eq!(timeline.visemes.len(), 4);
        assert_eq!(timeline.total_duration, 0.6);

        // Check mouth shape at specific times
        let shape_at_0 = timeline.mouth_shape_at(0.0);
        assert_eq!(shape_at_0.openness, Viseme::AH.mouth_shape().openness); // H -> AH

        let shape_at_0_2 = timeline.mouth_shape_at(0.2);
        assert_eq!(shape_at_0_2.openness, Viseme::EH.mouth_shape().openness); // EH
    }

    #[test]
    fn test_coarticulation() {
        let mut visemes = vec![
            TimedViseme { viseme: Viseme::PP, start_time: 0.0, end_time: 0.1, mouth_shape: Viseme::PP.mouth_shape() },
            TimedViseme { viseme: Viseme::AA, start_time: 0.1, end_time: 0.3, mouth_shape: Viseme::AA.mouth_shape() },
            TimedViseme { viseme: Viseme::KK, start_time: 0.3, end_time: 0.5, mouth_shape: Viseme::KK.mouth_shape() },
        ];

        let model = CoarticulationModel::default();
        model.apply(&mut visemes);

        // Middle viseme should be influenced by neighbors
        let middle = &visemes[1];
        assert!(middle.mouth_shape.openness < Viseme::AA.mouth_shape().openness);
        assert!(middle.mouth_shape.openness > Viseme::KK.mouth_shape().openness);
    }

    #[test]
    fn test_lip_sync_processor() {
        let processor = LipSyncProcessor::new();
        let text = "hello world";
        let timeline = processor.process_text(text, 150.0);

        assert!(timeline.visemes.len() > 0);
        assert!(timeline.total_duration > 0.0);
    }

    #[test]
    fn test_viseme_blendshapes() {
        let mut bs = VisemeBlendshapes::new();
        bs.set(Viseme::AA, 1.0);
        bs.set(Viseme::OO, 0.5);

        assert_eq!(bs.get(Viseme::AA), 1.0);
        assert_eq!(bs.get(Viseme::OO), 0.5);
        assert_eq!(bs.get(Viseme::Sil), 0.0);

        let mut bs2 = VisemeBlendshapes::new();
        bs2.set(Viseme::AA, 0.0);
        bs2.set(Viseme::OO, 1.0);

        let lerped = bs.lerp(&bs2, 0.5);
        assert!((lerped.get(Viseme::AA) - 0.5).abs() < 0.01);
        assert!((lerped.get(Viseme::OO) - 0.75).abs() < 0.01);
    }

    #[test]
    fn test_mouth_shape_lerp() {
        let a = Viseme::PP.mouth_shape(); // closed
        let b = Viseme::AA.mouth_shape(); // wide open

        let mid = lerp_mouth_shape(&a, &b, 0.5);
        assert!(mid.openness > a.openness && mid.openness < b.openness);
        assert!(mid.width > a.width && mid.width < b.width);
    }

    #[test]
    fn test_arpabet_mapping() {
        let mapper = PhonemeToVisemeMapper::default();

        assert_eq!(mapper.map("IY"), Viseme::EE);
        assert_eq!(mapper.map("IH"), Viseme::EH);
        assert_eq!(mapper.map("EY"), Viseme::AY);
        assert_eq!(mapper.map("AE"), Viseme::AA);
        assert_eq!(mapper.map("AA"), Viseme::AA);
        assert_eq!(mapper.map("AO"), Viseme::OH);
        assert_eq!(mapper.map("OW"), Viseme::OH);
        assert_eq!(mapper.map("UW"), Viseme::OO);
        assert_eq!(mapper.map("ER"), Viseme::ER);

        assert_eq!(mapper.map("P"), Viseme::PP);
        assert_eq!(mapper.map("B"), Viseme::PP);
        assert_eq!(mapper.map("T"), Viseme::DD);
        assert_eq!(mapper.map("K"), Viseme::GG);
        assert_eq!(mapper.map("SH"), Viseme::KK);
        assert_eq!(mapper.map("CH"), Viseme::KK);
    }
}