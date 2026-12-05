"""Audio mastering limiter (<= -1.0 dBFS) and WAV/MP3/Stems/MIDI exporters."""

from __future__ import annotations

import io
import os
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
    peak = float(np.max(np.abs(audio)))
    if peak <= 1e-12:
        return -120.0
    return 20.0 * float(np.log10(peak))


def apply_master_limiter(
    audio: np.ndarray,
    sample_rate: int = 44100,
    ceiling_db: float = DEFAULT_CEILING_DB,
    target_lufs: float = DEFAULT_TARGET_LUFS,
) -> np.ndarray:
    """Apply gentle loudness leveling and strict Master Limiter (<= -1.0 dBFS)."""
    if audio.size == 0:
        return audio.astype(np.float32)

    safe_ceiling_db = min(float(ceiling_db), -1.0)
    ceiling_linear = float(10.0 ** (safe_ceiling_db / 20.0))

    x = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32, copy=True)

    rms = float(np.sqrt(np.mean(x**2)))
    if rms > 1e-5:
        rms_db = 20.0 * float(np.log10(rms))
        desired_gain_db = float(np.clip(target_lufs - rms_db, -12.0, 12.0))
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

    peak = float(np.max(np.abs(x)))
    if peak > ceiling_linear:
        drive = x / ceiling_linear
        x = np.tanh(drive) * ceiling_linear

    hard_cap = ceiling_linear * 0.995
    x = np.clip(x, -hard_cap, hard_cap).astype(np.float32)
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

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, arr in stems.items():
            zf.writestr(f"stems/{name}.wav", export_wav(arr, sample_rate=sample_rate))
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
        num, den = max(1, int(parts[0])), int(parts[1])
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

    for track_name, track in project.tracks.items():
        if track.type != "midi" and track_name != "vocal":
            continue
        notes = track.notes if track.type == "midi" else project.analysis.raw_melody_midi
        if not notes:
            continue

        ch = channel_map.get(track_name, 0)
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
        if ch != 9:
            from app.services.renderer import INSTRUMENT_PROGRAMS
            inst_key = (track.instrument or "").strip().lower()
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
