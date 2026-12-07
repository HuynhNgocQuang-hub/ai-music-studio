import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mergeMidiDeltaNotes,
  normalizeMasterFxPatch,
  normalizeTrackFxPatch,
} from '../src/lib/music/fxHelpers.ts';

test('Phase 11B normalizeTrackFxPatch enforces strict finite clamping matching backend bounds', () => {
  const valid = normalizeTrackFxPatch({
    volume: 1.05,
    pan: -0.5,
    low_db: 4.5,
    mid_db: -3.0,
    high_db: 6.0,
    reverb_send: 0.35,
    delay_send: 0.25,
    comp_threshold_db: -24,
    comp_ratio: 3.5,
    stereo_width: 1.4,
    sidechain_duck: 0.5,
    saturation: 0.4,
  });
  assert.deepEqual(valid, {
    volume: 1.05,
    pan: -0.5,
    low_db: 4.5,
    mid_db: -3.0,
    high_db: 6.0,
    reverb_send: 0.35,
    delay_send: 0.25,
    comp_threshold_db: -24,
    comp_ratio: 3.5,
    stereo_width: 1.4,
    sidechain_duck: 0.5,
    saturation: 0.4,
  });

  const clamped = normalizeTrackFxPatch({
    volume: 9.0,
    pan: -5.0,
    low_db: -40,
    high_db: 40,
    comp_threshold_db: 12,
    comp_ratio: 99,
    stereo_width: -1,
    sidechain_duck: 2.5,
    saturation: -0.5,
  });
  assert.deepEqual(clamped, {
    volume: 1.2,
    pan: -1.0,
    low_db: -12,
    high_db: 12,
    comp_threshold_db: 0,
    comp_ratio: 20,
    stereo_width: 0,
    sidechain_duck: 1,
    saturation: 0,
  });

  const nonFinite = normalizeTrackFxPatch({
    comp_threshold_db: Number.NaN,
    comp_ratio: Number.POSITIVE_INFINITY,
    stereo_width: Number.NEGATIVE_INFINITY,
    sidechain_duck: Number.NaN,
    saturation: Number.NaN,
  });
  assert.deepEqual(nonFinite, {
    comp_threshold_db: -18.0,
    comp_ratio: 1.0,
    stereo_width: 1.0,
    sidechain_duck: 0.0,
    saturation: 0.0,
  });
});

test('Phase 11B normalizeMasterFxPatch enforces limiter ceiling <= -1.0 and finite master FX bounds', () => {
  const valid = normalizeMasterFxPatch({
    auto_mix_enabled: false,
    limiter_ceiling_db: -1.5,
    target_lufs: -12.0,
    master_comp_amount: 0.4,
    master_stereo_width: 1.2,
    master_warmth: 0.35,
  });
  assert.deepEqual(valid, {
    auto_mix_enabled: false,
    limiter_ceiling_db: -1.5,
    target_lufs: -12.0,
    master_comp_amount: 0.4,
    master_stereo_width: 1.2,
    master_warmth: 0.35,
  });

  const clamped = normalizeMasterFxPatch({
    limiter_ceiling_db: 0.5,
    target_lufs: 0,
    master_comp_amount: 4.0,
    master_stereo_width: 0.1,
    master_warmth: -2.0,
  });
  assert.deepEqual(clamped, {
    limiter_ceiling_db: -1.0,
    target_lufs: -5.0,
    master_comp_amount: 1.0,
    master_stereo_width: 0.5,
    master_warmth: 0.0,
  });

  const nonFinite = normalizeMasterFxPatch({
    limiter_ceiling_db: Number.NaN,
    target_lufs: Number.NEGATIVE_INFINITY,
    master_comp_amount: Number.NaN,
    master_stereo_width: Number.POSITIVE_INFINITY,
    master_warmth: Number.NaN,
  });
  assert.deepEqual(nonFinite, {
    limiter_ceiling_db: -1.0,
    target_lufs: -14.0,
    master_comp_amount: 0.0,
    master_stereo_width: 1.0,
    master_warmth: 0.0,
  });
});

test('Phase 11C mergeMidiDeltaNotes handles upsert, delete, and replace immutably', () => {
  const initial = [
    { pitch: 60, start_beat: 0, duration: 1, velocity: 90 },
    { pitch: 64, start_beat: 1, duration: 1, velocity: 85 },
  ];

  // upsert: updates existing note (64 @ 1.0) and inserts new note (67 @ 0.5) in sorted order
  const afterUpsert = mergeMidiDeltaNotes(initial, {
    op: 'upsert',
    notes: [
      { pitch: 64, start_beat: 1.0002, duration: 2, velocity: 110 },
      { pitch: 67, start_beat: 0.5, duration: 0.5, velocity: 140 },
    ],
  });
  assert.equal(initial.length, 2);
  assert.equal(initial[1].velocity, 85);
  assert.deepEqual(afterUpsert, [
    { pitch: 60, start_beat: 0, duration: 1, velocity: 90 },
    { pitch: 67, start_beat: 0.5, duration: 0.5, velocity: 127 },
    { pitch: 64, start_beat: 1.0002, duration: 2, velocity: 110 },
  ]);

  // delete: removes matching (pitch, start_beat) while keeping others
  const afterDelete = mergeMidiDeltaNotes(afterUpsert, {
    op: 'delete',
    notes: [{ pitch: 67, start_beat: 0.5 }],
  });
  assert.deepEqual(afterDelete, [
    { pitch: 60, start_beat: 0, duration: 1, velocity: 90 },
    { pitch: 64, start_beat: 1.0002, duration: 2, velocity: 110 },
  ]);

  // replace: replaces entire track note list with normalized notes
  const afterReplace = mergeMidiDeltaNotes(afterDelete, {
    op: 'replace',
    notes: [
      { pitch: 72, start_beat: 2, duration: 0.5, velocity: 95 },
      { pitch: 48, start_beat: 0, duration: 4, velocity: 100 },
    ],
  });
  assert.deepEqual(afterReplace, [
    { pitch: 48, start_beat: 0, duration: 4, velocity: 100 },
    { pitch: 72, start_beat: 2, duration: 0.5, velocity: 95 },
  ]);
});
