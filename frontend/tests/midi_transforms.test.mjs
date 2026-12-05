import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDrumTurnaroundFills,
  generateArpeggioFromChords,
  humanizeMidiNotes,
  revoiceChordNotes,
} from '../src/lib/music/midiTransforms.ts';

test('Phase 11A humanizeMidiNotes applies deterministic swing and velocity range', () => {
  const src = [
    { pitch: 60, start_beat: 0, duration: 0.5, velocity: 90 },
    { pitch: 64, start_beat: 0.5, duration: 0.5, velocity: 90 },
  ];
  const out = humanizeMidiNotes(src, { swingPct: 35, timingJitterBeats: 0.01, velocityJitter: 6, seed: 42 });
  assert.equal(out.length, 2);
  assert.ok(out[1].start_beat > 0.52);
  assert.ok(out[0].velocity >= 84 && out[0].velocity <= 96);
});

test('Phase 11A revoiceChordNotes drop2 drops second-highest note an octave', () => {
  const chord = [
    { pitch: 60, start_beat: 0, duration: 2, velocity: 80 },
    { pitch: 64, start_beat: 0, duration: 2, velocity: 80 },
    { pitch: 67, start_beat: 0, duration: 2, velocity: 80 },
    { pitch: 71, start_beat: 0, duration: 2, velocity: 80 },
  ];
  const drop2 = revoiceChordNotes(chord, 'drop2');
  assert.equal(drop2[0].pitch, 55);
});

test('Phase 11A generateArpeggioFromChords & applyDrumTurnaroundFills produce expected notes', () => {
  const arp = generateArpeggioFromChords([{ bar: 1, beat: 1, symbol: 'Am', duration_beats: 4 }], 2, 4, 'broken_chill', 0.5);
  assert.equal(arp.length, 16);
  const fills = applyDrumTurnaroundFills(
    [],
    [
      { name: 'Verse 1', start_bar: 1, bars: 4, energy: 0.6 },
      { name: 'Chorus', start_bar: 5, bars: 4, energy: 0.85 },
    ],
    4,
    'Pop'
  );
  assert.equal(fills.length, 3);
  assert.ok(fills.every((n) => n.start_beat >= 15 && n.start_beat < 16));
});
