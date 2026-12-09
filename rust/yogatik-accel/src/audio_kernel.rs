/// Result of fast acoustic VAD + prosody/emotion analysis.
#[derive(Debug, PartialEq)]
pub struct AudioAnalysis {
    pub rms: f64,
    pub zcr: f64,
    pub pitch_hz: f64,
    pub snr_db: f64,
    pub speech_active: bool,
    pub emotion: &'static str,
    pub confidence: f64,
}

/// Analyze raw f32 PCM samples (normalized -1.0..1.0) in microseconds.
pub fn analyze_audio(samples: &[f32], sample_rate: u32) -> AudioAnalysis {
    if samples.is_empty() || sample_rate == 0 {
        return AudioAnalysis {
            rms: 0.0,
            zcr: 0.0,
            pitch_hz: 0.0,
            snr_db: 0.0,
            speech_active: false,
            emotion: "calm",
            confidence: 0.0,
        };
    }

    // Use f64 intermediates to match JavaScript Number arithmetic in the
    // renderer's equivalent function, while keeping the incoming PCM f32.
    let n = samples.len() as f64;
    let mut sum_sq = 0.0f64;
    let mut crossings = 0usize;
    let mut prev = samples[0];

    for &s in samples {
        let sample = s as f64;
        sum_sq += sample * sample;
        if (s >= 0.0 && prev < 0.0) || (s < 0.0 && prev >= 0.0) {
            crossings += 1;
        }
        prev = s;
    }

    let rms = (sum_sq / n).sqrt();
    let zcr = crossings as f64 / n;
    let speech_active = rms > 0.015 && zcr < 0.45;

    // Fast normalized autocorrelation pitch (F0) over 80Hz..400Hz
    let mut pitch_hz = 0.0f64;
    if speech_active && samples.len() > 256 {
        let min_lag = (sample_rate / 400).max(2) as usize;
        let max_lag = (sample_rate / 80).min((samples.len() / 2) as u32) as usize;
        let win = samples.len().min(1024);
        let mut best_corr = 0.0f64;
        let mut best_lag = 0usize;
        let mut passed_peak = false;

        for lag in min_lag..=max_lag {
            let limit = win.saturating_sub(lag);
            if limit < 32 {
                break;
            }
            let mut num = 0.0f64;
            let mut den_a = 0.0f64;
            let mut den_b = 0.0f64;
            for i in 0..limit {
                let a = samples[i] as f64;
                let b = samples[i + lag] as f64;
                num += a * b;
                den_a += a * a;
                den_b += b * b;
            }
            let denom = (den_a * den_b).sqrt();
            if denom > 1e-6 {
                let corr = num / denom;
                if corr > best_corr {
                    best_corr = corr;
                    best_lag = lag;
                    passed_peak = false;
                } else if best_corr > 0.85 && corr < best_corr - 0.02 {
                    passed_peak = true;
                }
                if passed_peak {
                    break;
                }
            }
        }
        if best_corr > 0.45 && best_lag > 0 {
            pitch_hz = sample_rate as f64 / best_lag as f64;
        }
    }

    let (emotion, confidence) = if !speech_active {
        ("calm", 0.5)
    } else if rms > 0.14 && pitch_hz > 210.0 {
        ("excited", 0.78)
    } else if rms > 0.12 && zcr > 0.16 {
        ("urgent", 0.74)
    } else if pitch_hz > 185.0 {
        ("curious", 0.68)
    } else if rms < 0.045 && pitch_hz > 0.0 && pitch_hz < 135.0 {
        ("calm", 0.72)
    } else {
        ("neutral", 0.65)
    };

    let snr_db = if rms > 1e-6 {
        (20.0 * (rms / 0.008f64).log10()).clamp(0.0, 60.0)
    } else {
        0.0
    };

    AudioAnalysis {
        rms,
        zcr,
        pitch_hz,
        snr_db,
        speech_active,
        emotion,
        confidence,
    }
}
