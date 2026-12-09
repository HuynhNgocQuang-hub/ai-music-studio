"""Phase 11B FX Rack schema validation, master bus FX, and render ceiling tests."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest
from pydantic import ValidationError

WORKER_DIR = Path(__file__).resolve().parents[1]
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from app.schemas import AudioClip, AutotuneSettings, MasteringSettings, MidiNote, ProjectState, TrackState
from app.services.exporter import peak_dbfs
from app.services.renderer import apply_master_bus_fx, render_project_mix


def test_track_state_fx_bounds_reject_nan_and_out_of_range() -> None:
    """TrackState Phase 11B FX fields accept valid bounds and reject NaN/Inf/out-of-range."""
    valid = TrackState(
        type="midi",
        comp_threshold_db=-24.0,
        comp_ratio=3.5,
        stereo_width=1.4,
        sidechain_duck=0.5,
        saturation=0.4,
    )
    assert valid.comp_threshold_db == -24.0
    assert valid.comp_ratio == 3.5
    assert valid.stereo_width == 1.4
    assert valid.sidechain_duck == 0.5
    assert valid.saturation == 0.4

    invalid_cases = [
        {"comp_threshold_db": -65.0},
        {"comp_threshold_db": 1.0},
        {"comp_threshold_db": math.nan},
        {"comp_ratio": 0.5},
        {"comp_ratio": 25.0},
        {"comp_ratio": math.inf},
        {"stereo_width": -0.1},
        {"stereo_width": 2.5},
        {"stereo_width": math.nan},
        {"sidechain_duck": -0.1},
        {"sidechain_duck": 1.2},
        {"sidechain_duck": -math.inf},
        {"saturation": -0.05},
        {"saturation": 1.1},
        {"saturation": math.nan},
    ]
    for kwargs in invalid_cases:
        with pytest.raises(ValidationError):
            TrackState(type="midi", **kwargs)


def test_mastering_settings_fx_bounds_reject_nan_and_out_of_range() -> None:
    """MasteringSettings Phase 11B master bus FX fields enforce finite bounds."""
    valid = MasteringSettings(
        auto_mix_enabled=True,
        limiter_ceiling_db=-1.0,
        target_lufs=-14.0,
        master_comp_amount=0.4,
        master_stereo_width=1.2,
        master_warmth=0.35,
    )
    assert valid.master_comp_amount == 0.4
    assert valid.master_stereo_width == 1.2
    assert valid.master_warmth == 0.35

    invalid_cases = [
        {"master_comp_amount": -0.1},
        {"master_comp_amount": 1.2},
        {"master_comp_amount": math.nan},
        {"master_stereo_width": 0.3},
        {"master_stereo_width": 2.5},
        {"master_stereo_width": math.inf},
        {"master_warmth": -0.2},
        {"master_warmth": 1.5},
        {"master_warmth": math.nan},
        {"limiter_ceiling_db": math.nan},
        {"limiter_ceiling_db": -25.0},
    ]
    for kwargs in invalid_cases:
        with pytest.raises(ValidationError):
            MasteringSettings(**kwargs)


def test_schema_contract_parity_defaults_and_normalization() -> None:
    """AudioClip.id defaults to None, trim_end_sec >= 0, AutotuneSettings normalizes case, ceiling clamps <= -1."""
    clip = AudioClip(source="mem://raw/test.wav")
    assert clip.id is None
    with pytest.raises(ValidationError):
        AudioClip(source="mem://raw/test.wav", trim_end_sec=-0.1)

    at = AutotuneSettings(enabled=True, preset="BALANCED", scale="Pentatonic_Major")
    assert at.preset == "balanced"
    assert at.scale == "pentatonic_major"

    clamped_master = MasteringSettings(limiter_ceiling_db=0.0)
    assert clamped_master.limiter_ceiling_db == -1.0


def test_apply_master_bus_fx_processes_stereo_signal_finitely() -> None:
    """apply_master_bus_fx shapes stereo width, compression, and warmth without NaNs."""
    sr = 44100
    n = sr
    t = np.arange(n, dtype=np.float32) / sr
    left = (0.45 * np.sin(2.0 * np.pi * 220.0 * t) + 0.15 * np.sin(2.0 * np.pi * 660.0 * t)).astype(np.float32)
    right = (0.40 * np.sin(2.0 * np.pi * 220.0 * t + 0.35) + 0.12 * np.sin(2.0 * np.pi * 880.0 * t)).astype(np.float32)
    dry = np.stack([left, right], axis=1)

    bypassed = apply_master_bus_fx(
        dry.copy(),
        sample_rate=sr,
        comp_amount=0.0,
        stereo_width=1.0,
        warmth=0.0,
    )
    assert bypassed.shape == dry.shape
    assert np.isfinite(bypassed).all()
    assert np.allclose(bypassed, dry, atol=1e-4)

    processed = apply_master_bus_fx(
        dry.copy(),
        sample_rate=sr,
        comp_amount=0.4,
        stereo_width=1.2,
        warmth=0.35,
    )
    assert processed.shape == dry.shape
    assert np.isfinite(processed).all()
    assert not np.allclose(processed, dry, atol=1e-3)


def test_render_project_mix_with_fx_rack_maintains_ceiling() -> None:
    """render_project_mix applies Phase 11B Track FX & Master FX while maintaining peak <= -1.0 dBFS."""
    sr = 44100
    drum_notes = [
        MidiNote(pitch=36, start_beat=0.0, duration=0.5, velocity=118),
        MidiNote(pitch=36, start_beat=1.0, duration=0.5, velocity=118),
        MidiNote(pitch=38, start_beat=2.0, duration=0.5, velocity=110),
        MidiNote(pitch=36, start_beat=3.0, duration=0.5, velocity=118),
    ]
    bass_notes = [
        MidiNote(pitch=43, start_beat=0.0, duration=2.0, velocity=105),
        MidiNote(pitch=45, start_beat=2.0, duration=2.0, velocity=105),
    ]
    lead_notes = [
        MidiNote(pitch=67, start_beat=0.0, duration=1.5, velocity=100),
        MidiNote(pitch=72, start_beat=2.0, duration=1.5, velocity=100),
    ]

    dry_project = ProjectState(
        project_id="test_phase11b_dry",
        analysis={"bpm": 120.0, "time_signature": "4/4", "bars": 2},
        song_structure={"total_bars": 2},
        tracks={
            "drums": TrackState(type="midi", instrument="acoustic_kit", volume=0.9, notes=drum_notes),
            "bass": TrackState(type="midi", instrument="finger_bass", volume=0.9, notes=bass_notes),
            "lead": TrackState(type="midi", instrument="synth_lead", volume=0.9, notes=lead_notes),
        },
        mastering=MasteringSettings(auto_mix_enabled=True, limiter_ceiling_db=-1.0, target_lufs=-14.0),
    )

    fx_project = ProjectState(
        project_id="test_phase11b_fx",
        analysis={"bpm": 120.0, "time_signature": "4/4", "bars": 2},
        song_structure={"total_bars": 2},
        tracks={
            "drums": TrackState(type="midi", instrument="acoustic_kit", volume=0.9, notes=drum_notes),
            "bass": TrackState(
                type="midi",
                instrument="finger_bass",
                volume=0.9,
                comp_threshold_db=-22.0,
                comp_ratio=3.5,
                stereo_width=1.4,
                sidechain_duck=0.5,
                saturation=0.4,
                notes=bass_notes,
            ),
            "lead": TrackState(type="midi", instrument="synth_lead", volume=0.9, notes=lead_notes),
        },
        mastering=MasteringSettings(
            auto_mix_enabled=True,
            limiter_ceiling_db=-1.0,
            target_lufs=-14.0,
            master_comp_amount=0.4,
            master_stereo_width=1.2,
            master_warmth=0.35,
        ),
    )

    dry_mix, _, _ = render_project_mix(dry_project, mode="ai_mix", apply_mastering=True, sample_rate=sr)
    fx_mix, fx_stems, out_sr = render_project_mix(fx_project, mode="ai_mix", apply_mastering=True, sample_rate=sr)

    assert out_sr == sr
    assert fx_mix.ndim == 2 and fx_mix.shape[1] == 2
    assert fx_mix.shape == dry_mix.shape
    assert "bass" in fx_stems
    assert np.isfinite(fx_mix).all()
    assert float(np.sqrt(np.mean(fx_mix ** 2))) > 1e-4
    assert not np.allclose(fx_mix, dry_mix, atol=1e-4)
    assert peak_dbfs(fx_mix) <= -1.0 + 1e-4
