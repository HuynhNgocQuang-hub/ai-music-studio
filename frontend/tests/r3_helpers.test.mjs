import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateReleaseDurationSec, getBeatsPerBar } from '../src/lib/music/releaseMetadata.ts';
import { isTrivialUntitledDraft, selectLatestRestorableDraft } from '../src/lib/storage/draftHelpers.ts';
import { buildAutoClonedProject, isForeignReadOnlyProject } from '../src/lib/music/projectOwnership.ts';

function makeMinimalState(overrides = {}) {
  return {
    project_id: 'proj_1',
    title: 'Untitled Session',
    version: 1,
    source: 'draft',
    config: {
      title: 'Untitled Session',
      melody_mode: 'preserve',
      output_mode: 'accompaniment',
      motif_position: 'chorus',
      genre: 'Pop',
      mood: 'Uplifting',
      user_prompt: '',
    },
    audio_assets: {
      raw_input_ref: null,
      dry_denoised_ref: null,
      tuned_vocal_ref: null,
    },
    analysis: {
      bpm: 120,
      time_signature: '4/4',
      detected_key: 'C',
      detected_scale: 'major',
      raw_melody_midi: [],
    },
    autotune_settings: {
      enabled: false,
      preset: 'off',
      key: 'C',
      scale: 'major',
      retune_speed_ms: 50,
      humanize: 0.6,
      mix_percent: 100,
      auto_follow_project_key: true,
    },
    song_structure: {
      total_bars: 8,
      sections: [],
      chords: [],
    },
    lyrics: { language: 'vi', lines: [] },
    tracks: {
      vocal: { type: 'audio', locked: false, mute: false, solo: false, volume: 0.9, pan: 0, clips: [] },
      drums: { type: 'midi', locked: false, notes: [] },
      bass: { type: 'midi', locked: false, notes: [] },
      harmony: { type: 'midi', locked: false, notes: [] },
      lead: { type: 'midi', locked: false, notes: [] },
    },
    mastering: { auto_mix_enabled: true, limiter_ceiling_db: -1, target_lufs: -14 },
    qa_status: { approved: false, iterations: 0, fallback_used: false, feedback: '' },
    ...overrides,
  };
}

test('R3.3 getBeatsPerBar & estimateReleaseDurationSec handle metadata accurately', () => {
  assert.equal(getBeatsPerBar('4/4'), 4);
  assert.equal(getBeatsPerBar('3/4'), 3);
  assert.equal(getBeatsPerBar('6/8'), 6);
  assert.equal(getBeatsPerBar(undefined), 4);

  assert.equal(estimateReleaseDurationSec({ duration_sec: 42.5, bpm: 120, total_bars: 8 }), 42.5);
  assert.equal(estimateReleaseDurationSec({ bpm: 120, total_bars: 16, time_signature: '4/4' }), 32);
  assert.equal(estimateReleaseDurationSec({ bpm: 90, total_bars: 12, time_signature: '3/4' }), 24);
  assert.equal(estimateReleaseDurationSec({ bpm: 120, total_bars: 8, time_signature: '6/8' }), 24);
  assert.equal(estimateReleaseDurationSec({ bpm: 0, total_bars: 8 }), 0);
  assert.equal(estimateReleaseDurationSec({ bpm: 120, total_bars: 0 }), 0);
});

test('R3.1 isTrivialUntitledDraft detects empty untitled stubs including vocal/texture clips', () => {
  const emptyUntitled = { state: makeMinimalState() };
  assert.equal(isTrivialUntitledDraft(emptyUntitled), true);

  const withVocalClip = {
    state: makeMinimalState({
      tracks: {
        ...makeMinimalState().tracks,
        vocal: {
          type: 'audio',
          locked: false,
          mute: false,
          solo: false,
          volume: 0.9,
          pan: 0,
          clips: [{ id: 'c1', source: 'mem://v.wav', start_bar: 1, trim_start_sec: 0, fade_in_ms: 10 }],
        },
      },
    }),
  };
  assert.equal(isTrivialUntitledDraft(withVocalClip), false);

  const withTextureClip = {
    state: makeMinimalState({
      tracks: {
        ...makeMinimalState().tracks,
        texture: {
          type: 'audio',
          locked: false,
          mute: false,
          solo: false,
          volume: 0.8,
          pan: 0,
          clips: [{ id: 't1', source: 'mem://t.wav', start_bar: 1, trim_start_sec: 0, fade_in_ms: 10 }],
        },
      },
    }),
  };
  assert.equal(isTrivialUntitledDraft(withTextureClip), false);
});

test('R3.1 selectLatestRestorableDraft ignores older dirty drafts when latest meaningful draft is saved', () => {
  const cleanLatest = {
    project_id: 'proj_new',
    dirty: false,
    updated_at: '2026-11-29T10:05:00Z',
    size_bytes: 100,
    state: makeMinimalState({ project_id: 'proj_new', title: 'My Saved Beat' }),
  };
  const olderDirty = {
    project_id: 'proj_old',
    dirty: true,
    updated_at: '2026-11-29T09:00:00Z',
    size_bytes: 100,
    state: makeMinimalState({ project_id: 'proj_old', title: 'Old Abandoned Draft' }),
  };
  const trivialNewest = {
    project_id: 'proj_stub',
    dirty: true,
    updated_at: '2026-11-29T10:10:00Z',
    size_bytes: 50,
    state: makeMinimalState({ project_id: 'proj_stub', title: 'Untitled Session' }),
  };

  // Trivial newest stub is skipped; cleanLatest is newest meaningful & clean -> null
  assert.equal(selectLatestRestorableDraft([trivialNewest, cleanLatest, olderDirty]), null);

  // If latest meaningful draft IS dirty, it should be returned
  const dirtyLatest = { ...cleanLatest, dirty: true };
  assert.equal(selectLatestRestorableDraft([dirtyLatest, olderDirty])?.project_id, 'proj_new');
});

test('R3.4 isForeignReadOnlyProject & buildAutoClonedProject enforce ownership & map remixed_from', () => {
  const aliceProject = makeMinimalState({
    project_id: 'proj_alice',
    title: 'Midnight Pop',
    owner_id: 'u_alice123',
    visibility: 'public',
    share_slug: 'midnight-pop',
    published_at: '2026-11-29T01:00:00Z',
  });

  assert.equal(isForeignReadOnlyProject(aliceProject, 'u_bob456', null), true);
  assert.equal(isForeignReadOnlyProject(aliceProject, 'guest', null), true);
  assert.equal(isForeignReadOnlyProject(aliceProject, 'u_alice123', null), false);
  assert.equal(isForeignReadOnlyProject(aliceProject, 'u_bob456', 'ROOM42'), false);
  assert.equal(isForeignReadOnlyProject({ owner_id: 'guest' }, 'u_bob456', null), false);

  const cloned = buildAutoClonedProject(aliceProject, 'u_bob456');
  assert.ok(cloned.project_id.startsWith('remix_'));
  assert.notEqual(cloned.project_id, 'proj_alice');
  assert.equal(cloned.owner_id, 'u_bob456');
  assert.equal(cloned.visibility, 'private');
  assert.equal(cloned.share_slug, null);
  assert.equal(cloned.published_at, null);
  assert.equal(cloned.version, 1);
  assert.equal(cloned.title, 'Midnight Pop (Remix)');
  assert.deepEqual(cloned.remixed_from, {
    project_id: 'proj_alice',
    share_slug: 'midnight-pop',
    title: 'Midnight Pop',
    owner_id: 'u_alice123',
  });
});
