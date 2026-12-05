import json
import sys

import librosa
import numpy as np


def main():
    filename = sys.argv[1]
    # Bound work for long recordings while preserving the original sample rate.
    audio, sample_rate = librosa.load(filename, sr=None, mono=True, duration=180)
    if audio.size == 0:
        raise ValueError("The audio file is empty or could not be decoded.")

    tempo, beat_frames = librosa.beat.beat_track(y=audio, sr=sample_rate, units="frames")
    beat_times = librosa.frames_to_time(beat_frames, sr=sample_rate)
    onset_times = librosa.onset.onset_detect(y=audio, sr=sample_rate, units="time")
    rms = librosa.feature.rms(y=audio)[0]
    centroid = librosa.feature.spectral_centroid(y=audio, sr=sample_rate)[0]
    chroma = librosa.feature.chroma_stft(y=audio, sr=sample_rate)
    tempo_value = float(np.asarray(tempo).reshape(-1)[0])

    print(json.dumps({
        "duration_seconds": round(float(audio.size / sample_rate), 3),
        "sample_rate": int(sample_rate),
        "bpm": round(tempo_value, 2),
        "beat_times_seconds": [round(float(value), 3) for value in beat_times[:2000]],
        "onset_times_seconds": [round(float(value), 3) for value in onset_times[:4000]],
        "rms_mean": round(float(np.mean(rms)), 5),
        "rms_peaks_seconds": [round(float(value), 3) for value in librosa.frames_to_time(librosa.util.peak_pick(rms, pre_max=3, post_max=3, pre_avg=3, post_avg=3, delta=0.03, wait=8), sr=sample_rate)[:2000]],
        "spectral_centroid_mean_hz": round(float(np.mean(centroid)), 2),
        "dominant_chroma": int(np.argmax(np.mean(chroma, axis=1))),
        "analyzed_limit_seconds": 180,
    }))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
