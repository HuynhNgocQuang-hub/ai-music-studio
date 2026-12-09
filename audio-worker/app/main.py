"""FastAPI entrypoint for AI Music Studio Audio DSP Worker (port 8001)."""

from __future__ import annotations

import base64
import importlib.util
import json
import math
import os
import re
import shutil
from typing import Any, Optional

import soundfile as sf

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile

from app.schemas import (
    AnalyzeWorkerResponse,
    AutotuneSettings,
    AutotuneWorkerResponse,
    DenoiseWorkerResponse,
    ExportRequest,
    OverdubFitCheckResponse,
    RenderRequest,
)
from app.services.analyzer import analyze_audio, inspect_overdub_fit
from app.services.autotune import apply_autotune, apply_preset
from app.services.denoise import (
    MAX_UPLOAD_MB,
    AudioValidationError,
    decode_wav_bytes,
    denoise_and_trim,
    validate_and_decode_audio,
)
from app.services.exporter import export_mp3, export_stems_zip, export_wav, peak_dbfs
from app.services.renderer import (
    get_effective_soundfont_path,
    has_custom_soundfont,
    render_project_mix,
    save_custom_soundfont,
)
from app.services.stems import separate_vocal_and_beat

app = FastAPI(
    title="AI Music Studio Audio Worker",
    version="1.0.0",
    description="Slim Python Audio DSP microservice (Denoise, Analyze, Auto-Tune, Render, Master Export, Overdub Fit Check).",
)


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


MAX_WORKER_UPLOAD_BYTES = (MAX_UPLOAD_MB + 2) * 1024 * 1024
MAX_B64_ASSET_COUNT = 64
MAX_TOTAL_DECODED_ASSETS_BYTES = 256 * 1024 * 1024


def _read_upload_bounded(upload: UploadFile, max_bytes: Optional[int] = None) -> bytes:
    """Read multipart upload incrementally and abort early before OOM if payload exceeds max_bytes."""
    limit = MAX_WORKER_UPLOAD_BYTES if max_bytes is None else max_bytes
    upload.file.seek(0)
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = upload.file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise HTTPException(
                status_code=413,
                detail=f"Uploaded file exceeds worker safety limit ({MAX_UPLOAD_MB} MB).",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _decode_assets_b64(assets_b64: dict[str, str]) -> dict[str, bytes]:
    if len(assets_b64) > MAX_B64_ASSET_COUNT:
        raise HTTPException(
            status_code=413,
            detail=f"Too many audio assets ({len(assets_b64)} > {MAX_B64_ASSET_COUNT}).",
        )
    max_b64_chars = (MAX_WORKER_UPLOAD_BYTES * 4) // 3 + 16
    decoded: dict[str, bytes] = {}
    total_bytes = 0
    for ref, b64 in assets_b64.items():
        if not b64:
            continue
        if len(b64) > max_b64_chars:
            raise HTTPException(
                status_code=413,
                detail=f"Audio asset '{ref}' exceeds maximum allowed size ({MAX_UPLOAD_MB} MB).",
            )
        try:
            raw = base64.b64decode(b64, validate=True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid base64 audio asset for '{ref}': {exc}") from exc
        if len(raw) > MAX_WORKER_UPLOAD_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"Audio asset '{ref}' exceeds maximum allowed size ({MAX_UPLOAD_MB} MB).",
            )
        total_bytes += len(raw)
        if total_bytes > MAX_TOTAL_DECODED_ASSETS_BYTES:
            raise HTTPException(
                status_code=413,
                detail="Total decoded audio assets exceed worker memory limit.",
            )
        decoded[ref] = raw
    return decoded


@app.get("/health")
def health() -> dict[str, Any]:
    """Return service health and available DSP engine capabilities."""
    return {
        "status": "ok",
        "service": "audio-worker",
        "engines": {
            "noisereduce": _has_module("noisereduce"),
            "librosa": _has_module("librosa"),
            "pedalboard": _has_module("pedalboard"),
            "pydub": _has_module("pydub"),
            "mido": _has_module("mido"),
            "scipy": _has_module("scipy"),
            "soundfile": _has_module("soundfile"),
            "ffmpeg": shutil.which("ffmpeg") is not None,
            "fluidsynth": shutil.which("fluidsynth") is not None and os.path.exists(get_effective_soundfont_path()),
            "custom_soundfont_active": has_custom_soundfont(),
        },
    }


@app.post("/internal/audio/denoise", response_model=DenoiseWorkerResponse)
def internal_denoise(
    file: UploadFile = File(...),
    enable_denoise: bool = Form(default=True),
    auto_trim: bool = Form(default=True),
    min_keep_sec: float = Form(default=1.0),
    validate_upload: bool = Form(default=False),
) -> DenoiseWorkerResponse:
    """Decode uploaded audio, optionally validate upload constraints, denoise, and auto-trim."""
    if not math.isfinite(min_keep_sec):
        raise HTTPException(status_code=400, detail="min_keep_sec must be a finite number.")
    raw_bytes = _read_upload_bounded(file)
    filename = file.filename or "audio.wav"
    warnings: list[str] = []

    try:
        if validate_upload:
            wav_bytes, val_meta = validate_and_decode_audio(raw_bytes, filename=filename)
            warnings.extend(val_meta.get("warnings") or [])
        else:
            wav_bytes, _ = validate_and_decode_audio(
                raw_bytes,
                filename=filename,
                min_duration_sec=0.05,
            )
    except AudioValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    dry_bytes, meta = denoise_and_trim(
        wav_bytes,
        enable_denoise=enable_denoise,
        auto_trim=auto_trim,
        min_keep_sec=max(0.1, min(60.0, float(min_keep_sec))),
    )
    warnings.extend(meta.get("warnings") or [])

    return DenoiseWorkerResponse(
        wav_base64=base64.b64encode(dry_bytes).decode("ascii"),
        trimmed_start_sec=meta["trimmed_start_sec"],
        trimmed_end_sec=meta["trimmed_end_sec"],
        duration_sec=meta["duration_sec"],
        snr_db_estimate=meta["snr_db_estimate"],
        sample_rate=meta["sample_rate"],
        channels=meta["channels"],
        warnings=warnings,
    )


@app.post("/internal/audio/analyze", response_model=AnalyzeWorkerResponse)
def internal_analyze(
    file: UploadFile = File(...),
    bpm_override: Optional[float] = Form(default=None),
    key_override: Optional[str] = Form(default=None),
    scale_override: Optional[str] = Form(default=None),
) -> AnalyzeWorkerResponse:
    """Extract BPM, key/scale, bars, duration, and symbolic raw_melody_midi."""
    raw_bytes = _read_upload_bounded(file)
    try:
        wav_bytes, _ = validate_and_decode_audio(
            raw_bytes,
            filename=file.filename or "audio.wav",
            min_duration_sec=0.05,
        )
    except AudioValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    result = analyze_audio(
        wav_bytes,
        bpm_override=bpm_override,
        key_override=key_override,
        scale_override=scale_override,
    )
    return AnalyzeWorkerResponse(**result)


@app.post("/internal/audio/autotune", response_model=AutotuneWorkerResponse)
def internal_autotune(
    file: UploadFile = File(...),
    settings_json: Optional[str] = Form(default=None),
    preset: Optional[str] = Form(default=None),
    enabled: Optional[bool] = Form(default=None),
    key: str = Form(default="C"),
    scale: str = Form(default="major"),
    retune_speed_ms: Optional[float] = Form(default=None),
    humanize: Optional[float] = Form(default=None),
    mix_percent: Optional[float] = Form(default=None),
    auto_follow_project_key: bool = Form(default=True),
) -> AutotuneWorkerResponse:
    """Apply scale-aware Auto-Tune DSP preserving duration and t=0 alignment."""
    raw_bytes = _read_upload_bounded(file)
    try:
        wav_bytes, _ = validate_and_decode_audio(
            raw_bytes,
            filename=file.filename or "audio.wav",
            min_duration_sec=0.05,
        )
    except AudioValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    if settings_json:
        try:
            at_settings = AutotuneSettings.model_validate(json.loads(settings_json))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid settings_json: {exc}") from exc
    elif preset is not None and retune_speed_ms is None and humanize is None and mix_percent is None and enabled is None:
        try:
            validated = AutotuneSettings.model_validate(
                {
                    "preset": preset,
                    "key": key,
                    "scale": scale,
                    "auto_follow_project_key": auto_follow_project_key,
                }
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid autotune settings: {exc}") from exc
        at_settings = apply_preset(validated.preset, key=validated.key, scale=validated.scale).model_copy(
            update={"auto_follow_project_key": auto_follow_project_key}
        )
    else:
        payload: dict[str, Any] = {
            "key": key,
            "scale": scale,
            "auto_follow_project_key": auto_follow_project_key,
        }
        if preset is not None:
            payload["preset"] = preset
        elif enabled is True:
            payload["preset"] = "natural"
        if enabled is not None:
            payload["enabled"] = enabled
        if retune_speed_ms is not None:
            payload["retune_speed_ms"] = retune_speed_ms
        if humanize is not None:
            payload["humanize"] = humanize
        if mix_percent is not None:
            payload["mix_percent"] = mix_percent
        try:
            at_settings = AutotuneSettings.model_validate(payload)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid autotune settings: {exc}") from exc

    tuned_bytes, effective, sr = apply_autotune(wav_bytes, at_settings)
    tuned_samples, _ = decode_wav_bytes(tuned_bytes)
    duration_sec = round(len(tuned_samples) / sr, 3)

    return AutotuneWorkerResponse(
        wav_base64=base64.b64encode(tuned_bytes).decode("ascii"),
        autotune_settings=effective,
        duration_sec=duration_sec,
        sample_rate=sr,
    )


@app.post("/internal/audio/render")
def internal_render(req: RenderRequest) -> Response:
    """Render full multi-track mix to WAV bytes with optional Master Limiter (<= -1.0 dBFS)."""
    assets = _decode_assets_b64(req.audio_assets_base64)
    try:
        mix, _, sr = render_project_mix(
            req.project,
            audio_assets=assets,
            mode=req.mode,
            apply_mastering=req.apply_mastering,
            sample_rate=req.sample_rate,
        )
    except AudioValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except (ValueError, sf.SoundFileError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    wav_bytes = export_wav(mix, sample_rate=sr)
    peak = round(peak_dbfs(mix), 2)
    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={
            "X-Peak-Dbfs": str(peak),
            "X-Sample-Rate": str(sr),
            "X-Render-Mode": req.mode,
        },
    )


@app.post("/internal/audio/export")
def internal_export(req: ExportRequest) -> Response:
    """Export project audio as WAV, MP3, or equal-length Stems ZIP with Master Limiter <= -1.0 dBFS."""
    assets = _decode_assets_b64(req.audio_assets_base64)
    try:
        mix, stems, sr = render_project_mix(
            req.project,
            audio_assets=assets,
            mode=req.mode,
            apply_mastering=req.apply_mastering,
            sample_rate=req.sample_rate,
        )
    except AudioValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except (ValueError, sf.SoundFileError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    raw_pid = req.project.project_id or "project"
    pid = re.sub(r"[^A-Za-z0-9._-]", "_", raw_pid).strip("_") or "project"
    peak = round(peak_dbfs(mix), 2)

    if req.format == "wav":
        data = export_wav(mix, sample_rate=sr)
        return Response(
            content=data,
            media_type="audio/wav",
            headers={
                "Content-Disposition": f'attachment; filename="{pid}.wav"',
                "X-Peak-Dbfs": str(peak),
            },
        )
    if req.format == "mp3":
        tags = {
            k: v
            for k, v in {
                "title": req.title or pid,
                "artist": req.artist or "AI Music Studio",
                "album": req.album or "AI Music Studio Session",
                "genre": req.genre or "Pop",
            }.items()
            if v
        }
        try:
            data = export_mp3(mix, sample_rate=sr, bitrate=req.bitrate, metadata=tags)
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        return Response(
            content=data,
            media_type="audio/mpeg",
            headers={
                "Content-Disposition": f'attachment; filename="{pid}.mp3"',
                "X-Peak-Dbfs": str(peak),
            },
        )
    if req.format == "flac":
        tags = {
            k: v
            for k, v in {
                "title": req.title or pid,
                "artist": req.artist or "AI Music Studio",
                "album": req.album or "AI Music Studio Session",
                "genre": req.genre or "Pop",
            }.items()
            if v
        }
        from app.services.exporter import export_flac

        try:
            data = export_flac(mix, sample_rate=sr, metadata=tags)
        except (RuntimeError, sf.SoundFileError, ValueError, OSError) as exc:
            raise HTTPException(status_code=503, detail=f"FLAC encoding failed: {exc}") from exc
        return Response(
            content=data,
            media_type="audio/flac",
            headers={
                "Content-Disposition": f'attachment; filename="{pid}.flac"',
                "X-Peak-Dbfs": str(peak),
            },
        )

    try:
        data = export_stems_zip(stems, sample_rate=sr)
    except (ValueError, sf.SoundFileError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=data,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{pid}_stems.zip"',
            "X-Peak-Dbfs": str(peak),
        },
    )


@app.post("/internal/audio/overdub-fit-check", response_model=OverdubFitCheckResponse)
def internal_overdub_fit_check(
    file: UploadFile = File(...),
    bpm: float = Form(default=100.0),
    key: str = Form(default="C"),
    scale: str = Form(default="major"),
) -> OverdubFitCheckResponse:
    """Inspect vocal overdub timing, scale pitch issues, gain levels, and one-click fixes."""
    if not math.isfinite(bpm):
        raise HTTPException(status_code=400, detail="bpm must be a finite number.")
    raw_bytes = _read_upload_bounded(file)
    safe_bpm = max(20.0, min(300.0, float(bpm)))
    try:
        wav_bytes, _ = validate_and_decode_audio(
            raw_bytes,
            filename=file.filename or "overdub.wav",
            min_duration_sec=0.05,
        )
        result = inspect_overdub_fit(
            wav_bytes,
            filename="overdub.wav",
            bpm=safe_bpm,
            key=key,
            scale=scale,
        )
    except AudioValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    return OverdubFitCheckResponse(**result)


@app.post("/internal/audio/separate-stems")
def internal_separate_stems(file: UploadFile = File(...)) -> dict[str, Any]:
    """Separate audio into synchronized vocal and instrumental/beat stems."""
    raw_bytes = _read_upload_bounded(file)
    try:
        wav_bytes, _ = validate_and_decode_audio(
            raw_bytes,
            filename=file.filename or "audio.wav",
            min_duration_sec=0.05,
            preserve_stereo=True,
        )
        vocal_wav, beat_wav, meta = separate_vocal_and_beat(wav_bytes)
    except AudioValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except (ValueError, sf.SoundFileError) as exc:
        raise HTTPException(status_code=400, detail=f"Stem separation failed: {exc}") from exc

    return {
        "vocal_wav_base64": base64.b64encode(vocal_wav).decode("ascii"),
        "instrumental_wav_base64": base64.b64encode(beat_wav).decode("ascii"),
        **meta,
    }


@app.post("/internal/audio/soundfont")
def internal_upload_soundfont(file: UploadFile = File(...)) -> dict[str, Any]:
    """Upload and activate a custom .sf2 SoundFont (<= 50 MB) for FluidSynth MIDI rendering."""
    raw_bytes = _read_upload_bounded(file, max_bytes=50 * 1024 * 1024)
    filename = (file.filename or "custom.sf2").strip()
    if not filename.lower().endswith(".sf2"):
        raise HTTPException(status_code=400, detail="Custom SoundFont must have .sf2 extension.")
    try:
        saved_path = save_custom_soundfont(raw_bytes)
    except (ValueError, sf.SoundFileError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "status": "ok",
        "filename": filename,
        "size_bytes": len(raw_bytes),
        "soundfont_active": True,
        "path": saved_path,
    }
