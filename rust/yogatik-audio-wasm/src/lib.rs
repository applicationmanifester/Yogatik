#[path = "../../yogatik-accel/src/audio_kernel.rs"]
mod audio_kernel;

use core::slice;

const MAX_AUDIO_SAMPLES: usize = 8192;
static mut AUDIO_INPUT: [f32; MAX_AUDIO_SAMPLES] = [0.0; MAX_AUDIO_SAMPLES];
static mut AUDIO_OUTPUT: [f64; 6] = [0.0; 6];

/// Stable scratch buffers avoid allocating and freeing WASM memory per frame.
#[no_mangle]
pub extern "C" fn audio_input_ptr() -> *mut f32 {
    core::ptr::addr_of_mut!(AUDIO_INPUT).cast::<f32>()
}

#[no_mangle]
pub extern "C" fn audio_output_ptr() -> *mut f64 {
    core::ptr::addr_of_mut!(AUDIO_OUTPUT).cast::<f64>()
}

/// Analyze PCM samples written by the JS caller. The output is six f64 values:
/// RMS, zero-crossing rate, pitch Hz, speech-active flag, emotion enum, confidence.
/// Emotion enum: calm=0, neutral=1, excited=2, urgent=3, curious=4.
#[no_mangle]
pub unsafe extern "C" fn analyze_audio_wasm(
    len: usize,
    sample_rate: u32,
) {
    if len > MAX_AUDIO_SAMPLES {
        return;
    }

    let input_ptr = core::ptr::addr_of!(AUDIO_INPUT).cast::<f32>();
    let output_ptr = core::ptr::addr_of_mut!(AUDIO_OUTPUT).cast::<f64>();
    let samples = slice::from_raw_parts(input_ptr, len);
    let result = audio_kernel::analyze_audio(samples, sample_rate);
    let emotion = match result.emotion {
        "calm" => 0.0,
        "neutral" => 1.0,
        "excited" => 2.0,
        "urgent" => 3.0,
        "curious" => 4.0,
        _ => 1.0,
    };
    let output = slice::from_raw_parts_mut(output_ptr, 6);
    output.copy_from_slice(&[
        result.rms,
        result.zcr,
        result.pitch_hz,
        if result.speech_active { 1.0 } else { 0.0 },
        emotion,
        result.confidence,
    ]);
}
