import type { ChordEvent, MidiNote, SongSection } from '@/types/project';

export type ChordVoicingStyle = 'drop2' | 'open' | 'octave_up' | 'octave_down';
export type ArpPattern = 'up' | 'down' | 'up_down' | 'broken_chill';

const NOTE_NAME_TO_PC: Record<string, number> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'E#': 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
};

function parseChordPcs(symbol: string): number[] {
  const m = symbol.trim().match(/^([A-G][#b]?)(maj7|m7|min|dim|sus2|sus4|m|7)?/i);
  if (!m) return [0, 4, 7];
  const rootName = m[1][0].toUpperCase() + (m[1].slice(1) || '');
  const root = NOTE_NAME_TO_PC[rootName] ?? 0;
  const q = (m[2] || '').toLowerCase();
  const intervals =
    q === 'm' || q === 'min'
      ? [0, 3, 7]
      : q === 'm7'
      ? [0, 3, 7, 10]
      : q === 'maj7'
      ? [0, 4, 7, 11]
      : q === '7'
      ? [0, 4, 7, 10]
      : q === 'dim'
      ? [0, 3, 6]
      : q === 'sus2'
      ? [0, 2, 7]
      : q === 'sus4'
      ? [0, 5, 7]
      : [0, 4, 7];
  return intervals.map((i) => (root + i) % 12);
}

/** Deterministic PRNG (Mulberry32) so tests and previews are repeatable when seeded. */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function humanizeMidiNotes(
  notes: MidiNote[],
  options: { swingPct?: number; timingJitterBeats?: number; velocityJitter?: number; seed?: number } = {}
): MidiNote[] {
  if (!notes.length) return [];
  const swingPct = Math.max(0, Math.min(75, options.swingPct ?? 20));
  const timingJitter = Math.max(0, Math.min(0.08, options.timingJitterBeats ?? 0.015));
  const velJitter = Math.max(0, Math.min(28, Math.round(options.velocityJitter ?? 8)));
  const rand = createRng(options.seed ?? 1337);

  return notes
    .map((n) => {
      const frac = n.start_beat - Math.floor(n.start_beat);
      let swingOffset = 0;
      if (swingPct > 0 && Math.abs(frac - 0.5) < 0.14) {
        swingOffset = (swingPct / 100) * 0.16;
      } else if (swingPct > 0 && (Math.abs(frac - 0.25) < 0.07 || Math.abs(frac - 0.75) < 0.07)) {
        swingOffset = (swingPct / 100) * 0.08;
      }
      const micro = timingJitter > 0 ? (rand() * 2 - 1) * timingJitter : 0;
      const nextStart = Math.max(0, Number((n.start_beat + swingOffset + micro).toFixed(3)));
      const velDelta = velJitter > 0 ? Math.round((rand() * 2 - 1) * velJitter) : 0;
      const nextVel = Math.max(12, Math.min(127, n.velocity + velDelta));
      return { ...n, start_beat: nextStart, velocity: nextVel };
    })
    .sort((a, b) => a.start_beat - b.start_beat || a.pitch - b.pitch);
}

export function revoiceChordNotes(notes: MidiNote[], style: ChordVoicingStyle): MidiNote[] {
  if (!notes.length) return [];
  if (style === 'octave_up' || style === 'octave_down') {
    const shift = style === 'octave_up' ? 12 : -12;
    return notes.map((n) => ({ ...n, pitch: Math.max(24, Math.min(96, n.pitch + shift)) }));
  }

  const sorted = [...notes].map((n) => ({ ...n })).sort((a, b) => a.start_beat - b.start_beat || a.pitch - b.pitch);
  const clusters: MidiNote[][] = [];
  for (const n of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(n.start_beat - last[0].start_beat) <= 0.06) {
      last.push(n);
    } else {
      clusters.push([n]);
    }
  }

  const out: MidiNote[] = [];
  for (const cluster of clusters) {
    cluster.sort((a, b) => a.pitch - b.pitch);
    if (cluster.length >= 3) {
      if (style === 'open') {
        cluster[1].pitch = Math.min(96, cluster[1].pitch + 12);
      } else {
        const dropIdx = cluster.length - 2;
        cluster[dropIdx].pitch = Math.max(36, cluster[dropIdx].pitch - 12);
      }
    }
    out.push(...cluster);
  }
  return out.sort((a, b) => a.start_beat - b.start_beat || a.pitch - b.pitch);
}

export function generateArpeggioFromChords(
  chords: ChordEvent[],
  totalBars: number,
  beatsPerBar: number,
  pattern: ArpPattern = 'up_down',
  stepBeats = 0.5
): MidiNote[] {
  const bars = Math.max(1, totalBars);
  const bpb = Math.max(2, beatsPerBar);
  const step = Math.max(0.25, Math.min(1, stepBeats));
  const chordByBar = new Map<number, string>();
  for (const c of chords || []) {
    if (c?.symbol) chordByBar.set(c.bar, c.symbol);
  }

  const out: MidiNote[] = [];
  let lastSymbol = 'C';
  for (let bar = 1; bar <= bars; bar++) {
    const sym = chordByBar.get(bar) || lastSymbol;
    lastSymbol = sym;
    const pcs = parseChordPcs(sym);
    const pitches: number[] = [];
    for (let i = 0; i < pcs.length; i++) {
      let p = 60 + pcs[i];
      if (i > 0 && p <= pitches[i - 1]) p += 12;
      pitches.push(p);
    }
    pitches.push(Math.min(84, pitches[0] + 12));

    let seq = pitches;
    if (pattern === 'down') {
      seq = [...pitches].reverse();
    } else if (pattern === 'broken_chill' && pitches.length >= 4) {
      seq = [pitches[0], pitches[2], pitches[1], pitches[3]];
    } else if (pattern === 'up_down' && pitches.length >= 3) {
      seq = [...pitches, ...pitches.slice(1, -1).reverse()];
    }

    const stepsInBar = Math.max(1, Math.round(bpb / step));
    const barStart = (bar - 1) * bpb;
    for (let s = 0; s < stepsInBar; s++) {
      const pitch = seq[s % seq.length];
      let vel = s % 2 === 0 ? 78 : 64;
      if (pattern === 'broken_chill' && s === stepsInBar - 1) vel = 56;
      out.push({
        pitch,
        start_beat: Number((barStart + s * step).toFixed(3)),
        duration: Number(Math.max(0.2, step * 0.9).toFixed(3)),
        velocity: vel,
      });
    }
  }
  return out;
}

export function applyDrumTurnaroundFills(
  drumNotes: MidiNote[],
  sections: SongSection[],
  beatsPerBar: number,
  genre = 'Pop'
): MidiNote[] {
  const out = [...(drumNotes || [])];
  if (!sections?.length || sections.length < 2 || beatsPerBar < 3) return out;
  const g = genre.toLowerCase();
  const soft = g.includes('chill') || g.includes('ballad') || g.includes('lofi') || g.includes('lo-fi');

  for (let i = 0; i < sections.length - 1; i++) {
    const curr = sections[i];
    const next = sections[i + 1];
    if (!curr || !next || curr.bars < 2) continue;
    const currName = (curr.name || '').toLowerCase();
    const nextName = (next.name || '').toLowerCase();
    if (currName.includes('count-in') || nextName.includes('tail')) continue;

    const endBar = curr.start_bar + curr.bars - 1;
    const barStart = (endBar - 1) * beatsPerBar;
    const fillBeat = beatsPerBar === 6 ? 4.5 : beatsPerBar - 1;
    out.push({ pitch: 47, start_beat: barStart + fillBeat, duration: 0.25, velocity: soft ? 64 : 88 });
    out.push({ pitch: 45, start_beat: barStart + fillBeat + 0.5, duration: 0.25, velocity: soft ? 74 : 98 });
    if (beatsPerBar >= 4) {
      out.push({ pitch: 38, start_beat: barStart + fillBeat + 0.75, duration: 0.2, velocity: soft ? 82 : 108 });
    }
  }
  return out.sort((a, b) => a.start_beat - b.start_beat || a.pitch - b.pitch);
}
