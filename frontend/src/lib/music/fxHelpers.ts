import type { MidiNote } from '@/types/project';

export interface TrackFxPatch {
  volume?: number;
  pan?: number;
  low_db?: number;
  mid_db?: number;
  high_db?: number;
  reverb_send?: number;
  delay_send?: number;
  comp_threshold_db?: number;
  comp_ratio?: number;
  stereo_width?: number;
  sidechain_duck?: number;
  saturation?: number;
}

export interface MasterFxPatch {
  auto_mix_enabled?: boolean;
  limiter_ceiling_db?: number;
  target_lufs?: number;
  master_comp_amount?: number;
  master_stereo_width?: number;
  master_warmth?: number;
}

export type MidiDeltaOp = 'upsert' | 'delete' | 'replace';

export interface MidiDeltaPayload {
  op?: MidiDeltaOp;
  action?: MidiDeltaOp;
  notes?: readonly Partial<MidiNote>[];
  note?: Partial<MidiNote>;
}

type NumericBoundsEntry<K extends string> = readonly [key: K, min: number, max: number, fallback: number];

const TRACK_FX_BOUNDS: readonly NumericBoundsEntry<keyof TrackFxPatch>[] = [
  ['volume', 0.0, 1.2, 0.9],
  ['pan', -1.0, 1.0, 0.0],
  ['low_db', -12.0, 12.0, 0.0],
  ['mid_db', -12.0, 12.0, 0.0],
  ['high_db', -12.0, 12.0, 0.0],
  ['reverb_send', 0.0, 1.0, 0.0],
  ['delay_send', 0.0, 1.0, 0.0],
  ['comp_threshold_db', -60.0, 0.0, -18.0],
  ['comp_ratio', 1.0, 20.0, 1.0],
  ['stereo_width', 0.0, 2.0, 1.0],
  ['sidechain_duck', 0.0, 1.0, 0.0],
  ['saturation', 0.0, 1.0, 0.0],
];

const MASTER_FX_BOUNDS: readonly NumericBoundsEntry<Exclude<keyof MasterFxPatch, 'auto_mix_enabled'>>[] = [
  ['limiter_ceiling_db', -24.0, -1.0, -1.0],
  ['target_lufs', -30.0, -5.0, -14.0],
  ['master_comp_amount', 0.0, 1.0, 0.0],
  ['master_stereo_width', 0.5, 2.0, 1.0],
  ['master_warmth', 0.0, 1.0, 0.0],
];

const NOTE_BEAT_MATCH_EPS = 1e-3;

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, value));
}

function normalizeNumericFields<K extends string>(
  patch: Record<string, unknown> | null | undefined,
  bounds: readonly NumericBoundsEntry<K>[]
): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  if (!patch || typeof patch !== 'object') {
    return out;
  }
  for (const [key, min, max, fallback] of bounds) {
    if (patch[key] !== undefined) {
      out[key] = clampFinite(patch[key], min, max, fallback);
    }
  }
  return out;
}

/**
 * Clamp a partial Track FX patch to strict finite backend bounds.
 * Non-finite inputs (NaN, Infinity) fall back to safe defaults matching TrackState.java.
 */
export function normalizeTrackFxPatch(patch: Partial<TrackFxPatch> | null | undefined): TrackFxPatch {
  return normalizeNumericFields(patch as Record<string, unknown> | null | undefined, TRACK_FX_BOUNDS);
}

/**
 * Clamp a partial Master Bus FX patch to strict finite backend bounds.
 * Ensures limiter_ceiling_db <= -1.0 dBFS and master FX values match MasteringSettings.java.
 */
export function normalizeMasterFxPatch(patch: Partial<MasterFxPatch> | null | undefined): MasterFxPatch {
  if (!patch || typeof patch !== 'object') {
    return {};
  }
  const out: MasterFxPatch = normalizeNumericFields(
    patch as Record<string, unknown>,
    MASTER_FX_BOUNDS
  );
  if (typeof patch.auto_mix_enabled === 'boolean') {
    out.auto_mix_enabled = patch.auto_mix_enabled;
  }
  return out;
}

function normalizeMidiNote(raw: Partial<MidiNote> | null | undefined): MidiNote | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.pitch !== 'number' || !Number.isFinite(raw.pitch)) return null;
  if (typeof raw.start_beat !== 'number' || !Number.isFinite(raw.start_beat)) return null;
  if (typeof raw.duration !== 'number' || !Number.isFinite(raw.duration)) return null;

  const normalized: MidiNote = {
    pitch: Math.max(0, Math.min(127, Math.round(raw.pitch))),
    start_beat: Math.max(0, Number(raw.start_beat.toFixed(6))),
    duration: Math.max(0.01, Math.min(256, Number(raw.duration.toFixed(6)))),
    velocity: clampFinite(raw.velocity, 1, 127, 85),
  };
  normalized.velocity = Math.round(normalized.velocity);
  if (raw.confidence !== undefined) {
    normalized.confidence = clampFinite(raw.confidence, 0, 1, 1);
  }
  return normalized;
}

function extractDeltaNoteInputs(delta: MidiDeltaPayload): readonly Partial<MidiNote>[] {
  const list: Partial<MidiNote>[] = [];
  if (Array.isArray(delta.notes)) {
    list.push(...delta.notes);
  }
  if (delta.note) {
    list.push(delta.note);
  }
  return list;
}

function sameNoteSlot(a: Pick<MidiNote, 'pitch' | 'start_beat'>, b: { pitch: number; start_beat: number }): boolean {
  return a.pitch === b.pitch && Math.abs(a.start_beat - b.start_beat) <= NOTE_BEAT_MATCH_EPS;
}

function sortMidiNotes(notes: MidiNote[]): MidiNote[] {
  return notes.sort((a, b) => a.start_beat - b.start_beat || a.pitch - b.pitch);
}

/**
 * Purely merge a collaborative WebSocket midi_delta payload ('upsert' | 'delete' | 'replace')
 * into an existing MidiNote array, returning a new sorted array.
 */
export function mergeMidiDeltaNotes(
  existingNotes: readonly MidiNote[],
  delta: MidiDeltaPayload | null | undefined
): MidiNote[] {
  const base = Array.isArray(existingNotes) ? existingNotes.map((n) => ({ ...n })) : [];
  if (!delta || typeof delta !== 'object') {
    return sortMidiNotes(base);
  }

  const op = delta.op ?? delta.action;
  const rawInputs = extractDeltaNoteInputs(delta);

  if (op === 'replace') {
    const replaced: MidiNote[] = [];
    for (const raw of rawInputs) {
      const n = normalizeMidiNote(raw);
      if (n) replaced.push(n);
    }
    return sortMidiNotes(replaced);
  }

  if (op === 'upsert') {
    for (const raw of rawInputs) {
      const n = normalizeMidiNote(raw);
      if (!n) continue;
      const idx = base.findIndex((existing) => sameNoteSlot(existing, n));
      if (idx >= 0) {
        base[idx] = n;
      } else {
        base.push(n);
      }
    }
    return sortMidiNotes(base);
  }

  if (op === 'delete') {
    const targets: { pitch: number; start_beat: number }[] = [];
    for (const raw of rawInputs) {
      if (
        raw &&
        typeof raw.pitch === 'number' &&
        Number.isFinite(raw.pitch) &&
        typeof raw.start_beat === 'number' &&
        Number.isFinite(raw.start_beat)
      ) {
        targets.push({
          pitch: Math.max(0, Math.min(127, Math.round(raw.pitch))),
          start_beat: Math.max(0, raw.start_beat),
        });
      }
    }
    if (!targets.length) {
      return sortMidiNotes(base);
    }
    return sortMidiNotes(base.filter((existing) => !targets.some((t) => sameNoteSlot(existing, t))));
  }

  return sortMidiNotes(base);
}
