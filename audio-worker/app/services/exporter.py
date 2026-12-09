"""Audio mastering limiter (<= -1.0 dBFS) and WAV/MP3/Stems/MIDI exporters."""

from __future__ import annotations

import io
import math
import os
import re
import shutil
import zipfile

import mido
import numpy as np
import soundfile as sf

from app.schemas import ProjectState

try:
    from pedalboard import Limiter, Pedalboard  # type: ignore
except ImportError:  # pragma: no cover
    Limiter = None  # type: ignore
    Pedalboard = None  # type: ignore

try:
    from pydub import AudioSegment  # type: ignore
except ImportError:  # pragma: no cover
    AudioSegment = None  # type: ignore

DEFAULT_CEILING_DB = float(os.getenv("MASTER_LIMITER_CEILING_DB", "-1.0"))
DEFAULT_TARGET_LUFS = float(os.getenv("TARGET_LUFS", "-14.0"))


def peak_dbfs(audio: np.ndarray) -> float:
    """Compute peak sample level in dBFS."""
    if audio.size == 0:
        return -120.0
    clean = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
    peak = float(np.max(np.abs(clean)))
    if not math.isfinite(peak) or peak <= 1e-12:
        return -120.0
    val = 20.0 * float(np.log10(peak))
    return val if math.isfinite(val) else -120.0


def compute_rms_envelope(
    signal: np.ndarray,
    sample_rate: int = 44100,
    window_ms: float = 20.0,
) -> np.ndarray:
    """Compute causal moving-average RMS envelope in pure vectorized NumPy."""
    arr = np.nan_to_num(np.asarray(signal, dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0)
    if arr.ndim == 0:
        arr = arr.reshape(1)
    elif arr.ndim == 2:
        arr = np.mean(arr, axis=1)
    elif arr.ndim > 2:
        arr = arr.reshape(-1)
    n = len(arr)
    if n == 0:
        return np.zeros(0, dtype=np.float32)
    safe_win_ms = float(window_ms) if math.isfinite(window_ms) and window_ms > 0.0 else 20.0
    safe_sr = max(1, int(sample_rate)) if math.isfinite(sample_rate) and sample_rate > 0 else 44100
    win = max(1, min(n, int(round((safe_win_ms / 1000.0) * safe_sr))))
    sq = np.square(arr)
    if win <= 1:
        return np.sqrt(sq).astype(np.float32)
    csum = np.empty(n + 1, dtype=np.float64)
    csum[0] = 0.0
    np.cumsum(sq, out=csum[1:])
    starts = np.maximum(0, np.arange(n) - win + 1)
    ends = np.arange(1, n + 1)
    counts = (ends - starts).astype(np.float64)
    rms = np.sqrt(np.maximum(0.0, (csum[ends] - csum[starts]) / counts))
    return np.nan_to_num(rms, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)


def apply_stereo_width(stereo: np.ndarray, width: float = 1.0) -> np.ndarray:
    """Adjust M/S stereo width on an (N, 2) array (0=mono, 1=unchanged, 2=wide)."""
    safe_width = float(width) if math.isfinite(width) else 1.0
    w = float(np.clip(safe_width, 0.0, 2.0))
    clean = np.nan_to_num(np.asarray(stereo, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0)
    if clean.size == 0 or clean.ndim != 2 or clean.shape[1] < 2 or abs(w - 1.0) < 0.01:
        return clean.astype(np.float32, copy=False)
    mid = 0.5 * (clean[:, 0] + clean[:, 1])
    side = 0.5 * (clean[:, 0] - clean[:, 1]) * w
    out = clean.astype(np.float32, copy=True)
    out[:, 0] = mid + side
    out[:, 1] = mid - side
    return np.nan_to_num(out, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)


def apply_soft_saturation(
    audio: np.ndarray,
    amount: float,
    max_drive: float = 3.5,
    max_wet: float = 0.65,
) -> np.ndarray:
    """Apply soft tanh harmonic saturation blended with dry signal."""
    clean = np.nan_to_num(np.asarray(audio, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0)
    safe_amount = float(amount) if math.isfinite(amount) else 0.0
    amt = float(np.clip(safe_amount, 0.0, 1.0))
    if amt <= 0.01 or clean.size == 0:
        return clean.astype(np.float32, copy=False)
    safe_drive = float(max_drive) if math.isfinite(max_drive) and max_drive >= 0.0 else 3.5
    safe_wet = float(np.clip(float(max_wet) if math.isfinite(max_wet) else 0.65, 0.0, 1.0))
    drive = 1.0 + amt * safe_drive
    norm = max(float(np.tanh(drive)), 1e-6)
    sat = np.tanh(clean * drive) / norm
    wet = safe_wet * amt
    out = (1.0 - wet) * clean + wet * sat
    return np.nan_to_num(out, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)


def compute_compressor_gain(
    mono_ref: np.ndarray,
    sample_rate: int,
    threshold_db: float,
    ratio: float,
    window_ms: float = 15.0,
) -> np.ndarray:
    """Compute vectorized feedforward RMS compressor linear gain array (<= 1.0)."""
    safe_thresh = float(threshold_db) if math.isfinite(threshold_db) else -18.0
    safe_ratio = max(1.0, min(100.0, float(ratio) if math.isfinite(ratio) else 1.0))
    env = compute_rms_envelope(mono_ref, sample_rate=sample_rate, window_ms=window_ms)
    if env.size == 0:
        return env
    env_db = 20.0 * np.log10(np.maximum(env, 1e-7))
    over_db = np.maximum(0.0, env_db - safe_thresh)
    gr_db = over_db * (1.0 - 1.0 / safe_ratio)
    gain = np.power(10.0, -gr_db / 20.0)
    return np.nan_to_num(gain, nan=1.0, posinf=1.0, neginf=1.0).astype(np.float32)


def apply_master_bus_fx(
    audio: np.ndarray,
    sample_rate: int = 44100,
    comp_amount: float = 0.0,
    stereo_width: float = 1.0,
    warmth: float = 0.0,
) -> np.ndarray:
    """Apply Master Bus warmth, stereo width, and glue compression before limiting."""
    if audio.size == 0:
        return np.zeros(audio.shape, dtype=np.float32)

    x = np.nan_to_num(np.asarray(audio, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32, copy=True)
    if x.ndim not in (1, 2):
        return x

    comp = float(np.clip(float(comp_amount) if math.isfinite(comp_amount) else 0.0, 0.0, 1.0))
    width = float(np.clip(float(stereo_width) if math.isfinite(stereo_width) else 1.0, 0.0, 2.0))
    warm = float(np.clip(float(warmth) if math.isfinite(warmth) else 0.0, 0.0, 1.0))
    if comp <= 0.01 and abs(width - 1.0) < 0.01 and warm <= 0.01:
        return x

    if warm > 0.01:
        x = apply_soft_saturation(x, warm, max_drive=2.5, max_wet=0.55)

    if x.ndim == 2 and x.shape[1] >= 2 and abs(width - 1.0) >= 0.01:
        x = apply_stereo_width(x, width)

    if comp > 0.01:
        mono_ref = x if x.ndim == 1 else np.mean(x[:, :2], axis=1)
        gain = compute_compressor_gain(
            mono_ref,
            sample_rate=sample_rate,
            threshold_db=-10.0 - comp * 8.0,
            ratio=1.0 + comp * 5.0,
            window_ms=30.0,
        )
        x = x * gain if x.ndim == 1 else x * gain[:, None]

    return np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)


def apply_master_limiter(
    audio: np.ndarray,
    sample_rate: int = 44100,
    ceiling_db: float = DEFAULT_CEILING_DB,
    target_lufs: float = DEFAULT_TARGET_LUFS,
) -> np.ndarray:
    """Apply gentle loudness leveling and strict Master Limiter (<= -1.0 dBFS)."""
    if audio.size == 0:
        return np.zeros(audio.shape, dtype=np.float32)

    raw_ceil = float(ceiling_db) if math.isfinite(ceiling_db) else DEFAULT_CEILING_DB
    safe_ceiling_db = max(-60.0, min(raw_ceil, -1.0))
    raw_lufs = float(target_lufs) if math.isfinite(target_lufs) else DEFAULT_TARGET_LUFS
    safe_target_lufs = float(np.clip(raw_lufs, -30.0, -5.0))
    ceiling_linear = float(10.0 ** (safe_ceiling_db / 20.0))

    x = np.nan_to_num(np.asarray(audio, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32, copy=True)

    rms = float(np.sqrt(np.mean(x**2)))
    if math.isfinite(rms) and rms > 1e-5:
        rms_db = 20.0 * float(np.log10(rms))
        desired_gain_db = float(np.clip(safe_target_lufs - rms_db, -12.0, 12.0))
        x = x * float(10.0 ** (desired_gain_db / 20.0))

    if Pedalboard is not None and Limiter is not None:
        try:
            board = Pedalboard([Limiter(threshold_db=safe_ceiling_db, release_ms=100.0)])
            if x.ndim == 1:
                x = board(x, sample_rate)
            else:
                x = board(x.T, sample_rate).T
        except Exception:
            pass

    x = np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0)
    peak = float(np.max(np.abs(x)))
    if peak > ceiling_linear:
        drive = x / ceiling_linear
        x = np.tanh(drive) * ceiling_linear

    hard_cap = ceiling_linear * 0.995
    x = np.clip(np.nan_to_num(x, nan=0.0, posinf=0.0, neginf=0.0), -hard_cap, hard_cap).astype(np.float32)
    return x


def export_wav(audio: np.ndarray, sample_rate: int = 44100) -> bytes:
    """Encode stereo or mono float32 audio into 16-bit PCM WAV bytes."""
    buf = io.BytesIO()
    clean = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
    sf.write(buf, np.clip(clean, -1.0, 1.0), sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


def export_mp3(
    audio: np.ndarray,
    sample_rate: int = 44100,
    bitrate: str = "320k",
    metadata: dict[str, str] | None = None,
) -> bytes:
    """Encode float32 audio into MP3 bytes using pydub + ffmpeg (192k or 320k) with optional ID3 tags."""
    if AudioSegment is None or shutil.which("ffmpeg") is None:
        raise RuntimeError("MP3 export requires pydub and ffmpeg to be installed.")
    norm_bitrate = "192k" if str(bitrate).strip().startswith("192") else "320k"
    clean = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
    wav_bytes = export_wav(clean, sample_rate=sample_rate)
    try:
        seg = AudioSegment.from_file(io.BytesIO(wav_bytes), format="wav")
        if sample_rate > 48000:
            seg = seg.set_frame_rate(48000)
        out = io.BytesIO()
        tags = {k: str(v).strip() for k, v in (metadata or {}).items() if v and str(v).strip()}
        if tags:
            seg.export(out, format="mp3", bitrate=norm_bitrate, tags=tags)
        else:
            seg.export(out, format="mp3", bitrate=norm_bitrate)
        return out.getvalue()
    except Exception as exc:
        raise RuntimeError(f"MP3 encoding failed: {exc}") from exc


def export_flac(
    audio: np.ndarray,
    sample_rate: int = 44100,
    metadata: dict[str, str] | None = None,
) -> bytes:
    """Encode float32 audio into lossless 16-bit FLAC bytes (with optional Vorbis/ID3 tags via ffmpeg)."""
    clean = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0)
    clipped = np.clip(clean, -1.0, 1.0)
    tags = {k: str(v).strip() for k, v in (metadata or {}).items() if v and str(v).strip()}
    if tags and AudioSegment is not None and shutil.which("ffmpeg") is not None:
        try:
            wav_bytes = export_wav(clipped, sample_rate=sample_rate)
            seg = AudioSegment.from_file(io.BytesIO(wav_bytes), format="wav")
            out = io.BytesIO()
            seg.export(out, format="flac", tags=tags)
            val = out.getvalue()
            if len(val) > 0:
                return val
        except Exception:
            pass
    buf = io.BytesIO()
    sf.write(buf, clipped, sample_rate, format="FLAC", subtype="PCM_16")
    return buf.getvalue()


def export_stems_zip(stems: dict[str, np.ndarray], sample_rate: int = 44100) -> bytes:
    """Bundle equal-length track WAV stems into an in-memory ZIP archive."""
    if not stems:
        raise ValueError("No stems available for export.")
    lengths = {arr.shape[0] for arr in stems.values()}
    if len(lengths) > 1:
        raise ValueError("All exported stems must have identical sample lengths from t=0.")

    used_names: set[str] = set()
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, arr in stems.items():
            base = re.sub(r"[^A-Za-z0-9_-]", "_", str(name)).strip("_") or "track"
            candidate = base
            suffix = 2
            while candidate in used_names:
                candidate = f"{base}_{suffix}"
                suffix += 1
            used_names.add(candidate)
            zf.writestr(f"stems/{candidate}.wav", export_wav(arr, sample_rate=sample_rate))
    return buf.getvalue()


def _format_mido_key(key: str, scale: str) -> str:
    valid_major = {"C", "G", "D", "A", "E", "B", "F#", "C#", "F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb"}
    valid_minor = {"Am", "Em", "Bm", "F#m", "C#m", "G#m", "D#m", "A#m", "Dm", "Gm", "Cm", "Fm", "Bbm", "Ebm", "Abm"}
    sharp_to_flat_major = {
        "C#": "Db",
        "D#": "Eb",
        "E#": "F",
        "F#": "Gb",
        "G#": "Ab",
        "A#": "Bb",
        "B#": "C",
        "Fb": "E",
    }
    enharmonic_minor_roots = {
        "Db": "C#",
        "Gb": "F#",
        "Cb": "B",
        "E#": "F",
        "B#": "C",
        "Fb": "E",
    }

    raw = (key or "C").strip()
    if not raw:
        raw = "C"
    k = raw[0].upper() + (raw[1:] if len(raw) > 1 else "")
    is_minor = "minor" in (scale or "").lower()
    if is_minor and len(k) > 1 and k.endswith("m"):
        k = k[:-1]

    if is_minor:
        minor_root = enharmonic_minor_roots.get(k, k)
        cand = f"{minor_root}m"
        return cand if cand in valid_minor else "Am"

    mapped = sharp_to_flat_major.get(k, k)
    return mapped if mapped in valid_major else "C"


def export_midi(project: ProjectState) -> bytes:
    """Export multi-track Type 1 MIDI with Tempo, Time Signature, and Key Signature Meta Events."""
    mid = mido.MidiFile(ticks_per_beat=480)
    bpm = max(20.0, min(300.0, float(project.analysis.bpm or 120.0)))

    num, den = 4, 4
    try:
        parts = project.analysis.time_signature.split("/")
        num, den = max(1, min(255, int(parts[0]))), int(parts[1])
        if den not in (1, 2, 4, 8, 16, 32):
            den = 4
    except Exception:
        num, den = 4, 4

    beat_scale = 4.0 / den
    tempo_us = max(1, int(round(mido.bpm2tempo(bpm) * (den / 4.0))))

    meta_track = mido.MidiTrack()
    meta_track.append(mido.MetaMessage("track_name", name="Tempo & Meta", time=0))
    meta_track.append(mido.MetaMessage("set_tempo", tempo=tempo_us, time=0))
    meta_track.append(mido.MetaMessage("time_signature", numerator=num, denominator=den, time=0))
    meta_track.append(
        mido.MetaMessage(
            "key_signature",
            key=_format_mido_key(project.analysis.detected_key, project.analysis.detected_scale),
            time=0,
        )
    )
    meta_track.append(mido.MetaMessage("end_of_track", time=0))
    mid.tracks.append(meta_track)

    channel_map = {"drums": 9, "bass": 1, "harmony": 2, "lead": 3}
    used_channels: set[int] = set()
    for tname, trk in project.tracks.items():
        norm_name = tname.strip().lower()
        if norm_name in channel_map and (trk.type == "midi" or norm_name == "vocal"):
            used_channels.add(channel_map[norm_name])
    fallback_pool = [0, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 1]

    from app.services.renderer import INSTRUMENT_PROGRAMS

    for track_name, track in project.tracks.items():
        norm_name = track_name.strip().lower()
        if track.type != "midi" and norm_name != "vocal":
            continue
        notes = track.notes if track.type == "midi" else project.analysis.raw_melody_midi
        if not notes:
            continue

        if norm_name in channel_map:
            ch = channel_map[norm_name]
        else:
            ch = next((c for c in fallback_pool if c not in used_channels), 0)
            used_channels.add(ch)

        events: list[tuple[int, int, mido.Message]] = []
        for n in notes:
            start_tick = max(0, int(round(n.start_beat * mid.ticks_per_beat * beat_scale)))
            dur_tick = max(1, int(round(n.duration * mid.ticks_per_beat * beat_scale)))
            vel = int(np.clip(n.velocity, 1, 127))
            pitch = int(np.clip(n.pitch, 0, 127))
            events.append((start_tick, 1, mido.Message("note_on", channel=ch, note=pitch, velocity=vel, time=0)))
            events.append((start_tick + dur_tick, 0, mido.Message("note_off", channel=ch, note=pitch, velocity=0, time=0)))

        events.sort(key=lambda item: (item[0], item[1]))
        midi_track = mido.MidiTrack()
        midi_track.append(mido.MetaMessage("track_name", name=track_name, time=0))
        inst_key = (track.instrument or "").strip().lower()
        if ch == 9:
            if inst_key in INSTRUMENT_PROGRAMS:
                program = int(INSTRUMENT_PROGRAMS[inst_key])
                midi_track.append(mido.Message("program_change", channel=9, program=program, time=0))
        else:
            program = int(INSTRUMENT_PROGRAMS.get(inst_key, 0))
            midi_track.append(mido.Message("program_change", channel=ch, program=program, time=0))
        prev_tick = 0
        for abs_tick, _, msg in events:
            delta = max(0, abs_tick - prev_tick)
            midi_track.append(msg.copy(time=delta))
            prev_tick = abs_tick
        midi_track.append(mido.MetaMessage("end_of_track", time=0))
        mid.tracks.append(midi_track)

    buf = io.BytesIO()
    mid.save(file=buf)
    return buf.getvalue()
