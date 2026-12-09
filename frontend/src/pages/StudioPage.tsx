import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Circle,
  Download,
  FileArchive,
  FolderTree,
  Grid3X3,
  History,
  Keyboard,
  LogIn,
  LogOut,
  Maximize2,
  Mic,
  Minimize2,
  Music,
  Pause,
  Play,
  Plus,
  Radio,
  Redo2,
  Repeat,
  Save,
  Scissors,
  Share2,
  SkipBack,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  UserCheck,
  Users,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  autoMixProject,
  autoTrimVocal,
  autotuneAudio,
  cancelJob,
  denoiseAudio,
  exportAimusic,
  exportAudio,
  exportMidi,
  getProject,
  overdubFitCheck,
  publishProject,
  rearrangeChordsJob,
  regenerateTrackJob,
  separateStems,
  startGenerateJob,
  subscribeJobEvents,
  suggestLyrics,
  syncProject,
  synthesizeStudioVocal,
  triggerBlobDownload,
  unpublishProject,
  uploadAudio,
  uploadTrackClip,
} from '@/lib/api/client';
import { useAuth } from '@/components/providers/AuthProvider';
import { useStudioCollab, type MidiDeltaOp } from '@/lib/collab/useStudioCollab';
import {
  encodeBlobToWav,
  getAudioEngine,
  type TransportSnapshot,
  type VocalABMode,
} from '@/lib/audio/player';
import {
  CHORD_PROGRESSIONS,
  DAW_TEMPLATES,
  GENRES,
  MOODS,
  buildProjectFromTemplate,
  generateBassFromChords,
  generateDrumPattern,
  generateHarmonyFromChords,
  getBeatsPerBar,
  type DrumGrooveStyle,
} from '@/lib/music/presets';
import {
  applyDrumTurnaroundFills,
  generateArpeggioFromChords,
  humanizeMidiNotes,
  revoiceChordNotes,
  type ArpPattern,
  type ChordVoicingStyle,
} from '@/lib/music/midiTransforms';
import { isForeignReadOnlyProject } from '@/lib/music/projectOwnership';
import { getAudioBlob, getDraft, markDraftSaved, saveAudioBlob } from '@/lib/storage/indexeddb';
import { useProjectSession } from '@/components/providers/ProjectProvider';
import StepSequencer from '@/components/studio/StepSequencer';
import TimelineEditor from '@/components/studio/TimelineEditor';
import type { OverdubAnchorMode } from '@/components/studio/VocalSongwritingPanel';

import type { ChannelFxPatch, MasterFxPatch } from '@/components/studio/ConsoleMixerPanel';

const ConsoleMixerPanel = lazy(() => import('@/components/studio/ConsoleMixerPanel'));
const StudioCollabPanel = lazy(() => import('@/components/studio/StudioCollabPanel'));
const StudioPublishModal = lazy(() => import('@/components/studio/StudioPublishModal'));
const StudioShortcutsModal = lazy(() => import('@/components/studio/StudioShortcutsModal'));
const PianoRollEditor = lazy(() => import('@/components/studio/PianoRollEditor'));
const PitchCurveEditor = lazy(() => import('@/components/studio/PitchCurveEditor'));
const QuickStudioView = lazy(() => import('@/components/studio/QuickStudioView'));
const VocalSongwritingPanel = lazy(() => import('@/components/studio/VocalSongwritingPanel'));
import type {
  AudioClip,
  AutoTunePreset,
  AutotuneSettings,
  AutomationPoint,
  ChordEvent,
  CoachSuggestedAction,
  LyricLine,
  MelodyMode,
  MidiNote,
  MotifPosition,
  OneClickFix,
  OutputMode,
  ProjectState,
  StructurePreset,
  TrackAutomationParam,
} from '@/types/project';

function midiNoteDeltaKey(note: MidiNote): string {
  return `${Math.round((Number(note.start_beat) || 0) * 1000)}:${Math.round(Number(note.pitch) || 0)}`;
}

function detectSingleTrackMidiDelta(
  prev: ProjectState,
  curr: ProjectState
): { trackId: string; op: MidiDeltaOp; notes: MidiNote[] } | null {
  if (prev.project_id !== curr.project_id) return null;
  if (
    prev.title !== curr.title ||
    prev.config !== curr.config ||
    prev.audio_assets !== curr.audio_assets ||
    prev.analysis !== curr.analysis ||
    prev.autotune_settings !== curr.autotune_settings ||
    prev.song_structure !== curr.song_structure ||
    prev.lyrics !== curr.lyrics ||
    prev.mastering !== curr.mastering ||
    prev.qa_status !== curr.qa_status
  ) {
    return null;
  }

  const prevKeys = Object.keys(prev.tracks);
  const currKeys = Object.keys(curr.tracks);
  if (prevKeys.length !== currKeys.length) return null;

  let changedTrackId: string | null = null;
  for (const key of currKeys) {
    if (!(key in prev.tracks)) return null;
    if (prev.tracks[key] !== curr.tracks[key]) {
      if (changedTrackId !== null) return null;
      changedTrackId = key;
    }
  }
  if (!changedTrackId) return null;

  const pt = prev.tracks[changedTrackId];
  const ct = curr.tracks[changedTrackId];
  if (!pt || !ct || pt.type !== 'midi' || ct.type !== 'midi') return null;
  if (
    pt.locked !== ct.locked ||
    pt.mute !== ct.mute ||
    pt.solo !== ct.solo ||
    pt.volume !== ct.volume ||
    pt.pan !== ct.pan ||
    pt.instrument !== ct.instrument ||
    pt.low_db !== ct.low_db ||
    pt.mid_db !== ct.mid_db ||
    pt.high_db !== ct.high_db ||
    pt.reverb_send !== ct.reverb_send ||
    pt.delay_send !== ct.delay_send ||
    pt.comp_threshold_db !== ct.comp_threshold_db ||
    pt.comp_ratio !== ct.comp_ratio ||
    pt.stereo_width !== ct.stereo_width ||
    pt.sidechain_duck !== ct.sidechain_duck ||
    pt.saturation !== ct.saturation ||
    pt.automation !== ct.automation ||
    pt.notes === ct.notes
  ) {
    return null;
  }

  const prevMap = new Map<string, MidiNote>();
  for (const n of pt.notes || []) prevMap.set(midiNoteDeltaKey(n), n);
  const currMap = new Map<string, MidiNote>();
  for (const n of ct.notes || []) currMap.set(midiNoteDeltaKey(n), n);

  const deleted: MidiNote[] = [];
  for (const [k, n] of prevMap.entries()) {
    if (!currMap.has(k)) deleted.push(n);
  }
  const upserted: MidiNote[] = [];
  for (const [k, n] of currMap.entries()) {
    const old = prevMap.get(k);
    if (
      !old ||
      old.duration !== n.duration ||
      old.velocity !== n.velocity ||
      old.confidence !== n.confidence
    ) {
      upserted.push(n);
    }
  }

  if (deleted.length === 0 && upserted.length > 0) {
    return { trackId: changedTrackId, op: 'upsert', notes: upserted };
  }
  if (upserted.length === 0 && deleted.length > 0) {
    return { trackId: changedTrackId, op: 'delete', notes: deleted };
  }
  if (deleted.length > 0 || upserted.length > 0) {
    return { trackId: changedTrackId, op: 'replace', notes: ct.notes || [] };
  }
  return null;
}

const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SCALES = ['major', 'minor', 'pentatonic_major', 'pentatonic_minor', 'chromatic'];
const INSTRUMENTS: Record<string, string[]> = {
  drums: [
    'acoustic_kit',
    'lofi_kit',
    'electronic_808',
    '808_kit',
    'rnb_kit',
    'electronic_kit',
    'brush_kit',
    'cajon_kit',
    'rock_kit',
  ],
  bass: [
    'finger_bass',
    'warm_sub_bass',
    'synth_bass',
    '808_bass',
    'upright_bass',
    'fretless_bass',
    'saw_bass',
    'pick_bass',
  ],
  harmony: [
    'grand_piano',
    'rhodes_ep',
    'electric_piano',
    'warm_pad',
    'dark_pad',
    'supersaw_pad',
    'acoustic_guitar',
    'overdrive_guitar',
  ],
  lead: [
    'electric_piano',
    'muted_guitar',
    'synth_lead',
    'pluck_synth',
    'bright_lead',
    'string_ensemble',
    'flute',
    'lead_guitar',
  ],
};

function formatTimeMMSS(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function dbToSegmentCount(db: number, total = 12): number {
  if (!Number.isFinite(db) || db <= -58) return 0;
  const clamped = Math.max(-54, Math.min(0, db));
  return Math.round(((clamped + 54) / 54) * total);
}

export default function StudioPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id: string }>();
  const routeId = params?.id ? decodeURIComponent(params.id) : '';
  const collabCodeFromUrl = new URLSearchParams(location.search).get('collab');
  const {
    project,
    setProject,
    updateProject,
    loadProjectIntoSession,
    saveNow,
    autoSaveStatus,
    copilotOpen,
    setCopilotOpen,
    setLatestFitCheck,
    studioUiMeta,
    setStudioUiMeta,
    registerCoachExecutor,
  } = useProjectSession();
  const engine = useMemo(() => getAudioEngine(), []);
  const latestProjectRef = useRef(project);
  latestProjectRef.current = project;
  const rehydratedProjectIdsRef = useRef<Set<string>>(new Set());

  const [transport, setTransport] = useState<TransportSnapshot>(() => engine.getSnapshot());
  const [tool, setTool] = useState<'select' | 'split'>('select');
  const [snapGrid, setSnapGrid] = useState<'1/4' | '1/8' | '1/16'>('1/8');
  const [browserOpen, setBrowserOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true
  );
  const [browserTab, setBrowserTab] = useState<'patterns' | 'inspector' | 'templates'>('patterns');
  const [inspectedTrackId, setInspectedTrackId] = useState<string>('drums');
  const [dockOpen, setDockOpen] = useState(true);
  const [dockMaximized, setDockMaximized] = useState(false);
  const [dockHeightPx, setDockHeightPx] = useState<number>(332);
  const [fxBusUi, setFxBusUi] = useState<{
    reverbReturn: number;
    delayReturn: number;
    bypassed: boolean;
  }>({ reverbReturn: 1.0, delayReturn: 1.0, bypassed: false });
  const [activeTab, setActiveTab] = useState<
    'sequencer' | 'piano_roll' | 'mixer' | 'autotune' | 'lyrics'
  >(() => {
    const t = studioUiMeta.activeTab;
    return t === 'piano_roll' || t === 'mixer' || t === 'autotune' || t === 'lyrics'
      ? t
      : 'sequencer';
  });
  const [selectedTrack, setSelectedTrack] = useState<'drums' | 'bass' | 'harmony' | 'lead'>('harmony');

  // Undo / Redo (up to 50 snapshots)
  const [undoStack, setUndoStack] = useState<ProjectState[]>([]);
  const [redoStack, setRedoStack] = useState<ProjectState[]>([]);
  const undoStackRef = useRef<ProjectState[]>(undoStack);
  const redoStackRef = useRef<ProjectState[]>(redoStack);
  undoStackRef.current = undoStack;
  redoStackRef.current = redoStack;

  // Chords sync dirty flag & Loop Region
  const [chordsDirty, setChordsDirty] = useState(false);
  const [loopStartBar, setLoopStartBar] = useState<number>(1);
  const [loopEndBar, setLoopEndBar] = useState<number>(() =>
    Math.max(2, (project.song_structure.total_bars || 8) + 1)
  );

  // Status / Job feedback
  const [studioMode, setStudioMode] = useState<'pro' | 'quick'>('pro');
  const [studioNotice, setStudioNotice] = useState<string | null>(null);
  const [busyJobTrack, setBusyJobTrack] = useState<string | null>(null);
  const [regenFullBusy, setRegenFullBusy] = useState(false);
  const [regenJobId, setRegenJobId] = useState<string | null>(null);
  const [regenProgress, setRegenProgress] = useState<number>(0);
  const [autoTrimBusy, setAutoTrimBusy] = useState(false);
  const [autoMixBusy, setAutoMixBusy] = useState(false);
  const { authenticated, user, refreshAuth, setAuthModalOpen, logout } = useAuth();
  const [stemsBusy, setStemsBusy] = useState(false);
  const [clipUploadBusy, setClipUploadBusy] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [collabOpen, setCollabOpen] = useState<boolean>(Boolean(collabCodeFromUrl));
  const [collabDrawerTab, setCollabDrawerTab] = useState<'collab' | 'chat_lock' | 'versions'>('collab');
  const [localCollabError, setLocalCollabError] = useState<string | null>(null);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [publishArtist, setPublishArtist] = useState('');
  const [publishFormat, setPublishFormat] = useState<'mp3' | 'flac' | 'wav'>('mp3');
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const autoFollowTimerRef = useRef<number | null>(null);
  const lastApiErrorRef = useRef<string | null>(null);

  const beatsPerBarNow = getBeatsPerBar(project.analysis.time_signature);
  const currentUserId = authenticated ? user.user_id : 'guest';
  const isForeignNonInvited = isForeignReadOnlyProject(project, currentUserId, collabCodeFromUrl);
  const isRoomOwner =
    !isForeignNonInvited &&
    (project.owner_id === 'guest' || !project.owner_id
      ? !collabCodeFromUrl
      : authenticated && project.owner_id === user.user_id);
  const currentBarNow = Math.max(
    1,
    Math.min(
      project.song_structure.total_bars || 4,
      Math.floor((transport.currentTimeSec * (project.analysis.bpm || 120)) / (60 * Math.max(1, beatsPerBarNow))) + 1
    )
  );

  const prevCollabProjectRef = useRef(project);
  const skipNextCollabBroadcastRef = useRef(false);
  const collab = useStudioCollab({
    project,
    displayName: authenticated ? user.display_name : 'Guest Studio',
    collabCodeFromUrl,
    disableCollabFetch: isForeignNonInvited,
    panelOpen: collabOpen,
    currentBar: currentBarNow,
    activeTab,
    activeTrack: inspectedTrackId || selectedTrack,
    onRemoteState: useCallback(
      (incoming: ProjectState) => {
        if (incoming !== latestProjectRef.current) {
          skipNextCollabBroadcastRef.current = true;
        }
        setProject(incoming);
        latestProjectRef.current = incoming;
        void engine.syncFromProject(incoming);
      },
      [engine, setProject]
    ),
  });

  const getTrackLockReason = useCallback(
    (trackId: string, stateOverride?: ProjectState): string | null => {
      const tid = trackId.toLowerCase();
      const st = stateOverride ?? latestProjectRef.current;
      const tr = st.tracks[tid];
      if (tr?.locked) {
        return `Track ${tid.toUpperCase()} đang bị khóa (Locked). Hãy mở khóa trước khi chỉnh sửa.`;
      }
      const collabLock = collab.trackLocks[tid];
      if (collabLock && collabLock.client_id !== collab.clientId) {
        return `Track ${tid.toUpperCase()} đang được ${collabLock.display_name || 'cộng tác viên'} khóa (Collab Lock).`;
      }
      return null;
    },
    [collab.clientId, collab.trackLocks]
  );

  const queueBroadcastState = collab.queueBroadcastState;
  const sendMidiDelta = collab.sendMidiDelta;
  const isApplyingRemoteRef = collab.isApplyingRemoteRef;
  useEffect(() => {
    const prev = prevCollabProjectRef.current;
    if (prev !== project) {
      prevCollabProjectRef.current = project;
      if (skipNextCollabBroadcastRef.current || isApplyingRemoteRef.current) {
        skipNextCollabBroadcastRef.current = false;
        return;
      }
      const delta = collab.wsConnected ? detectSingleTrackMidiDelta(prev, project) : null;
      if (delta) {
        sendMidiDelta(delta.trackId, delta.op, delta.notes);
        return;
      }
      queueBroadcastState(project);
    }
  }, [project, collab.wsConnected, isApplyingRemoteRef, queueBroadcastState, sendMidiDelta]);

  const handleSeekToBar = useCallback(
    (barNumber: number) => {
      const bpm = project.analysis.bpm || 120;
      const bpb = getBeatsPerBar(project.analysis.time_signature);
      const sec = ((Math.max(1, barNumber) - 1) * bpb * 60) / bpm;
      engine.seek(sec);
    },
    [engine, project.analysis.bpm, project.analysis.time_signature]
  );

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [exportMenuOpen]);

  // Overdub & Lyrics state (Global AI Copilot lives in ProjectProvider / AppShell)
  const [isOverdubbing, setIsOverdubbing] = useState(false);
  const [lastOverdubClipId, setLastOverdubClipId] = useState<string | null>(null);
  const overdubRecorderRef = useRef<MediaRecorder | null>(null);
  const overdubCancelledRef = useRef(false);
  const overdubStartingRef = useRef(false);
  const sseCleanupRef = useRef<(() => void) | null>(null);
  const fullRegenSseCleanupRef = useRef<(() => void) | null>(null);
  const trackJobPidRef = useRef<string | null>(null);
  const fullRegenJobPidRef = useRef<string | null>(null);
  const [overdubAnchorMode, setOverdubAnchorMode] = useState<OverdubAnchorMode>('playhead');
  const [countInBars, setCountInBars] = useState<0 | 1 | 2>(1);
  const [countInBeatLeft, setCountInBeatLeft] = useState<number | null>(null);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState('');
  const [overdubOffsetMs, setOverdubOffsetMs] = useState(0);
  const [aiSynthBusy, setAiSynthBusy] = useState(false);
  const [selectedAiVoice, setSelectedAiVoice] = useState<string>(
    () => project.config.vocal_voice || 'Aoede'
  );

  const [lyricTopic, setLyricTopic] = useState('Ký ức mùa hè');
  const [lyricLoading, setLyricLoading] = useState(false);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    let active = true;
    void navigator.mediaDevices
      .enumerateDevices()
      .then((devs) => {
        if (!active) return;
        const inputs = devs.filter((d) => d.kind === 'audioinput');
        setMicDevices(inputs);
        if (inputs.length > 0 && !selectedMicId) {
          setSelectedMicId(inputs[0].deviceId);
        }
      })
      .catch(() => { });
    return () => {
      active = false;
    };
  }, [selectedMicId]);

  useEffect(() => {
    setStudioUiMeta({ studioMode, activeTab });
  }, [studioMode, activeTab, setStudioUiMeta]);

  const cancelOverdubSession = useCallback(() => {
    overdubCancelledRef.current = true;
    overdubStartingRef.current = false;
    const rec = overdubRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // Ignore stop errors on cleanup
      }
    }
    overdubRecorderRef.current = null;
    setIsOverdubbing(false);
    setCountInBeatLeft(null);
  }, []);

  const cleanupProjectScopedAsync = useCallback(
    (nextPid?: string) => {
      cancelOverdubSession();
      if (autoFollowTimerRef.current) {
        clearTimeout(autoFollowTimerRef.current);
        autoFollowTimerRef.current = null;
      }
      if (!nextPid || trackJobPidRef.current !== nextPid) {
        sseCleanupRef.current?.();
        sseCleanupRef.current = null;
        trackJobPidRef.current = null;
        setBusyJobTrack(null);
      }
      if (!nextPid || fullRegenJobPidRef.current !== nextPid) {
        fullRegenSseCleanupRef.current?.();
        fullRegenSseCleanupRef.current = null;
        fullRegenJobPidRef.current = null;
        setRegenFullBusy(false);
        setRegenJobId(null);
      }
    },
    [cancelOverdubSession]
  );

  // Load project from IndexedDB or Backend only when routeId changes
  useEffect(() => {
    if (!routeId || (!collabCodeFromUrl && routeId === latestProjectRef.current.project_id)) {
      return;
    }
    cleanupProjectScopedAsync();
    undoStackRef.current = [];
    redoStackRef.current = [];
    setUndoStack([]);
    setRedoStack([]);
    setLocalCollabError(null);
    setLastOverdubClipId(null);
    setChordsDirty(false);
    let active = true;
    void (async () => {
      if (collabCodeFromUrl) {
        try {
          const remote = await getProject(routeId, collabCodeFromUrl);
          if (active) {
            skipNextCollabBroadcastRef.current = true;
            loadProjectIntoSession(remote, { dirty: false });
          }
          return;
        } catch {
          // Fall back to IndexedDB if remote invite fetch fails
        }
      }
      const local = await getDraft(routeId);
      if (local && active) {
        skipNextCollabBroadcastRef.current = true;
        loadProjectIntoSession(local.state, { dirty: local.dirty });
        return;
      }
      try {
        const remote = await getProject(routeId, collabCodeFromUrl);
        if (active) {
          skipNextCollabBroadcastRef.current = true;
          loadProjectIntoSession(remote, { dirty: false });
        }
      } catch {
        // Keep current project fallback if backend offline
      }
    })();
    return () => {
      active = false;
    };
  }, [routeId, collabCodeFromUrl, loadProjectIntoSession]);

  // Re-sync audio buffers & engine project snapshot whenever audio refs, clips, MIDI notes, or tempo/bars change
  const audioSignature = useMemo(() => {
    const assets = project.audio_assets;
    const trackSig = Object.entries(project.tracks)
      .filter(([, t]) => Boolean(t))
      .map(([k, t]) =>
        t!.type === 'audio'
          ? `${k}:a:${t!.clips
            .map(
              (c) =>
                `${c.id}:${c.source}:${c.start_bar}:${c.trim_start_sec}:${c.trim_end_sec ?? ''}:${c.fade_in_ms}:${c.fade_out_ms ?? 20}:${c.offset_ms ?? 0}`
            )
            .join(',')}`
          : `${k}:m:${t!.instrument || ''}:${t!.notes
            .map((n) => `${n.pitch}:${n.start_beat}:${n.duration}:${n.velocity}`)
            .join(';')}`
      )
      .join('|');
    return [
      project.project_id,
      assets.raw_input_ref ?? '',
      assets.dry_denoised_ref ?? '',
      assets.tuned_vocal_ref ?? '',
      assets.rendered_mix_ref ?? '',
      assets.accompaniment_ref ?? '',
      assets.preserve_mix_ref ?? '',
      assets.enhance_mix_ref ?? '',
      project.analysis.bpm,
      project.analysis.time_signature,
      project.song_structure.total_bars,
      trackSig,
    ].join('::');
  }, [
    project.project_id,
    project.audio_assets,
    project.tracks,
    project.analysis.bpm,
    project.analysis.time_signature,
    project.song_structure.total_bars,
  ]);

  useEffect(() => {
    let cancelled = false;
    const current = latestProjectRef.current;
    void (async () => {
      await engine.syncFromProject(current);
      if (cancelled) return;

      // Restore raw_input audio blob from IndexedDB & rehydrate Redis audio/DSP if expired after TTL
      const hadRawAssetRef = Boolean(current.audio_assets.raw_input_ref);
      const rawMissingOnServer = hadRawAssetRef && !engine.hasBuffer('raw');
      if (!engine.hasBuffer('raw')) {
        const rawBlob = await getAudioBlob(current.project_id, 'raw_input');
        if (rawBlob && !cancelled) {
          await engine.loadAudioFromBlob('raw', rawBlob);
          if (rawMissingOnServer && !rehydratedProjectIdsRef.current.has(current.project_id)) {
            rehydratedProjectIdsRef.current.add(current.project_id);
            try {
              const modeHint = (current.analysis.duration_sec ?? 0) > 58 ? 'vocal' : 'hum';
              const upRes = await uploadAudio(rawBlob, 'recovered_raw.wav', current.project_id, modeHint);
              let recoveredDryRef = current.audio_assets.dry_denoised_ref;
              let recoveredTunedRef = current.audio_assets.tuned_vocal_ref;

              if (current.audio_assets.dry_denoised_ref && !engine.hasBuffer('dry')) {
                const dryRes = await denoiseAudio({
                  project_id: current.project_id,
                  enable_denoise: true,
                  auto_trim: false,
                });
                recoveredDryRef = dryRes.dry_denoised_ref;
              }
              if (
                current.autotune_settings?.enabled !== false &&
                current.audio_assets.tuned_vocal_ref &&
                !engine.hasBuffer('autotune')
              ) {
                const tuneRes = await autotuneAudio({
                  project_id: current.project_id,
                  autotune_settings: current.autotune_settings,
                });
                recoveredTunedRef = tuneRes.tuned_vocal_ref;
              }
              if (!cancelled) {
                const recovered = updateProject((prev) => ({
                  ...prev,
                  audio_assets: {
                    ...prev.audio_assets,
                    raw_input_ref: upRes.raw_input_ref,
                    dry_denoised_ref: recoveredDryRef,
                    tuned_vocal_ref: recoveredTunedRef,
                  },
                }));
                await syncProject(recovered.project_id, recovered).catch(() => { });
                await engine.syncFromProject(recovered, { forceSlots: ['dry', 'autotune'] });
                setStudioNotice('Đã tự khôi phục vocal từ IndexedDB lên hệ thống sau khi hết cache Redis.');
              }
            } catch {
              // Keep offline IndexedDB buffer playback if backend is unavailable
            }
          }
        }
      }

      // Restore any custom/overdub clip blobs from IndexedDB if missing from engine
      for (const track of Object.values(current.tracks)) {
        if (!track || track.type !== 'audio') continue;
        for (const clip of track.clips || []) {
          const src = clip.source || '';
          const isCustomClip =
            src.startsWith('mem://clips/') ||
            src.startsWith('idb://') ||
            clip.id.startsWith('clip_overdub_') ||
            src === 'overdub';
          if (!isCustomClip) continue;
          const cacheKey = src || clip.id;
          if (!engine.hasBuffer(cacheKey)) {
            const clipBlob =
              (await getAudioBlob(current.project_id, cacheKey)) ||
              (clip.id !== cacheKey ? await getAudioBlob(current.project_id, clip.id) : null) ||
              (clip.id.startsWith('clip_overdub_') || src.includes('overdub')
                ? await getAudioBlob(current.project_id, 'overdub')
                : null);
            if (clipBlob && !cancelled) {
              await engine.loadAudioFromBlob(cacheKey, clipBlob);
            }
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [audioSignature, engine]);

  useEffect(() => {
    const pid = project.project_id;
    return () => {
      if (latestProjectRef.current.project_id !== pid) {
        cleanupProjectScopedAsync(latestProjectRef.current.project_id);
      }
    };
  }, [project.project_id, cleanupProjectScopedAsync]);

  useEffect(() => {
    engine.setPreferPreRenderedMix(false);
    const unsub = engine.subscribe(setTransport);
    const snap = engine.getSnapshot();
    if (snap.abMode === 'preserve' || snap.abMode === 'enhance') {
      engine.setABMode('ai_mix');
    }
    return () => {
      unsub();
      cleanupProjectScopedAsync();
    };
  }, [engine, cleanupProjectScopedAsync]);

  const scheduleAutoFollowRetune = useCallback(
    (nextState: ProjectState) => {
      if (autoFollowTimerRef.current) {
        clearTimeout(autoFollowTimerRef.current);
      }
      const at = nextState.autotune_settings;
      const hasVocalSrc = Boolean(
        nextState.audio_assets.dry_denoised_ref || nextState.audio_assets.raw_input_ref
      );
      if (!at.auto_follow_project_key || !at.enabled || !hasVocalSrc) {
        return;
      }
      autoFollowTimerRef.current = window.setTimeout(() => {
        autoFollowTimerRef.current = null;
        void (async () => {
          const latest = latestProjectRef.current;
          if (!latest.autotune_settings.auto_follow_project_key || !latest.autotune_settings.enabled) {
            return;
          }
          try {
            const saved = await saveNow(true, latest, collabCodeFromUrl);
            const targetPid = saved.project_id;
            if (latestProjectRef.current.project_id !== targetPid) {
              return;
            }
            const res = await autotuneAudio({
              project_id: targetPid,
              autotune_settings: saved.autotune_settings,
            });
            if (latestProjectRef.current.project_id !== targetPid) {
              return;
            }
            const updated = updateProject((prev) => ({
              ...prev,
              audio_assets: { ...prev.audio_assets, tuned_vocal_ref: res.tuned_vocal_ref },
            }));
            await engine.syncFromProject(updated, { forceSlots: ['autotune'] });
            if (latestProjectRef.current.project_id !== targetPid) {
              return;
            }
            setStudioNotice(
              `Auto-Follow đã đồng bộ Auto-Tune theo ${updated.analysis.detected_key} ${updated.analysis.detected_scale}.`
            );
          } catch {
            // Keep UI responsive silently when offline
          }
        })();
      }, 650);
    },
    [collabCodeFromUrl, engine, saveNow, updateProject]
  );

  const pushUndoSnapshot = useCallback((prev: ProjectState) => {
    const nextUndo = [...undoStackRef.current.slice(-49), prev];
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoStack(nextUndo);
    setRedoStack([]);
  }, []);

  const mutateWithUndo = useCallback(
    (updater: (prev: ProjectState) => ProjectState): ProjectState => {
      const prev = latestProjectRef.current;
      pushUndoSnapshot(prev);
      const next = updateProject(updater);
      latestProjectRef.current = next;
      return next;
    },
    [pushUndoSnapshot, updateProject]
  );

  const handleChannelEq = (
    trackId: string,
    patch: Partial<{ lowDb: number; midDb: number; highDb: number }>,
    withUndo = false
  ) => {
    const applyFn = withUndo ? mutateWithUndo : updateProject;
    applyFn((prev) => {
      const curr = prev.tracks[trackId];
      if (!curr) return prev;
      const nextLow = Math.max(-12, Math.min(12, patch.lowDb ?? curr.low_db ?? 0));
      const nextMid = Math.max(-12, Math.min(12, patch.midDb ?? curr.mid_db ?? 0));
      const nextHigh = Math.max(-12, Math.min(12, patch.highDb ?? curr.high_db ?? 0));
      engine.setChannelEq(trackId, { lowDb: nextLow, midDb: nextMid, highDb: nextHigh });
      return {
        ...prev,
        tracks: {
          ...prev.tracks,
          [trackId]: {
            ...curr,
            low_db: nextLow,
            mid_db: nextMid,
            high_db: nextHigh,
          },
        },
      };
    });
  };

  const handleChannelSend = (
    trackId: string,
    patch: Partial<{ reverbSend: number; delaySend: number }>,
    withUndo = false
  ) => {
    const applyFn = withUndo ? mutateWithUndo : updateProject;
    applyFn((prev) => {
      const curr = prev.tracks[trackId];
      if (!curr) return prev;
      const nextRev = Math.max(0, Math.min(1, patch.reverbSend ?? curr.reverb_send ?? 0));
      const nextDly = Math.max(0, Math.min(1, patch.delaySend ?? curr.delay_send ?? 0));
      engine.setChannelSends(trackId, { reverbSend: nextRev, delaySend: nextDly });
      return {
        ...prev,
        tracks: {
          ...prev.tracks,
          [trackId]: {
            ...curr,
            reverb_send: nextRev,
            delay_send: nextDly,
          },
        },
      };
    });
  };

  const handleFxBusChange = (
    patch: Partial<{ reverbReturn: number; delayReturn: number; bypassed: boolean }>
  ) => {
    setFxBusUi((prev) => {
      const next = { ...prev, ...patch };
      engine.setFxBusConfig(next);
      return next;
    });
  };

  const handleChannelFx = (
    trackId: string,
    patch: ChannelFxPatch,
    withUndo = false
  ) => {
    const applyFn = withUndo ? mutateWithUndo : updateProject;
    applyFn((prev) => {
      const curr = prev.tracks[trackId];
      if (!curr) return prev;
      const nextThresh = Math.max(
        -60,
        Math.min(0, patch.comp_threshold_db ?? curr.comp_threshold_db ?? -18)
      );
      const nextRatio = Math.max(1, Math.min(20, patch.comp_ratio ?? curr.comp_ratio ?? 1));
      const nextWidth = Math.max(0, Math.min(2, patch.stereo_width ?? curr.stereo_width ?? 1));
      const nextDuck = Math.max(0, Math.min(1, patch.sidechain_duck ?? curr.sidechain_duck ?? 0));
      const nextSat = Math.max(0, Math.min(1, patch.saturation ?? curr.saturation ?? 0));
      engine.setChannelFx(trackId, {
        compThresholdDb: nextThresh,
        compRatio: nextRatio,
        stereoWidth: nextWidth,
        sidechainDuck: nextDuck,
        saturation: nextSat,
      });
      return {
        ...prev,
        tracks: {
          ...prev.tracks,
          [trackId]: {
            ...curr,
            comp_threshold_db: nextThresh,
            comp_ratio: nextRatio,
            stereo_width: nextWidth,
            sidechain_duck: nextDuck,
            saturation: nextSat,
          },
        },
      };
    });
  };

  const handleMasterFx = (patch: MasterFxPatch, withUndo = false) => {
    const applyFn = withUndo ? mutateWithUndo : updateProject;
    applyFn((prev) => {
      const m = prev.mastering;
      const nextComp = Math.max(
        0,
        Math.min(1, patch.master_comp_amount ?? m.master_comp_amount ?? 0)
      );
      const nextWidth = Math.max(
        0.5,
        Math.min(2, patch.master_stereo_width ?? m.master_stereo_width ?? 1)
      );
      const nextWarmth = Math.max(0, Math.min(1, patch.master_warmth ?? m.master_warmth ?? 0));
      engine.setMasterFx({
        masterCompAmount: nextComp,
        masterStereoWidth: nextWidth,
        masterWarmth: nextWarmth,
      });
      return {
        ...prev,
        mastering: {
          ...m,
          master_comp_amount: nextComp,
          master_stereo_width: nextWidth,
          master_warmth: nextWarmth,
        },
      };
    });
  };

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const prev = stack[stack.length - 1];
    const nextUndo = stack.slice(0, -1);
    undoStackRef.current = nextUndo;
    const nextRedo = [...redoStackRef.current, latestProjectRef.current];
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
    loadProjectIntoSession(prev, { dirty: true });
    void engine.syncFromProject(prev);
  }, [engine, loadProjectIntoSession]);

  const handleRedo = useCallback(() => {
    const stack = redoStackRef.current;
    if (stack.length === 0) return;
    const next = stack[stack.length - 1];
    const nextRedo = stack.slice(0, -1);
    redoStackRef.current = nextRedo;
    const nextUndo = [...undoStackRef.current.slice(-49), latestProjectRef.current];
    undoStackRef.current = nextUndo;
    setRedoStack(nextRedo);
    setUndoStack(nextUndo);
    loadProjectIntoSession(next, { dirty: true });
    void engine.syncFromProject(next);
  }, [engine, loadProjectIntoSession]);

  const handleManualSave = useCallback(async () => {
    const beforeId = latestProjectRef.current.project_id;
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      if (saved.project_id !== beforeId) {
        setStudioNotice('Đã tự nhân bản sang bản sao của bạn và lưu thành công.');
      } else {
        setStudioNotice('Đã lưu session cục bộ & đồng bộ.');
      }
    } catch (err) {
      setStudioNotice(
        err instanceof ApiError
          ? `Đã lưu cục bộ (IndexedDB), lỗi đồng bộ: ${err.detail}`
          : 'Đã lưu cục bộ (IndexedDB), nhưng đồng bộ máy chủ thất bại.'
      );
    }
  }, [collabCodeFromUrl, saveNow]);

  // Keyboard shortcuts: Space (Play/Pause), V (Select), C (Split), M (Metronome), Ctrl+S (Save), Ctrl+Z/Y (Undo/Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        if (e.repeat || publishModalOpen || shortcutsOpen || isOverdubbing || countInBeatLeft !== null) {
          return;
        }
        e.preventDefault();
        if (engine.getSnapshot().isPlaying) {
          engine.pause();
        } else {
          engine.play();
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (key === 'v') {
          setTool('select');
          return;
        }
        if (key === 'c') {
          setTool('split');
          return;
        }
        if (key === 'm') {
          const next = !engine.getSnapshot().metronomeEnabled;
          engine.setMetronomeEnabled(next);
          setStudioNotice(next ? 'Đã bật Metronome CLICK.' : 'Đã tắt Metronome CLICK.');
          return;
        }
        if (e.key === '?') {
          e.preventDefault();
          setShortcutsOpen((o) => !o);
          return;
        }
        if (e.key === 'Escape' && shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      if (key === 's') {
        e.preventDefault();
        void handleManualSave();
      } else if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    engine,
    handleManualSave,
    shortcutsOpen,
    publishModalOpen,
    isOverdubbing,
    countInBeatLeft,
  ]);

  // Keep loop start/end bars clamped to project total_bars and sync to audio engine
  const prevMaxEndRef = useRef(Math.max(2, (project.song_structure.total_bars || 8) + 1));
  useEffect(() => {
    const totalBars = Math.max(1, project.song_structure.total_bars || 8);
    const maxEnd = Math.max(2, totalBars + 1);
    const prevMaxEnd = prevMaxEndRef.current;
    prevMaxEndRef.current = maxEnd;
    const nextStart = Math.max(1, Math.min(loopStartBar, totalBars));
    if (nextStart !== loopStartBar) {
      setLoopStartBar(nextStart);
    }
    const nextEnd =
      loopEndBar > maxEnd || loopEndBar <= nextStart || loopEndBar === prevMaxEnd
        ? maxEnd
        : loopEndBar;
    if (nextEnd !== loopEndBar) {
      setLoopEndBar(nextEnd);
    }
    engine.setLoopRegionBars(nextStart, nextEnd);
  }, [project.song_structure.total_bars, loopStartBar, loopEndBar, engine]);

  // Compute Bar:Beat readout
  const beatsPerBar = getBeatsPerBar(project.analysis.time_signature);
  const totalBeats = (transport.currentTimeSec * (project.analysis.bpm || 100)) / 60;
  const currentBar = Math.floor(totalBeats / beatsPerBar) + 1;
  const currentBeat = Math.floor(totalBeats % beatsPerBar) + 1;

  const allTracksMuted = Object.values(project.tracks).every((t) => !t || Boolean(t.mute));

  const handleToggleTrackFlag = (trackId: string, flag: 'mute' | 'solo' | 'locked') => {
    mutateWithUndo((prev) => {
      const current = prev.tracks[trackId];
      if (!current) return prev;
      const nextTrack = { ...current, [flag]: !current[flag] };
      const nextState: ProjectState = {
        ...prev,
        tracks: { ...prev.tracks, [trackId]: nextTrack },
      };
      engine.setChannelConfig({
        id: trackId,
        mute: Boolean(nextTrack.mute),
        solo: Boolean(nextTrack.solo),
        volume: nextTrack.volume ?? 0.85,
        pan: nextTrack.pan ?? 0.0,
      });
      return nextState;
    });
  };

  const handleTrackVolumePan = (trackId: string, field: 'volume' | 'pan', value: number) => {
    updateProject((prev) => {
      const current = prev.tracks[trackId];
      if (!current) return prev;
      const nextTrack = { ...current, [field]: value };
      engine.setChannelConfig({
        id: trackId,
        mute: Boolean(nextTrack.mute),
        solo: Boolean(nextTrack.solo),
        volume: nextTrack.volume ?? 0.85,
        pan: nextTrack.pan ?? 0.0,
      });
      return {
        ...prev,
        tracks: { ...prev.tracks, [trackId]: nextTrack },
      };
    });
  };

  const handleRegenerateTrack = async (rawTrackId: string): Promise<boolean> => {
    const trackId = rawTrackId.toLowerCase();
    const current = latestProjectRef.current;
    const track = current.tracks[trackId];
    if (!track || track.type !== 'midi') {
      const msg = `Track ${trackId.toUpperCase()} không phải track MIDI.`;
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    }
    const lockMsg = getTrackLockReason(trackId, current);
    if (lockMsg) {
      lastApiErrorRef.current = lockMsg;
      setStudioNotice(lockMsg);
      return false;
    }
    lastApiErrorRef.current = null;
    setBusyJobTrack(trackId);
    setStudioNotice(`Đang tạo lại track ${trackId}...`);
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) {
        setBusyJobTrack((cur) => (cur === trackId ? null : cur));
        return false;
      }
      const { job_id } = await regenerateTrackJob({
        project_id: targetPid,
        target_track: trackId,
        instrument: track.instrument || 'grand_piano',
      });
      if (latestProjectRef.current.project_id !== targetPid) {
        setBusyJobTrack((cur) => (cur === trackId ? null : cur));
        return false;
      }
      trackJobPidRef.current = targetPid;
      sseCleanupRef.current?.();
      sseCleanupRef.current = subscribeJobEvents(
        job_id,
        (evt) => {
          if (latestProjectRef.current.project_id !== targetPid) {
            setBusyJobTrack((cur) => (cur === trackId ? null : cur));
            return;
          }
          if (evt.type === 'completed') {
            sseCleanupRef.current = null;
            trackJobPidRef.current = null;
            setBusyJobTrack((cur) => (cur === trackId ? null : cur));
            if (evt.project_state) {
              pushUndoSnapshot(saved);
              loadProjectIntoSession(evt.project_state, { dirty: true });
              void engine.syncFromProject(evt.project_state);
            }
            setStudioNotice(`Đã cập nhật lại track ${trackId}.`);
          } else if (evt.type === 'error') {
            sseCleanupRef.current = null;
            trackJobPidRef.current = null;
            setBusyJobTrack((cur) => (cur === trackId ? null : cur));
            setStudioNotice(evt.message || evt.error || 'Lỗi tạo lại track.');
          }
        },
        () => {
          sseCleanupRef.current = null;
          trackJobPidRef.current = null;
          setBusyJobTrack((cur) => (cur === trackId ? null : cur));
          if (latestProjectRef.current.project_id === targetPid) {
            setStudioNotice(`Mất kết nối SSE khi tạo lại track ${trackId}.`);
          }
        }
      );
      return true;
    } catch (err) {
      setBusyJobTrack((cur) => (cur === trackId ? null : cur));
      const msg = err instanceof ApiError ? err.detail : 'Không thể gọi API regenerate-track.';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    }
  };

  const handleRearrangeChords = async (): Promise<boolean> => {
    lastApiErrorRef.current = null;
    setBusyJobTrack('rearrange');
    setStudioNotice('Đang đồng bộ hòa âm cho các track chưa khóa...');
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) {
        setBusyJobTrack((cur) => (cur === 'rearrange' ? null : cur));
        return false;
      }
      const lockedTracks = Object.entries(saved.tracks)
        .filter(([k, t]) => {
          const collabLock = collab.trackLocks[k];
          return Boolean(t?.locked || (collabLock && collabLock.client_id !== collab.clientId));
        })
        .map(([k]) => k);
      const { job_id } = await rearrangeChordsJob({
        project_id: targetPid,
        chords: saved.song_structure.chords,
        locked_tracks: lockedTracks,
        sections: saved.song_structure.sections,
        total_bars: saved.song_structure.total_bars,
      });
      if (latestProjectRef.current.project_id !== targetPid) {
        setBusyJobTrack((cur) => (cur === 'rearrange' ? null : cur));
        return false;
      }
      trackJobPidRef.current = targetPid;
      sseCleanupRef.current?.();
      sseCleanupRef.current = subscribeJobEvents(
        job_id,
        (evt) => {
          if (latestProjectRef.current.project_id !== targetPid) {
            setBusyJobTrack((cur) => (cur === 'rearrange' ? null : cur));
            return;
          }
          if (evt.type === 'completed') {
            sseCleanupRef.current = null;
            trackJobPidRef.current = null;
            setBusyJobTrack((cur) => (cur === 'rearrange' ? null : cur));
            setChordsDirty(false);
            if (evt.project_state) {
              pushUndoSnapshot(saved);
              loadProjectIntoSession(evt.project_state, { dirty: true });
              void engine.syncFromProject(evt.project_state);
            }
            setStudioNotice('Đã đồng bộ nhạc đệm theo hợp âm mới.');
          } else if (evt.type === 'error') {
            sseCleanupRef.current = null;
            trackJobPidRef.current = null;
            setBusyJobTrack((cur) => (cur === 'rearrange' ? null : cur));
            setStudioNotice(evt.message || evt.error || 'Lỗi đồng bộ hợp âm.');
          }
        },
        () => {
          sseCleanupRef.current = null;
          trackJobPidRef.current = null;
          setBusyJobTrack((cur) => (cur === 'rearrange' ? null : cur));
          if (latestProjectRef.current.project_id === targetPid) {
            setStudioNotice('Mất kết nối SSE khi đồng bộ hợp âm.');
          }
        }
      );
      return true;
    } catch (err) {
      setBusyJobTrack((cur) => (cur === 'rearrange' ? null : cur));
      const msg = err instanceof ApiError ? err.detail : 'Không thể kết nối API rearrange.';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    }
  };

  const handleRegenerateFullSong = async (): Promise<boolean> => {
    const current = latestProjectRef.current;
    lastApiErrorRef.current = null;
    setRegenFullBusy(true);
    setRegenProgress(8);
    setStudioNotice(`Đang phối lại toàn bài (${current.config.genre} • ${current.config.mood})...`);
    try {
      const saved = await saveNow(true, current, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) {
        setRegenFullBusy(false);
        return false;
      }
      const { job_id } = await startGenerateJob({
        project_id: targetPid,
        config: saved.config,
      });
      if (latestProjectRef.current.project_id !== targetPid) {
        setRegenFullBusy(false);
        return false;
      }
      fullRegenJobPidRef.current = targetPid;
      setRegenJobId(job_id);
      fullRegenSseCleanupRef.current?.();
      fullRegenSseCleanupRef.current = subscribeJobEvents(
        job_id,
        (evt) => {
          if (latestProjectRef.current.project_id !== targetPid) {
            setRegenFullBusy(false);
            setRegenJobId(null);
            return;
          }
          if (typeof evt.progress === 'number') {
            setRegenProgress(evt.progress);
          }
          if (evt.type === 'completed') {
            fullRegenSseCleanupRef.current = null;
            fullRegenJobPidRef.current = null;
            setRegenFullBusy(false);
            setRegenJobId(null);
            setRegenProgress(100);
            if (evt.project_state) {
              pushUndoSnapshot(saved);
              loadProjectIntoSession(evt.project_state, { dirty: true });
              void engine.syncFromProject(evt.project_state);
            }
            setStudioNotice('Đã phối lại toàn bộ bài hát bằng Multi-Agent.');
          } else if (evt.type === 'error') {
            fullRegenSseCleanupRef.current = null;
            fullRegenJobPidRef.current = null;
            setRegenFullBusy(false);
            setRegenJobId(null);
            setStudioNotice(evt.message || evt.error || 'Lỗi phối lại toàn bài.');
          }
        },
        () => {
          fullRegenSseCleanupRef.current = null;
          fullRegenJobPidRef.current = null;
          setRegenFullBusy(false);
          setRegenJobId(null);
          if (latestProjectRef.current.project_id === targetPid) {
            setStudioNotice('Mất kết nối SSE khi phối lại bài hát.');
          }
        }
      );
      return true;
    } catch (err) {
      setRegenFullBusy(false);
      setRegenJobId(null);
      const msg = err instanceof ApiError ? err.detail : 'Không thể gọi API phối lại toàn bài.';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    }
  };

  const handleCancelRegenJob = async () => {
    if (!regenJobId) return;
    try {
      await cancelJob(regenJobId);
    } catch {
      // ignore
    }
    fullRegenSseCleanupRef.current?.();
    fullRegenSseCleanupRef.current = null;
    fullRegenJobPidRef.current = null;
    setRegenFullBusy(false);
    setRegenJobId(null);
    setStudioNotice('Đã hủy tác vụ phối lại toàn bài.');
  };

  const stopOrCancelActiveOverdub = (): boolean => {
    const rec = overdubRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
      setIsOverdubbing(false);
      setCountInBeatLeft(null);
      return true;
    }
    if (isOverdubbing || countInBeatLeft !== null || overdubStartingRef.current) {
      overdubCancelledRef.current = true;
      overdubStartingRef.current = false;
      setCountInBeatLeft(null);
      setIsOverdubbing(false);
      engine.pause();
      return true;
    }
    return false;
  };

  const handleStartOverdub = async () => {
    if (stopOrCancelActiveOverdub()) {
      return;
    }
    const lockMsg = getTrackLockReason('vocal');
    if (lockMsg) {
      setStudioNotice(lockMsg);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setStudioNotice('Trình duyệt không hỗ trợ Microphone cho Overdub.');
      return;
    }
    let stream: MediaStream | null = null;
    try {
      overdubCancelledRef.current = false;
      overdubStartingRef.current = true;
      const targetPid = latestProjectRef.current.project_id;
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) {
        stream.getTracks().forEach((t) => t.stop());
        overdubStartingRef.current = false;
        return;
      }
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = async () => {
        stream?.getTracks().forEach((t) => t.stop());
        if (overdubRecorderRef.current === recorder) {
          overdubRecorderRef.current = null;
        }
        setIsOverdubbing(false);
        engine.stop();
        if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
        const rawBlob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        setStudioNotice('Đang lưu Overdub & chạy AI Fit Check...');
        try {
          const wavBlob = await encodeBlobToWav(rawBlob);
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
          const current = latestProjectRef.current;
          try {
            const saved = await saveNow(true, current, collabCodeFromUrl);
            const commitPid = saved.project_id;
            if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
            const clipRes = await uploadTrackClip(commitPid, wavBlob, 'vocal');
            if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
            const clip = clipRes.clip;
            const cacheKey = clip.source || clipRes.audio_ref || clip.id;

            await saveAudioBlob(commitPid, cacheKey, wavBlob);
            await engine.loadAudioFromBlob(cacheKey, wavBlob);
            if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;

            setLastOverdubClipId(clip.id);
            pushUndoSnapshot(saved);
            loadProjectIntoSession(clipRes.project_state, { dirty: false });
            await engine.syncFromProject(clipRes.project_state);
            if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;

            try {
              const res = await overdubFitCheck(commitPid, wavBlob);
              if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
              setLatestFitCheck(res);
              setCopilotOpen(true);
              setStudioNotice('Đã upload bản thu Overdub và hoàn tất AI Fit Check.');
            } catch (fitErr) {
              if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
              setStudioNotice(
                fitErr instanceof ApiError
                  ? `Đã lưu Overdub (Fit Check lỗi: ${fitErr.detail})`
                  : 'Đã upload bản thu Overdub thành công.'
              );
            }
          } catch {
            if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
            const localClipId = `clip_overdub_${Date.now()}`;
            const localSource = `idb://overdub/${localClipId}`;
            await saveAudioBlob(current.project_id, localSource, wavBlob);
            await engine.loadAudioFromBlob(localSource, wavBlob);
            if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
            const newClip: AudioClip = {
              id: localClipId,
              source: localSource,
              start_bar: 1,
              trim_start_sec: 0,
              fade_in_ms: 20,
              fade_out_ms: 20,
              offset_ms: 0,
            };
            setLastOverdubClipId(localClipId);
            mutateWithUndo((prev) => ({
              ...prev,
              tracks: {
                ...prev.tracks,
                vocal: {
                  ...prev.tracks.vocal,
                  clips: [...(prev.tracks.vocal?.clips || []), newClip],
                },
              },
            }));
            setStudioNotice(
              'Backend offline — đã lưu bản thu Overdub cục bộ vào Timeline (IndexedDB).'
            );
          }
        } catch (err) {
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
          setStudioNotice(err instanceof ApiError ? err.detail : 'Không thể xử lý bản thu Micro.');
        }
      };
      overdubRecorderRef.current = recorder;
      recorder.start();
      overdubStartingRef.current = false;
      engine.play(0);
      setIsOverdubbing(true);
    } catch {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      overdubStartingRef.current = false;
      overdubRecorderRef.current = null;
      setIsOverdubbing(false);
      setStudioNotice('Không thể truy cập Microphone để thu đè.');
    }
  };

  const handleApplyOneClickFix = async (fix: OneClickFix): Promise<boolean> => {
    const current = latestProjectRef.current;
    lastApiErrorRef.current = null;
    if (fix.action_type === 'shift_timing') {
      const lockMsg = getTrackLockReason('vocal', current);
      if (lockMsg) {
        lastApiErrorRef.current = lockMsg;
        setStudioNotice(lockMsg);
        return false;
      }
      const shiftMs = Number(fix.value) || 0;
      mutateWithUndo((prev) => {
        const clips = [...(prev.tracks.vocal?.clips || [])];
        if (clips.length === 0) {
          clips.push({
            id: `clip_overdub_${Date.now()}`,
            source: 'overdub',
            start_bar: 1,
            trim_start_sec: 0,
            fade_in_ms: 20,
            fade_out_ms: 20,
            offset_ms: shiftMs,
          });
        } else {
          const targetIdx = lastOverdubClipId
            ? clips.findIndex((c) => c.id === lastOverdubClipId)
            : clips.length - 1;
          const idx = targetIdx >= 0 ? targetIdx : clips.length - 1;
          clips[idx] = {
            ...clips[idx],
            offset_ms: Math.round(((clips[idx].offset_ms ?? 0) + shiftMs) * 10) / 10,
          };
        }
        return {
          ...prev,
          tracks: {
            ...prev.tracks,
            vocal: { ...prev.tracks.vocal, clips },
          },
        };
      });
      setStudioNotice(`Đã dịch timing vocal ${shiftMs > 0 ? `+${shiftMs}` : shiftMs} ms.`);
      return true;
    }

    if (fix.action_type === 'adjust_gain') {
      const deltaDb = Number(fix.value) || 0;
      const factor = Math.pow(10, deltaDb / 20);
      const currVol = current.tracks.vocal?.volume ?? 0.95;
      const nextVol = Math.max(0, Math.min(1.2, Number((currVol * factor).toFixed(3))));
      mutateWithUndo((prev) => ({
        ...prev,
        tracks: {
          ...prev.tracks,
          vocal: { ...prev.tracks.vocal, volume: nextVol },
        },
      }));
      engine.setChannelConfig({
        id: 'vocal',
        mute: Boolean(current.tracks.vocal?.mute),
        solo: Boolean(current.tracks.vocal?.solo),
        volume: nextVol,
        pan: current.tracks.vocal?.pan ?? 0.0,
      });
      setStudioNotice(`Đã chỉnh Gain vocal (${deltaDb > 0 ? `+${deltaDb}` : deltaDb} dB → ${Math.round(nextVol * 100)}%).`);
      return true;
    }

    if (fix.action_type === 'apply_autotune') {
      const presetVal = String(fix.value || 'natural') as AutoTunePreset;
      const preset: AutoTunePreset =
        presetVal === 'natural' || presetVal === 'balanced' || presetVal === 'modern'
          ? presetVal
          : 'natural';
      const nextSettings: AutotuneSettings = {
        ...current.autotune_settings,
        enabled: true,
        preset,
        key: current.analysis.detected_key,
        scale: current.analysis.detected_scale,
        retune_speed_ms: preset === 'modern' ? 5 : preset === 'balanced' ? 20 : 45,
        humanize: preset === 'modern' ? 0.15 : preset === 'balanced' ? 0.4 : 0.7,
        mix_percent: preset === 'modern' ? 100 : preset === 'balanced' ? 90 : 75,
      };
      setStudioNotice('Đang áp dụng Auto-Tune 1-Click Fix...');
      try {
        const nextState = mutateWithUndo((prev) => ({ ...prev, autotune_settings: nextSettings }));
        const saved = await saveNow(true, nextState, collabCodeFromUrl);
        const res = await autotuneAudio({
          project_id: saved.project_id,
          autotune_settings: nextSettings,
        });
        const updated = updateProject((prev) => ({
          ...prev,
          autotune_settings: nextSettings,
          audio_assets: { ...prev.audio_assets, tuned_vocal_ref: res.tuned_vocal_ref },
        }));
        await engine.syncFromProject(updated, { forceSlots: ['autotune'] });
        engine.setABMode('autotune');
        setStudioNotice(`Đã bật Auto-Tune (${preset}) theo ${nextSettings.key} ${nextSettings.scale}.`);
        return true;
      } catch (err) {
        const msg = err instanceof ApiError ? err.detail : 'Lỗi áp dụng Auto-Tune 1-Click Fix.';
        lastApiErrorRef.current = msg;
        setStudioNotice(msg);
        return false;
      }
    }
    return false;
  };

  const handleApplyAutotunePro = async () => {
    const current = latestProjectRef.current;
    const effectiveSettings: AutotuneSettings =
      current.autotune_settings.enabled && current.autotune_settings.preset === 'off'
        ? { ...current.autotune_settings, preset: 'balanced' }
        : current.autotune_settings;
    setStudioNotice('Đang render Auto-Tune Pro...');
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const res = await autotuneAudio({
        project_id: saved.project_id,
        autotune_settings: effectiveSettings,
      });
      const updated: ProjectState = {
        ...latestProjectRef.current,
        autotune_settings: effectiveSettings,
        audio_assets: {
          ...latestProjectRef.current.audio_assets,
          tuned_vocal_ref: res.tuned_vocal_ref,
        },
      };
      updateProject((prev) => ({
        ...prev,
        autotune_settings: effectiveSettings,
        audio_assets: { ...prev.audio_assets, tuned_vocal_ref: res.tuned_vocal_ref },
      }));
      await engine.syncFromProject(updated, { forceSlots: ['autotune'] });
      engine.setABMode(effectiveSettings.enabled ? 'autotune' : 'dry');
      setStudioNotice('Đã cập nhật Auto-Tune Pro.');
    } catch (err) {
      setStudioNotice(err instanceof ApiError ? err.detail : 'Lỗi áp dụng Auto-Tune Pro.');
    }
  };

  const handleSuggestLyrics = async (
    sectionOverride = 'Chorus',
    startBarHint?: number,
    topicOverride?: string,
    languageOverride?: string
  ): Promise<number> => {
    lastApiErrorRef.current = null;
    setLyricLoading(true);
    try {
      let targetPid = latestProjectRef.current.project_id;
      try {
        const saved = await saveNow(true, undefined, collabCodeFromUrl);
        targetPid = saved.project_id;
      } catch {
        // Proceed and let suggestLyrics report connection/API status
      }
      const curState = latestProjectRef.current;
      const matchedSection = (curState.song_structure.sections || []).find(
        (s) => s.name.toLowerCase() === sectionOverride.toLowerCase()
      );
      const secStart = Math.max(1, startBarHint ?? matchedSection?.start_bar ?? 1);
      const secBars = Math.max(1, matchedSection?.bars ?? 8);
      const totalSongBars = Math.max(secStart, curState.song_structure.total_bars || 60);
      const secEnd = Math.min(totalSongBars, secStart + secBars - 1);

      const res = await suggestLyrics({
        project_id: targetPid,
        language: languageOverride || curState.lyrics.language || 'vi',
        topic: topicOverride || lyricTopic || curState.config.user_prompt || 'Tình yêu & hy vọng',
        section: sectionOverride,
      });

      const lineCount = Math.max(1, res.lines.length);
      const alignedLines = res.lines.map((line, idx) => {
        const rawBar = Number(line.bar || 1);
        const mappedBar =
          rawBar >= secStart && rawBar <= secEnd
            ? rawBar
            : Math.min(
              secEnd,
              secStart + Math.floor((idx * Math.max(1, secEnd - secStart + 1)) / lineCount)
            );
        return {
          ...line,
          section: sectionOverride,
          bar: mappedBar,
        };
      });

      const nextState = mutateWithUndo((prev) => {
        const preserved = (prev.lyrics.lines || []).filter(
          (l) => !l.section || l.section.toLowerCase() !== sectionOverride.toLowerCase()
        );
        return {
          ...prev,
          lyrics: {
            ...prev.lyrics,
            lines: [...preserved, ...alignedLines].sort((a, b) => a.bar - b.bar),
          },
        };
      });
      await saveNow(true, nextState, collabCodeFromUrl).catch(() => { });
      setStudioNotice(`Đã gợi ý lời đoạn ${sectionOverride} (Bar ${secStart}–${secEnd}).`);
      return alignedLines.length;
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Lỗi gợi ý lời bài hát.';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return 0;
    } finally {
      setLyricLoading(false);
    }
  };

  const handleExecuteStudioCoachAction = async (
    act: CoachSuggestedAction
  ): Promise<{ notice?: string; revertable?: boolean }> => {
    const payload = act.payload ?? {};
    const current = latestProjectRef.current;

    if (act.action === 'apply_fit_fix' && payload.fix) {
      const ok = await handleApplyOneClickFix(payload.fix as OneClickFix);
      if (!ok) {
        throw new Error(lastApiErrorRef.current || `Không thể áp dụng Fit Fix: ${act.label}`);
      }
      return { notice: `Đã áp dụng Fit Fix: ${act.label}`, revertable: true };
    }
    if (act.action === 'auto_mix') {
      const ok = await handleAutoMix();
      if (!ok) {
        throw new Error(lastApiErrorRef.current || 'Lỗi chạy AI Auto-Mix.');
      }
      return { notice: 'Đã chạy AI Auto-Mix (-1.0 dBFS).', revertable: true };
    }
    if (act.action === 'auto_trim_vocal') {
      const ok = await handleAutoTrimVocal();
      if (!ok) {
        throw new Error(lastApiErrorRef.current || 'Lỗi chạy AI Auto-Trim Vocal.');
      }
      return { notice: 'Đã chạy AI Auto-Trim Vocal.', revertable: true };
    }
    if (act.action === 'separate_stems') {
      const ok = await handleSeparateStems(
        typeof payload.source_ref === 'string' ? payload.source_ref : undefined
      );
      if (!ok) {
        throw new Error(lastApiErrorRef.current || 'Không thể tách Stem từ audio dự án.');
      }
      return { notice: 'Đã tách Stem Vocal & Beat lên Timeline.', revertable: true };
    }
    if (act.action === 'set_automation') {
      const tid = String(payload.track_id || 'vocal').toLowerCase();
      const lockMsg = getTrackLockReason(tid, current);
      if (lockMsg) {
        throw new Error(lockMsg);
      }
      const rawParam = String(payload.parameter || 'volume').toLowerCase();
      const param: TrackAutomationParam =
        rawParam === 'pan' || rawParam === 'filter' || rawParam === 'reverb' ? rawParam : 'volume';
      const rawPts = Array.isArray(payload.points) ? payload.points : [];
      const points: AutomationPoint[] = rawPts
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .map((p, idx) => {
          const rawBar = Number(p.bar);
          const rawVal = Number(p.value);
          return {
            bar: Math.max(1, Number.isFinite(rawBar) ? rawBar : idx + 1),
            value: Math.max(0, Math.min(1, Number.isFinite(rawVal) ? rawVal : 0.8)),
          };
        });
      if (points.length === 0 || !current.tracks[tid]) {
        throw new Error(`Không tìm thấy track ${tid.toUpperCase()} hoặc điểm automation không hợp lệ.`);
      }
      const nextState = mutateWithUndo((prev) => {
        const targetTrack = prev.tracks[tid];
        if (!targetTrack || targetTrack.locked) return prev;
        return {
          ...prev,
          tracks: {
            ...prev.tracks,
            [tid]: {
              ...targetTrack,
              automation: {
                ...(targetTrack.automation || {}),
                [param]: points,
              },
            },
          },
        };
      });
      await saveNow(true, nextState);
      await engine.syncFromProject(nextState);
      setStudioMode('pro');
      setStudioNotice(`Đã vẽ Automation Curve (${param}) cho track ${tid.toUpperCase()}.`);
      return { notice: `Đã đặt Automation ${param} (${points.length} điểm).`, revertable: true };
    }
    if (act.action === 'switch_studio_mode') {
      const nextMode = payload.studio_mode === 'quick' ? 'quick' : 'pro';
      setStudioMode(nextMode);
      setStudioUiMeta((prev) => ({ ...prev, studioMode: nextMode }));
      setStudioNotice(`Copilot đã chuyển sang chế độ ${nextMode === 'quick' ? 'Quick Preview' : 'Pro DAW Workstation'}.`);
      return { notice: `Đã chuyển sang ${nextMode.toUpperCase()}.`, revertable: false };
    }
    if (act.action === 'transport_control') {
      const cmd = String(payload.command || 'play').toLowerCase();
      if (cmd === 'play') {
        await engine.syncFromProject(current);
        engine.play(0);
        setStudioNotice('Đang phát thử bài nhạc...');
        return { notice: 'Đang phát nhạc (Play).', revertable: false };
      }
      if (cmd === 'pause') {
        engine.pause();
        return { notice: 'Đã tạm dừng (Pause).', revertable: false };
      }
      if (cmd === 'stop') {
        engine.stop();
        return { notice: 'Đã dừng phát nhạc (Stop).', revertable: false };
      }
      if (cmd === 'loop') {
        const nextLoop = !engine.getSnapshot().loopEnabled;
        engine.setLoop(nextLoop);
        return { notice: nextLoop ? 'Đã bật Loop.' : 'Đã tắt Loop.', revertable: false };
      }
      if (cmd === 'metronome') {
        const nextMet = !engine.getSnapshot().metronomeEnabled;
        engine.setMetronomeEnabled(nextMet);
        return { notice: nextMet ? 'Đã bật Metronome CLICK.' : 'Đã tắt Metronome CLICK.', revertable: false };
      }
      if (cmd === 'undo') {
        handleUndo();
        return { notice: 'Đã Hoàn tác thao tác gần nhất trên Studio.', revertable: false };
      }
      if (cmd === 'redo') {
        handleRedo();
        return { notice: 'Đã Làm lại (Redo).', revertable: false };
      }
    }
    if (act.action === 'navigate_tab') {
      const targetTab = String(payload.tab || 'mixer');
      if (
        targetTab === 'sequencer' ||
        targetTab === 'piano_roll' ||
        targetTab === 'mixer' ||
        targetTab === 'autotune' ||
        targetTab === 'lyrics'
      ) {
        setStudioMode('pro');
        setDockOpen(true);
        setActiveTab(targetTab);
        return { notice: `Đã chuyển sang tab ${targetTab}.`, revertable: false };
      }
      return { notice: 'Đã mở Pro DAW Dock.', revertable: false };
    }
    if (act.action === 'set_mastering') {
      const nextState = mutateWithUndo((prev) => {
        const m = prev.mastering;
        return {
          ...prev,
          mastering: {
            ...m,
            auto_mix_enabled:
              typeof payload.auto_mix_enabled === 'boolean'
                ? payload.auto_mix_enabled
                : m.auto_mix_enabled,
            limiter_ceiling_db:
              typeof payload.limiter_ceiling_db === 'number' && Number.isFinite(payload.limiter_ceiling_db)
                ? Math.min(-1.0, Math.max(-3.0, payload.limiter_ceiling_db))
                : m.limiter_ceiling_db,
            target_lufs:
              typeof payload.target_lufs === 'number' && Number.isFinite(payload.target_lufs)
                ? Math.max(-20, Math.min(-8, payload.target_lufs))
                : m.target_lufs,
            ...(typeof payload.master_comp_amount === 'number' && Number.isFinite(payload.master_comp_amount)
              ? { master_comp_amount: Math.max(0, Math.min(1, payload.master_comp_amount)) }
              : {}),
            ...(typeof payload.master_stereo_width === 'number' && Number.isFinite(payload.master_stereo_width)
              ? { master_stereo_width: Math.max(0.5, Math.min(2, payload.master_stereo_width)) }
              : {}),
            ...(typeof payload.master_warmth === 'number' && Number.isFinite(payload.master_warmth)
              ? { master_warmth: Math.max(0, Math.min(1, payload.master_warmth)) }
              : {}),
          },
        };
      });
      engine.setMasterFx({
        masterCompAmount: nextState.mastering.master_comp_amount ?? 0,
        masterStereoWidth: nextState.mastering.master_stereo_width ?? 1,
        masterWarmth: nextState.mastering.master_warmth ?? 0,
      });
      await saveNow(true, nextState);
      setStudioNotice(`Đã cập nhật Mastering (${nextState.mastering.target_lufs} LUFS / ${nextState.mastering.limiter_ceiling_db} dBFS).`);
      return { notice: `Đã chỉnh Mastering (${nextState.mastering.target_lufs} LUFS).`, revertable: true };
    }
    if (act.action === 'apply_drum_groove') {
      const lockMsg = getTrackLockReason('drums', current);
      if (lockMsg) {
        throw new Error(lockMsg);
      }
      const styleRaw = String(payload.style || 'pop').toLowerCase();
      const style: DrumGrooveStyle =
        styleRaw === 'trap' || styleRaw === 'lofi' || styleRaw === 'edm' || styleRaw === 'clear'
          ? styleRaw
          : 'pop';
      const bars = Math.max(4, current.song_structure.total_bars || 8);
      const notes = generateDrumPattern(style, bars, beatsPerBar);
      const nextState = mutateWithUndo((prev) => {
        const drums = prev.tracks.drums;
        if (drums?.locked) return prev;
        const nextDrums = drums
          ? {
            ...drums,
            notes,
            instrument: style === 'trap' ? 'electronic_808' : style === 'lofi' ? 'lofi_kit' : drums.instrument || 'acoustic_kit',
          }
          : {
            type: 'midi' as const,
            locked: false,
            mute: false,
            solo: false,
            volume: 0.85,
            pan: 0,
            low_db: 0,
            mid_db: 0,
            high_db: 0,
            reverb_send: 0,
            delay_send: 0,
            instrument: style === 'trap' ? 'electronic_808' : style === 'lofi' ? 'lofi_kit' : 'acoustic_kit',
            notes,
          };
        return { ...prev, tracks: { ...prev.tracks, drums: nextDrums } };
      });
      await saveNow(true, nextState);
      await engine.syncFromProject(nextState);
      setStudioMode('pro');
      setDockOpen(true);
      setActiveTab('sequencer');
      setStudioNotice(`Copilot đã nạp điệu trống ${style.toUpperCase()} (${notes.length} hit).`);
      return { notice: `Đã đổi điệu trống ${style.toUpperCase()}.`, revertable: true };
    }
    if (act.action === 'humanize_track') {
      const tid = String(payload.track_id || 'harmony').toLowerCase();
      const tr = current.tracks[tid];
      if (!tr || tr.type !== 'midi') {
        throw new Error(`Track ${tid.toUpperCase()} không phải track MIDI.`);
      }
      const lockMsg = getTrackLockReason(tid, current);
      if (lockMsg) {
        throw new Error(lockMsg);
      }
      if (!tr.notes?.length) {
        throw new Error(`Track ${tid.toUpperCase()} chưa có nốt MIDI để Humanize.`);
      }
      const swingPct =
        typeof payload.swing_pct === 'number' && Number.isFinite(payload.swing_pct)
          ? payload.swing_pct
          : 22;
      const velocityJitter =
        typeof payload.velocity_jitter === 'number' && Number.isFinite(payload.velocity_jitter)
          ? payload.velocity_jitter
          : 8;
      const nextState = mutateWithUndo((prev) => {
        const curr = prev.tracks[tid];
        if (!curr || curr.type !== 'midi' || curr.locked || !curr.notes?.length) return prev;
        return {
          ...prev,
          tracks: {
            ...prev.tracks,
            [tid]: {
              ...curr,
              notes: humanizeMidiNotes(curr.notes, {
                swingPct,
                timingJitterBeats: 0.014,
                velocityJitter,
                seed: Date.now(),
              }),
            },
          },
        };
      });
      await saveNow(true, nextState);
      await engine.syncFromProject(nextState);
      setStudioNotice(`Copilot đã Humanize & Swing (${swingPct}%) cho track ${tid.toUpperCase()}.`);
      return { notice: `Đã Humanize track ${tid.toUpperCase()}.`, revertable: true };
    }
    if (act.action === 'transform_midi') {
      const tid = String(payload.track_id || 'harmony').toLowerCase();
      const tr = current.tracks[tid];
      if (!tr || tr.type !== 'midi') {
        throw new Error(`Track ${tid.toUpperCase()} không phải track MIDI.`);
      }
      const lockMsg = getTrackLockReason(tid, current);
      if (lockMsg) {
        throw new Error(lockMsg);
      }
      const op = String(payload.operation || 'revoice').toLowerCase();
      const pattern = String(payload.pattern || '');
      const nextState = mutateWithUndo((prev) => {
        const curr = prev.tracks[tid];
        if (!curr || curr.type !== 'midi' || curr.locked) return prev;
        const bpb = getBeatsPerBar(prev.analysis.time_signature);
        const totalBars = Math.max(1, prev.song_structure.total_bars || 8);
        let nextNotes = curr.notes || [];
        if (op === 'arpeggiate') {
          const arpPat: ArpPattern =
            pattern === 'up' || pattern === 'down' || pattern === 'up_down' || pattern === 'broken_chill'
              ? pattern
              : 'broken_chill';
          nextNotes = generateArpeggioFromChords(
            prev.song_structure.chords || [],
            totalBars,
            bpb,
            arpPat,
            0.5
          );
        } else if (op === 'drum_fill') {
          nextNotes = applyDrumTurnaroundFills(
            nextNotes,
            prev.song_structure.sections || [],
            bpb,
            prev.config.genre || 'Pop'
          );
        } else {
          const vStyle: ChordVoicingStyle =
            pattern === 'open' || pattern === 'octave_up' || pattern === 'octave_down' || pattern === 'drop2'
              ? pattern
              : 'drop2';
          nextNotes = revoiceChordNotes(nextNotes, vStyle);
        }
        return {
          ...prev,
          tracks: {
            ...prev.tracks,
            [tid]: { ...curr, notes: nextNotes },
          },
        };
      });
      await saveNow(true, nextState);
      await engine.syncFromProject(nextState);
      setStudioNotice(`Copilot đã biến đổi MIDI (${op}) trên track ${tid.toUpperCase()}.`);
      return { notice: `Đã biến đổi MIDI (${op}) cho ${tid.toUpperCase()}.`, revertable: true };
    }
    if (act.action === 'set_fx_rack') {
      const clampOpt = (val: unknown, min: number, max: number): number | undefined =>
        typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : undefined;

      const tid =
        typeof payload.track_id === 'string' && payload.track_id.trim()
          ? payload.track_id.trim().toLowerCase()
          : 'vocal';
      const nextThreshold = clampOpt(payload.comp_threshold_db, -60, 0);
      const nextRatio = clampOpt(payload.comp_ratio, 1, 20);
      const nextWidth = clampOpt(payload.stereo_width, 0, 2);
      const nextDuck = clampOpt(payload.sidechain_duck, 0, 1);
      const nextSat = clampOpt(payload.saturation, 0, 1);
      const hasTrackFx =
        nextThreshold !== undefined ||
        nextRatio !== undefined ||
        nextWidth !== undefined ||
        nextDuck !== undefined ||
        nextSat !== undefined;

      const nextMasterComp = clampOpt(payload.master_comp_amount, 0, 1);
      const nextMasterWidth = clampOpt(payload.master_stereo_width, 0.5, 2);
      const nextMasterWarmth = clampOpt(payload.master_warmth, 0, 1);
      const hasMasterFx =
        nextMasterComp !== undefined ||
        nextMasterWidth !== undefined ||
        nextMasterWarmth !== undefined;

      if (!hasTrackFx && !hasMasterFx) {
        throw new Error('Không có thông số FX Rack hợp lệ để áp dụng.');
      }
      if (hasTrackFx && current.tracks[tid]) {
        const collabLock = collab.trackLocks[tid];
        if (collabLock && collabLock.client_id !== collab.clientId) {
          throw new Error(
            `Track ${tid.toUpperCase()} đang được ${collabLock.display_name || 'cộng tác viên'} khóa (Collab Lock).`
          );
        }
      }

      const nextState = mutateWithUndo((prev) => {
        const currTrack = prev.tracks[tid];
        return {
          ...prev,
          ...(currTrack && hasTrackFx
            ? {
                tracks: {
                  ...prev.tracks,
                  [tid]: {
                    ...currTrack,
                    ...(nextThreshold !== undefined ? { comp_threshold_db: nextThreshold } : {}),
                    ...(nextRatio !== undefined ? { comp_ratio: nextRatio } : {}),
                    ...(nextWidth !== undefined ? { stereo_width: nextWidth } : {}),
                    ...(nextDuck !== undefined ? { sidechain_duck: nextDuck } : {}),
                    ...(nextSat !== undefined ? { saturation: nextSat } : {}),
                  },
                },
              }
            : {}),
          ...(hasMasterFx
            ? {
                mastering: {
                  ...prev.mastering,
                  ...(nextMasterComp !== undefined ? { master_comp_amount: nextMasterComp } : {}),
                  ...(nextMasterWidth !== undefined ? { master_stereo_width: nextMasterWidth } : {}),
                  ...(nextMasterWarmth !== undefined ? { master_warmth: nextMasterWarmth } : {}),
                },
              }
            : {}),
        };
      });

      if (current.tracks[tid] && hasTrackFx) {
        engine.setChannelFx(tid, {
          compThresholdDb: nextThreshold,
          compRatio: nextRatio,
          stereoWidth: nextWidth,
          sidechainDuck: nextDuck,
          saturation: nextSat,
        });
      }
      if (hasMasterFx) {
        engine.setMasterFx({
          masterCompAmount: nextMasterComp,
          masterStereoWidth: nextMasterWidth,
          masterWarmth: nextMasterWarmth,
        });
      }
      await saveNow(true, nextState);
      setStudioNotice(`Copilot đã cập nhật FX Rack (${act.label}).`);
      return { notice: `Đã chỉnh FX Rack: ${act.label}.`, revertable: true };
    }
    if (act.action === 'manage_track') {
      const op = String(payload.operation || 'add').toLowerCase();
      const tid = String(payload.track_id || 'texture').toLowerCase();
      if (op === 'set_instrument' || op === 'clear' || op === 'remove') {
        const lockMsg = getTrackLockReason(tid, current);
        if (lockMsg) {
          throw new Error(lockMsg);
        }
      } else if (op === 'toggle_lock') {
        const collabLock = collab.trackLocks[tid];
        if (collabLock && collabLock.client_id !== collab.clientId) {
          throw new Error(
            `Track ${tid.toUpperCase()} đang được ${collabLock.display_name || 'cộng tác viên'} khóa (Collab Lock).`
          );
        }
      }
      const nextState = mutateWithUndo((prev) => {
        const existing = prev.tracks[tid];
        if (op === 'toggle_lock' && existing) {
          const nextLocked = typeof payload.locked === 'boolean' ? payload.locked : !existing.locked;
          return { ...prev, tracks: { ...prev.tracks, [tid]: { ...existing, locked: nextLocked } } };
        }
        if (op === 'set_instrument' && existing && existing.type === 'midi') {
          if (existing.locked) return prev;
          const inst = typeof payload.instrument === 'string' && payload.instrument ? payload.instrument : 'grand_piano';
          return { ...prev, tracks: { ...prev.tracks, [tid]: { ...existing, instrument: inst } } };
        }
        if (op === 'clear' && existing) {
          if (existing.locked) return prev;
          return {
            ...prev,
            tracks: {
              ...prev.tracks,
              [tid]: existing.type === 'audio' ? { ...existing, clips: [] } : { ...existing, notes: [] },
            },
          };
        }
        if (op === 'remove' && tid !== 'vocal' && prev.tracks[tid]) {
          if (existing?.locked) return prev;
          const copy = { ...prev.tracks };
          delete copy[tid];
          return { ...prev, tracks: copy };
        }
        if (op === 'add' && !existing) {
          const created =
            tid === 'texture'
              ? {
                type: 'audio' as const,
                locked: false,
                mute: false,
                solo: false,
                volume: 0.78,
                pan: 0,
                low_db: 0,
                mid_db: 0,
                high_db: 0,
                reverb_send: 0.15,
                delay_send: 0,
                clips: [],
              }
              : {
                type: 'midi' as const,
                locked: false,
                mute: false,
                solo: false,
                volume: 0.8,
                pan: 0,
                low_db: 0,
                mid_db: 0,
                high_db: 0,
                reverb_send: 0.1,
                delay_send: 0,
                instrument: typeof payload.instrument === 'string' ? payload.instrument : 'warm_pad',
                notes: [],
              };
          return { ...prev, tracks: { ...prev.tracks, [tid]: created } };
        }
        return prev;
      });
      await saveNow(true, nextState);
      await engine.syncFromProject(nextState);
      setStudioNotice(`Copilot đã cập nhật track ${tid.toUpperCase()} (${op}).`);
      return { notice: `Đã ${op} track ${tid.toUpperCase()}.`, revertable: true };
    }
    if (act.action === 'regenerate_song') {
      if (
        typeof payload.genre === 'string' ||
        typeof payload.mood === 'string' ||
        typeof payload.output_mode === 'string' ||
        typeof payload.melody_mode === 'string' ||
        typeof payload.structure_preset === 'string'
      ) {
        mutateWithUndo((prev) => ({
          ...prev,
          config: {
            ...prev.config,
            ...(typeof payload.genre === 'string' ? { genre: payload.genre } : {}),
            ...(typeof payload.mood === 'string' ? { mood: payload.mood } : {}),
            ...(typeof payload.output_mode === 'string' ? { output_mode: payload.output_mode as OutputMode } : {}),
            ...(typeof payload.melody_mode === 'string' ? { melody_mode: payload.melody_mode as MelodyMode } : {}),
            ...(typeof payload.structure_preset === 'string' ? { structure_preset: payload.structure_preset as StructurePreset } : {}),
          },
        }));
      }
      const ok = await handleRegenerateFullSong();
      if (!ok) {
        throw new Error(lastApiErrorRef.current || 'Không thể phối lại toàn bài.');
      }
      return { notice: 'Đang phối lại toàn bộ bài hát bằng Multi-Agent...', revertable: true };
    }
    if (act.action === 'export_project') {
      const fmt = String(payload.format || 'mp3').toLowerCase();
      if (fmt === 'aimusic') {
        const ok = await handleSaveAimusic();
        if (!ok) {
          throw new Error(lastApiErrorRef.current || 'Lỗi lưu file .aimusic');
        }
        return { notice: 'Đang tải xuống file .aimusic.', revertable: false };
      }
      const kind = fmt === 'wav' || fmt === 'flac' || fmt === 'stems' || fmt === 'midi' ? fmt : 'mp3';
      const bitrate = payload.bitrate === '192k' ? '192k' : '320k';
      const ok = await handleExport(kind, bitrate);
      if (!ok) {
        throw new Error(lastApiErrorRef.current || `Lỗi xuất ${kind.toUpperCase()}.`);
      }
      return { notice: `Đã xuất file ${kind.toUpperCase()}.`, revertable: false };
    }
    if (act.action === 'set_track_mix') {
      const tid = String(payload.track_id || 'vocal').toLowerCase();
      const collabLock = collab.trackLocks[tid];
      if (collabLock && collabLock.client_id !== collab.clientId) {
        throw new Error(
          `Track ${tid.toUpperCase()} đang được ${collabLock.display_name || 'cộng tác viên'} khóa (Collab Lock).`
        );
      }
      if (typeof payload.instrument === 'string' && current.tracks[tid]?.locked) {
        throw new Error(`Track ${tid.toUpperCase()} đang bị khóa (Locked). Hãy mở khóa trước khi đổi nhạc cụ.`);
      }
      const finiteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
      const nextState = mutateWithUndo((prev) => {
        const currTrack = prev.tracks[tid] ?? (tid === 'texture'
          ? {
            type: 'audio' as const,
            locked: false,
            mute: false,
            solo: false,
            volume: 0.78,
            pan: 0,
            low_db: 0,
            mid_db: 0,
            high_db: 0,
            reverb_send: 0.15,
            delay_send: 0,
            clips: [],
          }
          : undefined);
        if (!currTrack) return prev;
        const nextVol = finiteNum(payload.volume)
          ? Math.max(0, Math.min(1.2, payload.volume))
          : currTrack.volume ?? 0.85;
        const nextPan = finiteNum(payload.pan)
          ? Math.max(-1, Math.min(1, payload.pan))
          : currTrack.pan ?? 0;
        const nextLow = finiteNum(payload.low_db)
          ? Math.max(-12, Math.min(12, payload.low_db))
          : currTrack.low_db ?? 0;
        const nextMid = finiteNum(payload.mid_db)
          ? Math.max(-12, Math.min(12, payload.mid_db))
          : currTrack.mid_db ?? 0;
        const nextHigh = finiteNum(payload.high_db)
          ? Math.max(-12, Math.min(12, payload.high_db))
          : currTrack.high_db ?? 0;
        const nextRev = finiteNum(payload.reverb_send)
          ? Math.max(0, Math.min(1, payload.reverb_send))
          : currTrack.reverb_send ?? 0;
        const nextDly = finiteNum(payload.delay_send)
          ? Math.max(0, Math.min(1, payload.delay_send))
          : currTrack.delay_send ?? 0;
        const nextMute = typeof payload.mute === 'boolean' ? payload.mute : Boolean(currTrack.mute);
        const nextSolo = typeof payload.solo === 'boolean' ? payload.solo : Boolean(currTrack.solo);
        const nextLocked = typeof payload.locked === 'boolean' ? payload.locked : Boolean(currTrack.locked);

        engine.setChannelConfig({ id: tid, mute: nextMute, solo: nextSolo, volume: nextVol, pan: nextPan });
        engine.setChannelEq(tid, { lowDb: nextLow, midDb: nextMid, highDb: nextHigh });
        engine.setChannelSends(tid, { reverbSend: nextRev, delaySend: nextDly });

        return {
          ...prev,
          tracks: {
            ...prev.tracks,
            [tid]: {
              ...currTrack,
              volume: nextVol,
              pan: nextPan,
              mute: nextMute,
              solo: nextSolo,
              locked: nextLocked,
              low_db: nextLow,
              mid_db: nextMid,
              high_db: nextHigh,
              reverb_send: nextRev,
              delay_send: nextDly,
              ...(currTrack.type === 'midi' && !currTrack.locked && typeof payload.instrument === 'string'
                ? { instrument: payload.instrument }
                : {}),
            },
          },
        };
      });
      await saveNow(true, nextState);
      if (typeof payload.instrument === 'string') {
        await engine.syncFromProject(nextState);
      }
      setStudioNotice(`Copilot đã chỉnh Mix/EQ track ${tid.toUpperCase()}.`);
      return { notice: `Đã chỉnh Mix/EQ cho ${tid.toUpperCase()}.`, revertable: true };
    }
    if (act.action === 'edit_structure_and_dynamics') {
      const nextState = mutateWithUndo((prev) => {
        let nextTimeSig = prev.analysis.time_signature;
        if (
          payload.time_signature === '4/4' ||
          payload.time_signature === '3/4' ||
          payload.time_signature === '6/8'
        ) {
          nextTimeSig = payload.time_signature;
        }
        let nextSections = [...prev.song_structure.sections];
        if (typeof payload.target_section === 'string' && typeof payload.section_energy === 'number') {
          const tSec = payload.target_section.toLowerCase();
          const val = Math.max(0.1, Math.min(1, payload.section_energy));
          nextSections = nextSections.map((s) =>
            s.name.toLowerCase().includes(tSec) ? { ...s, energy: val } : s
          );
        }
        if (typeof payload.delete_section_name === 'string' && payload.delete_section_name.trim()) {
          const delTarget = payload.delete_section_name.trim().toLowerCase();
          nextSections = nextSections.filter((s) => !s.name.toLowerCase().includes(delTarget));
        }
        let nextTotalBars =
          typeof payload.total_bars === 'number'
            ? Math.max(4, Math.min(256, Math.round(payload.total_bars)))
            : prev.song_structure.total_bars;
        if (typeof payload.add_section_name === 'string' && payload.add_section_name.trim()) {
          const requestedBars = Math.max(1, Math.min(16, Number(payload.section_bars) || 4));
          const last = nextSections[nextSections.length - 1];
          const startBar = last ? last.start_bar + last.bars : 1;
          if (startBar <= 256) {
            const bars = Math.max(1, Math.min(requestedBars, 256 - startBar + 1));
            nextSections.push({
              name: payload.add_section_name.trim(),
              start_bar: startBar,
              bars,
              energy: typeof payload.section_energy === 'number' ? Math.max(0.1, Math.min(1, payload.section_energy)) : 0.78,
            });
            nextTotalBars = Math.max(4, Math.min(256, Math.max(nextTotalBars, startBar + bars - 1)));
          } else {
            nextTotalBars = 256;
          }
        }
        return {
          ...prev,
          analysis: { ...prev.analysis, time_signature: nextTimeSig },
          song_structure: {
            ...prev.song_structure,
            total_bars: nextTotalBars,
            sections: nextSections,
          },
        };
      });
      await saveNow(true, nextState);
      if (payload.time_signature === '6/8' || payload.time_signature === '3/4' || payload.time_signature === '4/4') {
        setStudioMode('pro');
        setDockOpen(true);
        setActiveTab('sequencer');
      }
      setStudioNotice(`Đã cập nhật Cấu trúc / Dynamics (${act.label}).`);
      return { notice: `Đã cập nhật Cấu trúc & Dynamics.`, revertable: true };
    }
    if (act.action === 'update_lyrics_lines' && Array.isArray(payload.lines)) {
      const incoming = payload.lines
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item, i) => ({
          section: typeof item.section === 'string' ? item.section : 'Chorus',
          bar: Math.max(1, Number(item.bar) || i + 1),
          text: String(item.text || '').trim(),
        }))
        .filter((l) => l.text.length > 0);
      if (incoming.length > 0) {
        const shouldAppend = payload.append === true;
        const nextState = mutateWithUndo((prev) => ({
          ...prev,
          lyrics: {
            ...prev.lyrics,
            lines: (shouldAppend ? [...prev.lyrics.lines, ...incoming] : incoming)
              .slice()
              .sort((a, b) => a.bar - b.bar),
          },
        }));
        await saveNow(true, nextState);
        setStudioMode('pro');
        setDockOpen(true);
        setActiveTab('lyrics');
        setStudioNotice(`Copilot đã ${shouldAppend ? 'bổ sung' : 'cập nhật'} ${incoming.length} câu lời vào Lyrics & Karaoke.`);
        return { notice: `Đã ${shouldAppend ? 'thêm' : 'cập nhật'} ${incoming.length} câu lời.`, revertable: true };
      }
    }
    if (act.action === 'save_checkpoint') {
      const lbl = typeof payload.label === 'string' && payload.label.trim()
        ? payload.label.trim()
        : `Copilot Checkpoint (${Math.round(current.analysis.bpm)} BPM)`;
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const cp = await collab.saveCheckpoint(lbl, saved, saved.project_id);
      if (!cp) {
        throw new Error('Không thể lưu Checkpoint trên CloudDB.');
      }
      setCollabDrawerTab('versions');
      setCollabOpen(true);
      return { notice: `Đã lưu Checkpoint "${lbl}" trên CloudDB.`, revertable: false };
    }
    if (act.action === 'open_publish_modal') {
      setPublishModalOpen(true);
      return { notice: 'Đã mở hộp thoại Publish Master & Chia sẻ Demo.', revertable: false };
    }
    if (act.action === 'open_collab_drawer') {
      const requestedTab = payload.tab === 'chat_lock' || payload.tab === 'versions' ? payload.tab : 'collab';
      setCollabDrawerTab(requestedTab);
      setCollabOpen(true);
      return { notice: 'Đã mở bảng Cộng tác Realtime & Phiên bản.', revertable: false };
    }
    if (act.action === 'suggest_lyrics') {
      const targetSec = typeof payload.section === 'string' ? payload.section : 'Chorus';
      const targetTopic = typeof payload.topic === 'string' ? payload.topic : lyricTopic || 'Ký ức & Hy vọng';
      const targetLang = typeof payload.language === 'string' ? payload.language : current.lyrics.language || 'vi';
      const count = await handleSuggestLyrics(targetSec, undefined, targetTopic, targetLang);
      if (count <= 0) {
        throw new Error(lastApiErrorRef.current || 'Lỗi gợi ý lời bài hát.');
      }
      setStudioMode('pro');
      setDockOpen(true);
      setActiveTab('lyrics');
      return { notice: `Đã gợi ý ${count} câu lời mới (${targetSec}).`, revertable: true };
    }
    if (act.action === 'regenerate_track') {
      const targetTrack = (typeof payload.target_track === 'string' ? payload.target_track : 'drums').toLowerCase();
      const ok = await handleRegenerateTrack(targetTrack);
      if (!ok) {
        throw new Error(lastApiErrorRef.current || `Không thể tạo lại track ${targetTrack.toUpperCase()}.`);
      }
      return { notice: `Đang tái tạo lại track ${targetTrack.toUpperCase()}...`, revertable: true };
    }
    if (act.action === 'apply_autotune' || act.action === 'update_autotune' || payload.autotune_settings || payload.preset) {
      const rawPreset = String(
        (payload.autotune_settings as Partial<AutotuneSettings> | undefined)?.preset ||
        payload.preset ||
        (current.autotune_settings.preset === 'off' ? 'balanced' : current.autotune_settings.preset)
      ) as AutoTunePreset;
      const preset: AutoTunePreset =
        rawPreset === 'off' || rawPreset === 'natural' || rawPreset === 'balanced' || rawPreset === 'modern'
          ? rawPreset
          : 'balanced';
      const isOff = preset === 'off';
      const nextSettings: AutotuneSettings = {
        ...current.autotune_settings,
        ...(typeof payload.autotune_settings === 'object' && payload.autotune_settings
          ? (payload.autotune_settings as Partial<AutotuneSettings>)
          : {}),
        enabled: !isOff,
        preset,
        key: typeof payload.key === 'string' ? payload.key : current.autotune_settings.key,
        scale: typeof payload.scale === 'string' ? payload.scale : current.autotune_settings.scale,
        retune_speed_ms:
          typeof payload.retune_speed_ms === 'number'
            ? Math.max(0, Math.min(200, payload.retune_speed_ms))
            : current.autotune_settings.retune_speed_ms,
        humanize:
          typeof payload.humanize === 'number'
            ? Math.max(0, Math.min(1, payload.humanize))
            : current.autotune_settings.humanize,
        mix_percent: isOff
          ? 0
          : typeof payload.mix_percent === 'number'
            ? Math.max(0, Math.min(100, payload.mix_percent))
            : current.autotune_settings.mix_percent || 85,
        auto_follow_project_key:
          typeof payload.auto_follow_project_key === 'boolean'
            ? payload.auto_follow_project_key
            : current.autotune_settings.auto_follow_project_key,
      };
      const nextState = mutateWithUndo((prev) => ({
        ...prev,
        autotune_settings: nextSettings,
        ...(isOff ? { audio_assets: { ...prev.audio_assets, tuned_vocal_ref: null } } : {}),
      }));
      const saved = await saveNow(true, nextState, collabCodeFromUrl);
      const res = await autotuneAudio({
        project_id: saved.project_id,
        autotune_settings: nextSettings,
      });
      const updated = updateProject((prev) => ({
        ...prev,
        autotune_settings: nextSettings,
        audio_assets: { ...prev.audio_assets, tuned_vocal_ref: isOff ? null : res.tuned_vocal_ref },
      }));
      await engine.syncFromProject(updated, isOff ? undefined : { forceSlots: ['autotune'] });
      engine.setABMode(isOff ? 'dry' : 'autotune');
      setStudioNotice(`Đã áp dụng đề xuất Copilot: ${act.label}`);
      return { notice: `Đã áp dụng Auto-Tune (${preset}).`, revertable: true };
    }
    if (act.action === 'rearrange_chords' || Array.isArray(payload.chords)) {
      let nextChords: ChordEvent[] = current.song_structure.chords;
      const totalBars = Math.max(4, current.song_structure.total_bars || 8);
      const beatsPerChord = getBeatsPerBar(current.analysis.time_signature);
      if (Array.isArray(payload.chords) && payload.chords.length > 0) {
        if (typeof payload.chords[0] === 'string') {
          const syms = payload.chords as string[];
          nextChords = Array.from({ length: totalBars }, (_, barIdx) => ({
            bar: barIdx + 1,
            beat: 1,
            symbol: syms[barIdx % syms.length],
            duration_beats: beatsPerChord,
          }));
        } else {
          nextChords = payload.chords as ChordEvent[];
        }
      } else {
        const rootIdx = Math.max(0, KEYS.indexOf(current.analysis.detected_key));
        const prog = [
          `${KEYS[(rootIdx + 9) % 12]}m`,
          KEYS[(rootIdx + 5) % 12],
          KEYS[rootIdx],
          KEYS[(rootIdx + 7) % 12],
        ];
        nextChords = Array.from({ length: totalBars }, (_, barIdx) => ({
          bar: barIdx + 1,
          beat: 1,
          symbol: prog[barIdx % prog.length],
          duration_beats: beatsPerChord,
        }));
      }
      const nextState = mutateWithUndo((prev) => ({
        ...prev,
        song_structure: { ...prev.song_structure, chords: nextChords },
      }));
      setChordsDirty(true);
      await saveNow(true, nextState);
      setStudioNotice(`Đã cập nhật hợp âm theo Copilot (${act.label}). Đang đồng bộ hòa âm...`);
      const ok = await handleRearrangeChords();
      if (!ok) {
        throw new Error(lastApiErrorRef.current || 'Không thể đồng bộ hợp âm.');
      }
      return { notice: 'Đã đổi hợp âm & đồng bộ track đệm.', revertable: true };
    }

    if (act.action === 'update_config') {
      const nextState = mutateWithUndo((prev) => {
        const nextConfig = { ...prev.config };
        const nextAnalysis = { ...prev.analysis };
        let nextAutotune = prev.autotune_settings;

        if (typeof payload.motif_position === 'string') {
          nextConfig.motif_position = payload.motif_position as MotifPosition;
        }
        if (typeof payload.output_mode === 'string') {
          nextConfig.output_mode = payload.output_mode as OutputMode;
        }
        if (typeof payload.melody_mode === 'string') {
          nextConfig.melody_mode = payload.melody_mode as MelodyMode;
        }
        if (typeof payload.structure_preset === 'string') {
          nextConfig.structure_preset = payload.structure_preset as StructurePreset;
        }
        if (typeof payload.genre === 'string') nextConfig.genre = payload.genre;
        if (typeof payload.mood === 'string') nextConfig.mood = payload.mood;
        const nextTitle =
          typeof payload.title === 'string' && payload.title.trim()
            ? payload.title.trim()
            : prev.title;
        if (typeof payload.title === 'string' && payload.title.trim()) {
          nextConfig.title = payload.title.trim();
        }

        if (typeof payload.bpm === 'number' && Number.isFinite(payload.bpm)) {
          const clampedBpm = Math.max(40, Math.min(220, Math.round(payload.bpm)));
          nextAnalysis.bpm = clampedBpm;
          nextAnalysis.bpm_locked = true;
          engine.setBpm(clampedBpm);
        }
        if (typeof payload.key === 'string') {
          nextAnalysis.detected_key = payload.key;
          nextAnalysis.key_locked = true;
          if (nextAutotune.auto_follow_project_key) {
            nextAutotune = { ...nextAutotune, key: payload.key };
          }
        }
        if (typeof payload.scale === 'string') {
          nextAnalysis.detected_scale = payload.scale;
          nextAnalysis.key_locked = true;
          if (nextAutotune.auto_follow_project_key) {
            nextAutotune = { ...nextAutotune, scale: payload.scale };
          }
        }

        return {
          ...prev,
          title: nextTitle,
          config: nextConfig,
          analysis: nextAnalysis,
          autotune_settings: nextAutotune,
        };
      });

      await saveNow(true, nextState);
      setStudioNotice(`Đã áp dụng đề xuất Copilot: ${act.label}`);
      return { notice: `Đã áp dụng: ${act.label}`, revertable: true };
    }

    throw new Error(`Hành động không được hỗ trợ trên Studio: ${act.action}`);
  };

  const coachExecutorRef = useRef(handleExecuteStudioCoachAction);
  coachExecutorRef.current = handleExecuteStudioCoachAction;

  useEffect(() => {
    registerCoachExecutor((act) => coachExecutorRef.current(act));
    return () => registerCoachExecutor(null);
  }, [registerCoachExecutor]);

  const handleAutoTrimVocal = async (): Promise<boolean> => {
    lastApiErrorRef.current = null;
    const lockMsg = getTrackLockReason('vocal');
    if (lockMsg) {
      lastApiErrorRef.current = lockMsg;
      setStudioNotice(lockMsg);
      return false;
    }
    setAutoTrimBusy(true);
    setStudioNotice('AI đang phân tích khoảng lặng & căn nhịp Vocal...');
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) {
        return false;
      }
      const res = await autoTrimVocal(targetPid);
      if (latestProjectRef.current.project_id !== targetPid) {
        return false;
      }
      pushUndoSnapshot(saved);
      loadProjectIntoSession(res.project_state, { dirty: false });
      await engine.syncFromProject(res.project_state);
      setStudioNotice(
        res.summary || 'Đã chạy AI Auto-Trim Vocal và cập nhật trim/offset trên timeline.'
      );
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Lỗi chạy AI Auto-Trim Vocal.';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    } finally {
      setAutoTrimBusy(false);
    }
  };

  const handleAutoMix = async (): Promise<boolean> => {
    lastApiErrorRef.current = null;
    setAutoMixBusy(true);
    setStudioNotice('AI đang cân bằng Gain, Pan và Master Limiter (-1.0 dBFS)...');
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) {
        return false;
      }
      const res = await autoMixProject(targetPid);
      if (latestProjectRef.current.project_id !== targetPid) {
        return false;
      }
      pushUndoSnapshot(saved);
      loadProjectIntoSession(res.project_state, { dirty: false });
      await engine.syncFromProject(res.project_state);
      const detail =
        res.summary ||
        (res.mix_notes && res.mix_notes.length > 0 ? res.mix_notes.join(' • ') : null) ||
        'Đã hoàn tất AI Auto-Mix & Master Limiter (-1.0 dBFS).';
      setStudioNotice(detail);
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Lỗi chạy AI Auto-Mix.';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    } finally {
      setAutoMixBusy(false);
    }
  };

  const handleSeparateStems = async (sourceRef?: string): Promise<boolean> => {
    lastApiErrorRef.current = null;
    const vocalLock = getTrackLockReason('vocal');
    if (vocalLock) {
      lastApiErrorRef.current = vocalLock;
      setStudioNotice(vocalLock);
      return false;
    }
    const textureLock = getTrackLockReason('texture');
    if (textureLock) {
      lastApiErrorRef.current = textureLock;
      setStudioNotice(textureLock);
      return false;
    }
    setStemsBusy(true);
    setStudioNotice('AI DSP đang tách riêng Stem Vocal & Beat/Texture...');
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) {
        return false;
      }
      const res = await separateStems(targetPid, sourceRef);
      if (latestProjectRef.current.project_id !== targetPid) {
        return false;
      }
      pushUndoSnapshot(saved);
      engine.invalidateSlots(['vocal', 'texture']);
      loadProjectIntoSession(res.project_state, { dirty: false });
      await engine.syncFromProject(res.project_state);
      setStudioNotice(res.summary || 'Đã tách riêng 2 Stems (Vocal + Beat/Texture).');
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Không thể tách Stem từ audio dự án.';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    } finally {
      setStemsBusy(false);
    }
  };

  const handleStartSyncedOverdub = async (explicitStartBar?: number) => {
    if (stopOrCancelActiveOverdub()) {
      return;
    }
    const lockMsg = getTrackLockReason('vocal');
    if (lockMsg) {
      setStudioNotice(lockMsg);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setStudioNotice('Trình duyệt không hỗ trợ Microphone cho Overdub.');
      return;
    }
    let stream: MediaStream | null = null;
    try {
      overdubCancelledRef.current = false;
      overdubStartingRef.current = true;
      const targetPid = latestProjectRef.current.project_id;
      const anchorBar =
        explicitStartBar !== undefined
          ? Math.max(1, explicitStartBar)
          : overdubAnchorMode === 'loop'
            ? Math.max(1, loopStartBar)
            : overdubAnchorMode === 'playhead'
              ? Math.max(1, currentBarNow)
              : 1;
      const bpm = Math.max(40, Math.min(220, latestProjectRef.current.analysis.bpm || 100));
      const anchorSec = ((anchorBar - 1) * beatsPerBarNow * 60) / bpm;

      const audioConstraint: MediaTrackConstraints | boolean = selectedMicId
        ? {
          deviceId: { exact: selectedMicId },
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
        }
        : {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
        };

      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) {
        stream.getTracks().forEach((t) => t.stop());
        overdubStartingRef.current = false;
        return;
      }
      if (countInBars > 0) {
        setStudioNotice(`Đếm nhịp ${countInBars} bar trước khi thu tại Bar ${anchorBar}...`);
        const completed = await engine.playCountIn(
          bpm,
          beatsPerBarNow,
          countInBars,
          (left) => setCountInBeatLeft(left),
          () => overdubCancelledRef.current
        );
        setCountInBeatLeft(null);
        if (!completed || overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) {
          stream.getTracks().forEach((t) => t.stop());
          overdubStartingRef.current = false;
          return;
        }
      }

      const autoLatency = engine.getEstimatedOutputLatencyMs();
      const compensatedOffsetMs = Math.max(
        -2000,
        Math.min(2000, Math.round((overdubOffsetMs - autoLatency) * 10) / 10)
      );

      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        stream?.getTracks().forEach((t) => t.stop());
        if (overdubRecorderRef.current === recorder) {
          overdubRecorderRef.current = null;
        }
        setIsOverdubbing(false);
        engine.pause();
        if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 256) return;
        let wavBlob: Blob;
        try {
          wavBlob = await encodeBlobToWav(blob);
        } catch {
          if (!overdubCancelledRef.current && latestProjectRef.current.project_id === targetPid) {
            setStudioNotice('Không thể giải mã audio từ Micro (WAV encode failed).');
          }
          return;
        }
        if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
        setStudioNotice(`Đang đồng bộ Overdub tại Bar ${anchorBar} (${compensatedOffsetMs}ms) & chạy Fit Check...`);
        try {
          const saved = await saveNow(true, undefined, collabCodeFromUrl);
          const commitPid = saved.project_id;
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
          const upRes = await uploadTrackClip(
            commitPid,
            wavBlob,
            'vocal',
            anchorBar,
            compensatedOffsetMs
          );
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
          if (upRes.audio_ref) {
            await saveAudioBlob(commitPid, upRes.audio_ref, wavBlob);
            await engine.loadAudioFromBlob(upRes.audio_ref, wavBlob);
          }
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
          const synced = {
            ...upRes.project_state,
            tracks: {
              ...upRes.project_state.tracks,
              vocal: upRes.project_state.tracks.vocal
                ? { ...upRes.project_state.tracks.vocal, mute: false }
                : upRes.project_state.tracks.vocal,
            },
          };
          pushUndoSnapshot(saved);
          loadProjectIntoSession(synced, { dirty: false });
          await engine.syncFromProject(synced);
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
          setLastOverdubClipId(upRes.clip.id);
          try {
            const fitRes = await overdubFitCheck(commitPid, wavBlob);
            if (overdubCancelledRef.current || latestProjectRef.current.project_id !== commitPid) return;
            setLatestFitCheck(fitRes);
            setCopilotOpen(true);
          } catch {
            // Optional AI fit check if backend LLM unavailable
          }
          setStudioNotice(`Đã thu xong tại Bar ${anchorBar} (${compensatedOffsetMs}ms sync) và gắn lên track Vocal.`);
        } catch {
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
          const localClipId = `clip_overdub_${Date.now()}`;
          const localSource = `idb://overdub/${localClipId}`;
          const current = latestProjectRef.current;
          await saveAudioBlob(current.project_id, localSource, wavBlob);
          await engine.loadAudioFromBlob(localSource, wavBlob);
          if (overdubCancelledRef.current || latestProjectRef.current.project_id !== targetPid) return;
          const nextClip: AudioClip = {
            id: localClipId,
            source: localSource,
            start_bar: anchorBar,
            trim_start_sec: 0,
            fade_in_ms: 15,
            fade_out_ms: 15,
            offset_ms: compensatedOffsetMs,
          };
          mutateWithUndo((prev) => ({
            ...prev,
            tracks: {
              ...prev.tracks,
              vocal: {
                ...prev.tracks.vocal,
                mute: false,
                clips: [...(prev.tracks.vocal?.clips || []), nextClip],
              },
            },
          }));
          setLastOverdubClipId(localClipId);
          setStudioNotice(`Backend offline — đã lưu Overdub Bar ${anchorBar} cục bộ (IndexedDB).`);
        }
      };

      overdubRecorderRef.current = recorder;
      recorder.start();
      overdubStartingRef.current = false;
      engine.seek(anchorSec);
      engine.play(anchorSec);
      setIsOverdubbing(true);
      setStudioNotice(`Đang thu Overdub từ Bar ${anchorBar} (bù trễ ${compensatedOffsetMs}ms)...`);
    } catch {
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      overdubStartingRef.current = false;
      overdubRecorderRef.current = null;
      setIsOverdubbing(false);
      setCountInBeatLeft(null);
      setStudioNotice('Không thể truy cập Microphone.');
    }
  };

  const handleUploadVocalClip = async (file: File, explicitStartBar?: number) => {
    const lockMsg = getTrackLockReason('vocal');
    if (lockMsg) {
      setStudioNotice(lockMsg);
      return;
    }
    setClipUploadBusy(true);
    const startBar = Math.max(1, explicitStartBar ?? currentBarNow);
    const offsetMs = Math.round(overdubOffsetMs * 10) / 10;
    setStudioNotice(`Đang tải vocal "${file.name}" lên track Vocal tại Bar ${startBar}...`);
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) return;
      const res = await uploadTrackClip(targetPid, file, 'vocal', startBar, offsetMs);
      if (latestProjectRef.current.project_id !== targetPid) return;
      if (res.audio_ref) {
        await saveAudioBlob(targetPid, res.audio_ref, file);
        await engine.loadAudioFromBlob(res.audio_ref, file);
      }
      if (latestProjectRef.current.project_id !== targetPid) return;
      const unmutedState: ProjectState = {
        ...res.project_state,
        tracks: {
          ...res.project_state.tracks,
          vocal: res.project_state.tracks.vocal
            ? { ...res.project_state.tracks.vocal, mute: false }
            : res.project_state.tracks.vocal,
        },
      };
      pushUndoSnapshot(saved);
      loadProjectIntoSession(unmutedState, { dirty: false });
      await engine.syncFromProject(unmutedState);
      setLastOverdubClipId(res.clip.id);
      setStudioNotice(`Đã gắn vocal "${file.name}" vào Bar ${startBar} (${offsetMs}ms).`);
    } catch (err) {
      setStudioNotice(err instanceof ApiError ? err.detail : 'Lỗi import file vocal ngoài.');
    } finally {
      setClipUploadBusy(false);
    }
  };

  const handleSynthesizeAiVocal = async (text: string, startBar: number, voice?: string) => {
    if (!text.trim()) return;
    const lockMsg = getTrackLockReason('vocal');
    if (lockMsg) {
      setStudioNotice(lockMsg);
      return;
    }
    setAiSynthBusy(true);
    setStudioNotice(`Gemini AI đang hát thử (${voice || selectedAiVoice}) cho Bar ${startBar}...`);
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) return;
      const res = await synthesizeStudioVocal({
        project_id: targetPid,
        text: text.trim(),
        start_bar: Math.max(1, startBar),
        voice: voice || selectedAiVoice,
      });
      if (latestProjectRef.current.project_id !== targetPid) return;
      const unmutedState: ProjectState = {
        ...res.project_state,
        tracks: {
          ...res.project_state.tracks,
          vocal: res.project_state.tracks.vocal
            ? { ...res.project_state.tracks.vocal, mute: false }
            : res.project_state.tracks.vocal,
        },
      };
      pushUndoSnapshot(saved);
      loadProjectIntoSession(unmutedState, { dirty: false });
      await engine.syncFromProject(unmutedState);
      setLastOverdubClipId(res.clip.id);
      const bpm = Math.max(40, Math.min(220, unmutedState.analysis.bpm || 100));
      const sec = ((Math.max(1, startBar) - 1) * beatsPerBarNow * 60) / bpm;
      engine.seek(sec);
      engine.play(sec);
      setStudioNotice(`Đã tạo giọng AI (${voice || selectedAiVoice}) tại Bar ${startBar} trên track Vocal.`);
    } catch (err) {
      setStudioNotice(
        err instanceof ApiError ? err.detail : 'Không thể tạo giọng AI (kiểm tra GEMINI_API_KEY).'
      );
    } finally {
      setAiSynthBusy(false);
    }
  };

  const handleSeekAndPlaySection = (startBar: number) => {
    const bpm = Math.max(40, Math.min(220, latestProjectRef.current.analysis.bpm || 100));
    const sec = ((Math.max(1, startBar) - 1) * beatsPerBarNow * 60) / bpm;
    engine.seek(sec);
    engine.play(sec);
  };

  const handleUploadTextureClip = async (file: File) => {
    const lockMsg = getTrackLockReason('texture');
    if (lockMsg) {
      setStudioNotice(lockMsg);
      return;
    }
    setClipUploadBusy(true);
    setStudioNotice(`Đang import audio sample "${file.name}" vào track Texture...`);
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const targetPid = saved.project_id;
      if (latestProjectRef.current.project_id !== targetPid) return;
      const res = await uploadTrackClip(targetPid, file, 'texture');
      if (latestProjectRef.current.project_id !== targetPid) return;
      if (res.audio_ref) {
        await saveAudioBlob(targetPid, res.audio_ref, file);
        await engine.loadAudioFromBlob(res.audio_ref, file);
      }
      if (latestProjectRef.current.project_id !== targetPid) return;
      pushUndoSnapshot(saved);
      loadProjectIntoSession(res.project_state, { dirty: false });
      await engine.syncFromProject(res.project_state);
      setStudioNotice(`Đã import sample "${file.name}" vào track Texture.`);
    } catch (err) {
      setStudioNotice(err instanceof ApiError ? err.detail : 'Lỗi import audio sample.');
    } finally {
      setClipUploadBusy(false);
    }
  };

  const getClipDurationSec = useCallback(
    (clip: AudioClip, trackId: string): number => {
      const bufDur = engine.getClipBufferDuration(clip, trackId);
      const fallbackDur = project.analysis.duration_sec || transport.durationSec || 8;
      const sourceEnd = clip.trim_end_sec ?? bufDur ?? fallbackDur;
      return Math.max(0.1, sourceEnd - (clip.trim_start_sec || 0));
    },
    [engine, project.analysis.duration_sec, transport.durationSec]
  );

  const handleSaveAimusic = async (): Promise<boolean> => {
    if (exportBusy) return false;
    lastApiErrorRef.current = null;
    setExportBusy(true);
    setStudioNotice('Đang đóng gói project (.aimusic)...');
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const blob = await exportAimusic(saved.project_id);
      const safeName = (saved.title || saved.project_id).replace(/[^a-zA-Z0-9_-]/g, '_');
      triggerBlobDownload(blob, `${safeName}.aimusic`);
      await markDraftSaved(saved.project_id);
      setStudioNotice(`Đã lưu ${safeName}.aimusic`);
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Lỗi lưu file .aimusic';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    } finally {
      setExportBusy(false);
    }
  };

  const handleExport = async (
    kind: 'wav' | 'mp3' | 'flac' | 'stems' | 'midi',
    bitrate: '192k' | '320k' = '320k'
  ): Promise<boolean> => {
    if (exportBusy) return false;
    lastApiErrorRef.current = null;
    setExportMenuOpen(false);
    if (allTracksMuted) {
      const msg = 'Cảnh báo: Tất cả các track đang bị Mute. Hãy bỏ Mute ít nhất 1 track trước khi Export!';
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    }
    setExportBusy(true);
    setStudioNotice(`Đang xuất file ${kind.toUpperCase()}...`);
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const safeName = (saved.title || saved.project_id).replace(/[^a-zA-Z0-9_-]/g, '_');
      if (kind === 'midi') {
        const blob = await exportMidi(saved.project_id);
        triggerBlobDownload(blob, `${safeName}.mid`);
      } else {
        const blob = await exportAudio(
          saved.project_id,
          kind,
          saved.mastering.auto_mix_enabled,
          'ai_mix',
          bitrate,
          {
            title: saved.title,
            artist: authenticated ? user.display_name : 'AI Music Studio',
            genre: saved.config.genre,
            target_lufs: saved.mastering.target_lufs,
          }
        );
        const ext = kind === 'stems' ? 'zip' : kind;
        triggerBlobDownload(blob, `${safeName}.${ext}`);
        void refreshAuth();
      }
      setStudioNotice(
        kind === 'mp3'
          ? `Đã xuất file MP3 (${bitrate === '192k' ? '192kbps' : '320kbps'}) kèm ID3 tags.`
          : kind === 'flac'
            ? `Đã xuất file Master Lossless FLAC (${saved.mastering.target_lufs} LUFS).`
            : `Đã xuất file ${kind.toUpperCase()} thành công.`
      );
      return true;
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : `Lỗi xuất ${kind.toUpperCase()}.`;
      lastApiErrorRef.current = msg;
      setStudioNotice(msg);
      return false;
    } finally {
      setExportBusy(false);
    }
  };

  const handlePublishDemo = async () => {
    const current = latestProjectRef.current;
    setPublishError(null);
    if (!isRoomOwner) {
      setPublishError('Chỉ chủ sở hữu Project mới có quyền xuất bản Demo.');
      return;
    }
    if (allTracksMuted) {
      const msg = 'Cảnh báo: Bỏ Mute ít nhất 1 track trước khi xuất bản Demo!';
      setPublishError(msg);
      setStudioNotice(msg);
      return;
    }
    setPublishBusy(true);
    try {
      const saved = await saveNow(true, undefined, collabCodeFromUrl);
      const res = await publishProject(saved.project_id, {
        format: publishFormat,
        bitrate: '320k',
        title: saved.title || saved.project_id,
        artist: publishArtist.trim() || (authenticated ? user.display_name : 'AI Music Studio'),
        genre: saved.config.genre,
        apply_mastering: saved.mastering.auto_mix_enabled,
        target_lufs: saved.mastering.target_lufs,
      });
      const nextPublished: ProjectState = res.project_state ?? {
        ...saved,
        visibility: 'public',
        share_slug: res.share_slug,
        published_at: res.published_at,
      };
      loadProjectIntoSession(nextPublished, { dirty: false });
      setStudioNotice(`Đã xuất bản Demo công khai: /share/${res.share_slug}`);
      void refreshAuth();
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Không thể xuất bản Demo công khai.';
      setPublishError(msg);
      setStudioNotice(msg);
    } finally {
      setPublishBusy(false);
    }
  };

  const handleUnpublishDemo = async () => {
    const current = latestProjectRef.current;
    setPublishError(null);
    setPublishBusy(true);
    try {
      await unpublishProject(current.project_id);
      loadProjectIntoSession(
        {
          ...current,
          visibility: 'private',
          share_slug: null,
          published_at: null,
        },
        { dirty: false }
      );
      setPublishModalOpen(false);
      setStudioNotice('Đã thu hồi liên kết Demo công khai.');
    } catch (err) {
      const msg = err instanceof ApiError ? err.detail : 'Lỗi thu hồi liên kết chia sẻ.';
      setPublishError(msg);
      setStudioNotice(msg);
    } finally {
      setPublishBusy(false);
    }
  };

  const trackKeys: Array<'vocal' | 'texture' | 'drums' | 'bass' | 'harmony' | 'lead'> = useMemo(() => {
    const base: Array<'vocal' | 'texture' | 'drums' | 'bass' | 'harmony' | 'lead'> = ['vocal'];
    if (project.tracks.texture) base.push('texture');
    base.push('drums', 'bass', 'harmony', 'lead');
    return base;
  }, [project.tracks.texture]);

  // Determine active Karaoke lyric line index based on currentBar
  const activeLyricIdx = useMemo(() => {
    const lines = project.lyrics.lines;
    if (!lines.length) return -1;
    let bestIdx = -1;
    let bestBar = -Infinity;
    lines.forEach((line, idx) => {
      if (line.bar <= currentBar && line.bar >= bestBar) {
        bestBar = line.bar;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }, [project.lyrics.lines, currentBar]);

  const masterSegments = dbToSegmentCount(transport.masterPeakDb, 10);
  const inspectedTrack = project.tracks[inspectedTrackId] ?? project.tracks.vocal;

  const startResizeDock = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = dockHeightPx;
    const handleMove = (ev: PointerEvent) => {
      const delta = startY - ev.clientY;
      setDockHeightPx(Math.max(185, Math.min(480, startHeight + delta)));
      setDockOpen(true);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const applyChordProgressionPreset = (symbols: string[], label: string) => {
    const bars = Math.max(4, project.song_structure.total_bars || 8);
    const nextChords: ChordEvent[] = Array.from({ length: bars }, (_, idx) => ({
      bar: idx + 1,
      beat: 1,
      symbol: symbols[idx % symbols.length],
      duration_beats: beatsPerBar,
    }));
    const bassNotes = generateBassFromChords(nextChords, bars, beatsPerBar);
    const harmNotes = generateHarmonyFromChords(nextChords, bars, beatsPerBar);
    mutateWithUndo((prev) => {
      const updateTrackNotes = (
        existing: ProjectState['tracks']['bass'] | undefined,
        notes: typeof bassNotes,
        fallback: { volume: number; pan: number; instrument: string }
      ) =>
        existing
          ? { ...existing, notes }
          : {
            type: 'midi' as const,
            locked: false,
            mute: false,
            solo: false,
            volume: fallback.volume,
            pan: fallback.pan,
            low_db: 0,
            mid_db: 0,
            high_db: 0,
            reverb_send: 0,
            delay_send: 0,
            instrument: fallback.instrument,
            notes,
          };

      const bassLocked = Boolean(getTrackLockReason('bass'));
      const harmLocked = Boolean(getTrackLockReason('harmony'));
      return {
        ...prev,
        song_structure: { ...prev.song_structure, chords: nextChords },
        tracks: {
          ...prev.tracks,
          bass: bassLocked
            ? prev.tracks.bass
            : updateTrackNotes(prev.tracks.bass, bassNotes, {
              volume: 0.85,
              pan: 0,
              instrument: 'finger_bass',
            }),
          harmony: harmLocked
            ? prev.tracks.harmony
            : updateTrackNotes(prev.tracks.harmony, harmNotes, {
              volume: 0.8,
              pan: -0.1,
              instrument: 'grand_piano',
            }),
        },
      };
    });
    setStudioNotice(`Đã nạp vòng hợp âm ${label} và cập nhật Bass / Harmony.`);
  };

  const handleApplyTotalBars = (bars: number) => {
    const nextBars = Math.max(4, Math.min(256, Math.round(bars)));
    mutateWithUndo((prev) => {
      const existingChords = prev.song_structure.chords;
      const expandedChords: ChordEvent[] = Array.from({ length: nextBars }, (_, i) => {
        const found = existingChords.find((c) => c.bar === i + 1);
        if (found) return found;
        const fallback = existingChords[i % Math.max(1, existingChords.length)];
        return {
          bar: i + 1,
          beat: 1,
          symbol: fallback?.symbol || 'C',
          duration_beats: beatsPerBar,
        };
      });
      return {
        ...prev,
        song_structure: {
          ...prev.song_structure,
          total_bars: nextBars,
          chords: expandedChords,
        },
      };
    });
    const nextLoopStart = Math.min(loopStartBar, nextBars);
    if (nextLoopStart !== loopStartBar) setLoopStartBar(nextLoopStart);
    setLoopEndBar(nextBars + 1);
    engine.setLoopRegionBars(nextLoopStart, nextBars + 1);
    setStudioNotice(`Đã đổi độ dài Arrangement thành ${nextBars} Bars.`);
  };

  return (
    <div className="flex h-full min-w-0 flex-col gap-1 overflow-hidden">
      {/* 1. PRO HARDWARE TOP TRANSPORT BAR (Single-row clean workstation bar) */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-white/10 bg-[#181b22] px-2 py-1">
        {/* Left: Mobile Home + Browser Toggle + Session Title + Transport Cluster + LCD + Edit Tools */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <Link
            to="/"
            title="Về Project Hub"
            aria-label="Về Project Hub"
            className="inline-flex min-h-[28px] items-center gap-1 rounded border border-white/10 bg-[#111317] px-2 py-1 text-[11px] font-semibold text-slate-300 hover:bg-white/10 sm:hidden"
          >
            <span>Hub</span>
          </Link>
          <button
            type="button"
            onClick={() => setBrowserOpen((o) => !o)}
            title="Ẩn/Hiện DAW Browser & Inspector"
            aria-label="Ẩn/Hiện DAW Browser"
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition ${browserOpen
              ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
              : 'border-white/10 bg-[#111317] text-slate-300 hover:bg-white/10'
              }`}
          >
            <FolderTree className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Browser</span>
          </button>

          <div className="flex items-center gap-1">
            <input
              id="studio-project-title"
              name="projectTitle"
              aria-label="Tên bài hát"
              value={project.title || ''}
              onChange={(e) =>
                updateProject((p) => ({
                  ...p,
                  title: e.target.value,
                  config: { ...p.config, title: e.target.value },
                }))
              }
              onBlur={() => {
                if (!(project.title || '').trim()) {
                  updateProject((p) => ({
                    ...p,
                    title: 'Untitled Session',
                    config: { ...p.config, title: 'Untitled Session' },
                  }));
                }
              }}
              className="w-24 truncate rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-bold text-white hover:border-white/15 focus:border-amber-400 focus:bg-[#0b0d11] focus:outline-none sm:w-28 xl:w-36"
            />
            <button
              type="button"
              data-testid="autosave-badge"
              onClick={() => void handleManualSave()}
              title="Lưu & đồng bộ dự án (Ctrl+S)"
              className={`rounded px-1.5 py-0.5 text-[10px] font-bold transition ${autoSaveStatus === 'saving'
                ? 'bg-amber-500/20 text-amber-300'
                : autoSaveStatus === 'error'
                  ? 'bg-rose-500/20 text-rose-300'
                  : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                }`}
            >
              {autoSaveStatus === 'saving' ? 'Saving...' : autoSaveStatus === 'error' ? 'Error' : 'Saved'}
            </button>
          </div>

          {/* Hardware Transport Buttons */}
          <div className="flex items-center gap-0.5 rounded border border-white/10 bg-[#0d0f13] p-0.5">
            <button
              type="button"
              onClick={() => engine.seekToBar(1)}
              title="Về đầu bài (Bar 1)"
              aria-label="Về đầu bài"
              className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => (transport.isPlaying ? engine.pause() : engine.play())}
              aria-label={transport.isPlaying ? 'Pause' : 'Play'}
              title="Play / Pause (Space)"
              className={`flex h-6 w-7 items-center justify-center rounded transition ${transport.isPlaying
                ? 'bg-emerald-500 text-slate-950'
                : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                }`}
            >
              {transport.isPlaying ? (
                <Pause className="h-3.5 w-3.5 fill-current" />
              ) : (
                <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
              )}
            </button>
            <button
              type="button"
              onClick={() => engine.stop()}
              aria-label="Stop"
              title="Stop"
              className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <Square className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleStartOverdub()}
              aria-label={isOverdubbing ? 'REC - Dừng thu Mic' : 'Rec - Thu âm Mic Overdub'}
              title={isOverdubbing ? 'Dừng thu Mic' : 'Record Mic Overdub'}
              className={`flex items-center gap-1 rounded px-1.5 py-1 text-[10px] font-bold transition ${isOverdubbing
                ? 'animate-pulse bg-rose-600 text-white'
                : 'text-rose-400 hover:bg-rose-500/20'
                }`}
            >
              <Circle className="h-2.5 w-2.5 fill-current" />
              <span className="hidden xl:inline">{isOverdubbing ? 'REC' : 'Rec'}</span>
            </button>
            <button
              type="button"
              onClick={() => engine.setLoop(!transport.loopEnabled)}
              title="Loop Region"
              aria-label="Bật/Tắt lặp vùng"
              className={`rounded p-1 transition ${transport.loopEnabled
                ? 'bg-amber-500/25 text-amber-300'
                : 'text-slate-400 hover:bg-white/10 hover:text-white'
                }`}
            >
              <Repeat className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => engine.setMetronomeEnabled(!transport.metronomeEnabled)}
              title="Metronome Click (Đếm nhịp - phím M)"
              aria-label="CLICK - Bật/Tắt Metronome"
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold transition ${transport.metronomeEnabled
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-400 hover:bg-white/10 hover:text-white'
                }`}
            >
              CLICK
            </button>
          </div>

          {/* Center LCD Display */}
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded border border-white/10 bg-[#090b0e] px-2 py-0.5 font-mono text-[11px] shadow-inner">
            <span className="font-bold tabular-nums text-amber-300">
              {String(currentBar).padStart(3, '0')}:{currentBeat}
            </span>
            <span className="text-slate-700">|</span>
            <span className="hidden tabular-nums text-slate-200 sm:inline">
              {formatTimeMMSS(transport.currentTimeSec)}
            </span>
            <span className="hidden text-slate-700 sm:inline">|</span>

            <label htmlFor="studio-bpm-input" className="flex items-center gap-1">
              <span className="text-[10px] text-slate-400">BPM</span>
              <input
                id="studio-bpm-input"
                name="studioBpm"
                type="number"
                min={40}
                max={220}
                value={bpmDraft ?? String(project.analysis.bpm)}
                onChange={(e) => {
                  const raw = e.target.value;
                  setBpmDraft(raw);
                  const num = Number(raw);
                  if (raw.trim() !== '' && Number.isFinite(num) && num >= 40 && num <= 220) {
                    const rounded = Math.round(num);
                    mutateWithUndo((p) => ({
                      ...p,
                      analysis: { ...p.analysis, bpm: rounded, bpm_locked: true },
                    }));
                    engine.setBpm(rounded);
                  }
                }}
                onBlur={() => {
                  if (bpmDraft !== null) {
                    const num = Number(bpmDraft);
                    const val =
                      bpmDraft.trim() !== '' && Number.isFinite(num)
                        ? Math.max(40, Math.min(220, Math.round(num)))
                        : project.analysis.bpm;
                    if (val !== project.analysis.bpm) {
                      mutateWithUndo((p) => ({
                        ...p,
                        analysis: { ...p.analysis, bpm: val, bpm_locked: true },
                      }));
                      engine.setBpm(val);
                    }
                    setBpmDraft(null);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                className="w-10 rounded bg-transparent font-bold tabular-nums text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              />
            </label>
            <span className="text-slate-700">|</span>

            <select
              id="studio-key-select"
              name="studioKey"
              aria-label="Project Key"
              value={project.analysis.detected_key}
              onChange={(e) => {
                const next = mutateWithUndo((p) => ({
                  ...p,
                  analysis: { ...p.analysis, detected_key: e.target.value, key_locked: true },
                  autotune_settings: p.autotune_settings.auto_follow_project_key
                    ? { ...p.autotune_settings, key: e.target.value }
                    : p.autotune_settings,
                }));
                scheduleAutoFollowRetune(next);
              }}
              className="rounded bg-transparent font-bold text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              {KEYS.map((k) => (
                <option key={k} value={k} className="bg-slate-900">
                  {k}
                </option>
              ))}
            </select>
            <select
              id="studio-scale-select"
              name="studioScale"
              aria-label="Project Scale"
              value={project.analysis.detected_scale}
              onChange={(e) => {
                const next = mutateWithUndo((p) => ({
                  ...p,
                  analysis: { ...p.analysis, detected_scale: e.target.value, key_locked: true },
                  autotune_settings: p.autotune_settings.auto_follow_project_key
                    ? { ...p.autotune_settings, scale: e.target.value }
                    : p.autotune_settings,
                }));
                scheduleAutoFollowRetune(next);
              }}
              className="rounded bg-transparent text-[11px] font-medium text-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              {SCALES.map((sc) => (
                <option key={sc} value={sc} className="bg-slate-900">
                  {sc}
                </option>
              ))}
            </select>
            <span className="text-slate-700">|</span>
            <select
              id="studio-timesig-select"
              name="studioTimeSignature"
              aria-label="Time Signature"
              value={project.analysis.time_signature || '4/4'}
              onChange={(e) =>
                mutateWithUndo((p) => ({
                  ...p,
                  analysis: { ...p.analysis, time_signature: e.target.value },
                }))
              }
              className="rounded bg-transparent text-[11px] font-bold text-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <option value="4/4" className="bg-slate-900">4/4</option>
              <option value="3/4" className="bg-slate-900">3/4</option>
              <option value="6/8" className="bg-slate-900">6/8</option>
            </select>

            <div className="hidden items-center gap-0.5 pl-1 2xl:flex" title={`Master ${transport.masterPeakDb.toFixed(1)} dBFS`}>
              {Array.from({ length: 10 }, (_, idx) => {
                const lit = idx < masterSegments;
                const color =
                  idx >= 8 ? 'bg-rose-500' : idx >= 6 ? 'bg-amber-400' : 'bg-emerald-400';
                return (
                  <span
                    key={idx}
                    className={`h-2.5 w-1 rounded-[1px] ${lit ? color : 'bg-white/10'}`}
                  />
                );
              })}
            </div>
          </div>

          {/* Undo / Redo + Edit Tools */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title="Undo (Ctrl+Z)"
              aria-label="Hoàn tác"
              className="rounded border border-white/10 bg-[#111317] p-1 text-slate-300 hover:bg-white/10 disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              title="Redo (Ctrl+Y)"
              aria-label="Làm lại"
              className="rounded border border-white/10 bg-[#111317] p-1 text-slate-300 hover:bg-white/10 disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-0.5 rounded border border-white/10 bg-[#111317] p-0.5">
            <button
              type="button"
              onClick={() => setTool('select')}
              title="Chọn & di chuyển (Phím V)"
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${tool === 'select' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
            >
              Select
            </button>
            <button
              type="button"
              onClick={() => setTool('split')}
              title="Dao cắt Audio Clip (Phím C)"
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${tool === 'split' ? 'bg-rose-500 text-white' : 'text-slate-400 hover:text-white'
                }`}
            >
              <Scissors className="h-3 w-3" />
              Split
            </button>
            <select
              id="studio-snap-select"
              name="snapGrid"
              aria-label="Lưới Snap Grid"
              value={snapGrid}
              onChange={(e) => setSnapGrid(e.target.value as '1/4' | '1/8' | '1/16')}
              className="bg-transparent px-1 text-[10px] font-medium text-slate-300 focus:outline-none"
            >
              <option value="1/4" className="bg-slate-900">1/4</option>
              <option value="1/8" className="bg-slate-900">1/8</option>
              <option value="1/16" className="bg-slate-900">1/16</option>
            </select>
          </div>
        </div>

        {/* Right Controls: Quick/Pro Switcher + Monitor A/B + Export (with .aimusic) + AI Coach */}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <div className="flex items-center rounded border border-white/10 bg-[#111317] p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => setStudioMode('quick')}
              title="Chế độ Quick View gọn nhẹ (Nghe nhanh, Đổi Genre/Mood, Regenerate)"
              className={`rounded px-1.5 py-0.5 font-semibold transition ${studioMode === 'quick' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
            >
              Quick
            </button>
            <button
              type="button"
              onClick={() => setStudioMode('pro')}
              title="Chế độ Studio Pro DAW (Multi-track, Piano Roll, Mixer)"
              className={`rounded px-1.5 py-0.5 font-semibold transition ${studioMode === 'pro' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
            >
              Pro DAW
            </button>
          </div>

          <div className="flex items-center rounded border border-white/10 bg-[#111317] p-0.5 text-[10px]">
            {(
              [
                { id: 'raw', label: 'Raw' },
                { id: 'dry', label: 'Dry' },
                { id: 'autotune', label: 'Tune' },
                { id: 'ai_mix', label: 'Mix' },
              ] as Array<{ id: VocalABMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => engine.setABMode(m.id)}
                title={`Chế độ nghe A/B: ${m.label}`}
                className={`rounded px-1.5 py-0.5 font-semibold transition ${transport.abMode === m.id ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((o) => !o)}
              className="flex items-center gap-1 rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-emerald-400"
            >
              <Download className="h-3 w-3" />
              <span>Export</span>
            </button>
            {exportMenuOpen && (
              <div className="absolute right-0 z-50 mt-1.5 w-52 max-w-[calc(100vw-1.5rem)] rounded-lg border border-white/15 bg-[#1b1e25] p-1.5 shadow-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    void handleSaveAimusic();
                  }}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs font-medium text-amber-200 hover:bg-white/10"
                >
                  <Save className="h-3.5 w-3.5 text-amber-400" /> Lưu Project (.aimusic)
                </button>
                <div className="my-1 h-px bg-white/10" />
                <button
                  type="button"
                  onClick={() => void handleExport('wav')}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10"
                >
                  <Music className="h-3.5 w-3.5 text-sky-400" /> WAV (44.1kHz)
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('mp3', '320k')}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10"
                >
                  <Music className="h-3.5 w-3.5 text-emerald-400" /> MP3 (320kbps · Studio)
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('mp3', '192k')}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10"
                >
                  <Music className="h-3.5 w-3.5 text-teal-400" /> MP3 (192kbps · Nhẹ)
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('flac')}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10"
                >
                  <Music className="h-3.5 w-3.5 text-fuchsia-400" /> FLAC (Lossless Master)
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('stems')}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10"
                >
                  <FileArchive className="h-3.5 w-3.5 text-amber-400" /> Stems (.zip)
                </button>
                <button
                  type="button"
                  onClick={() => void handleExport('midi')}
                  className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10"
                >
                  <Sliders className="h-3.5 w-3.5 text-violet-400" /> MIDI (.mid)
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              if (!publishArtist && authenticated) {
                setPublishArtist(user.display_name);
              }
              setPublishModalOpen(true);
            }}
            title="Xuất bản & Chia sẻ link Demo công khai"
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition ${project.visibility === 'public' && project.share_slug
              ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
              : 'border-white/15 bg-[#232730] text-slate-200 hover:border-amber-400/50 hover:text-amber-200'
              }`}
          >
            {project.visibility === 'public' && project.share_slug ? (
              <Radio className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Share2 className="h-3.5 w-3.5 text-amber-400" />
            )}
            <span className="hidden xl:inline">
              {project.visibility === 'public' && project.share_slug ? 'Đã Share' : 'Publish'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (collabOpen && collabDrawerTab === 'versions') {
                setCollabOpen(false);
              } else {
                setCollabDrawerTab('versions');
                setCollabOpen(true);
              }
            }}
            title="Lưu & Khôi phục Lịch sử Phiên bản (Checkpoints)"
            data-testid="studio-versions-btn"
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition ${collabOpen && collabDrawerTab === 'versions'
              ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
              : 'border-white/15 bg-[#232730] text-slate-300 hover:bg-white/10'
              }`}
          >
            <History className="h-3.5 w-3.5 text-emerald-400" />
            <span className="hidden xl:inline">
              {collab.versions.length > 0 ? `Versions (${collab.versions.length})` : 'Versions'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (collabOpen && collabDrawerTab !== 'versions') {
                setCollabOpen(false);
              } else {
                setCollabDrawerTab('collab');
                setCollabOpen(true);
              }
            }}
            title="Phòng cộng tác Realtime & Ghi chú Bar"
            data-testid="studio-collab-btn"
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition ${collabOpen || collab.wsConnected
              ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
              : 'border-white/15 bg-[#232730] text-slate-300 hover:bg-white/10'
              }`}
          >
            <Users className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">
              {collab.peers.length > 0 ? `Collab (${collab.peers.length})` : 'Collab'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setCopilotOpen((o) => !o)}
            title="Bật/Tắt AI Music Copilot"
            className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold transition ${copilotOpen
              ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
              : 'border-white/15 bg-[#232730] text-slate-300 hover:bg-white/10'
              }`}
          >
            <Bot className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">AI Coach</span>
          </button>

          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            title="Phím tắt Phòng thu (?)"
            aria-label="Phím tắt Phòng thu"
            className="hidden items-center justify-center rounded border border-white/15 bg-[#232730] p-1 text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200 sm:flex"
          >
            <Keyboard className="h-3.5 w-3.5" />
          </button>

          {authenticated ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                title={`Tài khoản Cloud: ${user.display_name}`}
                className="flex items-center gap-1 rounded border border-emerald-400/50 bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
              >
                <UserCheck className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">{user.display_name}</span>
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                title="Đăng xuất tài khoản Cloud"
                aria-label="Đăng xuất tài khoản Cloud"
                data-testid="studio-logout-btn"
                className="flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/20"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">Đăng xuất</span>
              </button>
            </div>
          ) : (
            <Link
              to={`/login?redirect=${encodeURIComponent(`/studio/${project.project_id}`)}`}
              title="Đăng nhập / Đăng ký tài khoản Cloud"
              data-testid="studio-login-link"
              className="flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/20"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Đăng nhập</span>
            </Link>
          )}
        </div>
      </div>

      {isForeignNonInvited && (
        <div
          data-testid="studio-foreign-remix-notice"
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-sky-500/35 bg-sky-500/10 px-3 py-1 text-xs text-sky-100"
        >
          <span>
            Đang xem dự án của tác giả khác — bấm Save hoặc chỉnh sửa &amp; lưu để tự động nhân bản thành bản sao của bạn.
          </span>
        </div>
      )}

      {studioNotice && (
        <div className="flex items-center justify-between rounded border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs text-amber-100">
          <span>{studioNotice}</span>
          <button
            type="button"
            aria-label="Đóng thông báo"
            onClick={() => setStudioNotice(null)}
            className="text-slate-400 hover:text-white"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2. QUICK MODE STREAMLINED VIEW OR 3-PANE PRO DAW WORKSTATION */}
      {studioMode === 'quick' ? (
        <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-400">Đang tải Quick Studio...</div>}>
          <QuickStudioView
            project={project}
            transport={transport}
            waveformPeaks={
              transport.abMode === 'ai_mix'
                ? engine.getWaveformPeaksForSlot('ai_mix', 96) ??
                  engine.getWaveformPeaksForSlot('dry', 96) ??
                  engine.getWaveformPeaksForSlot('raw', 96)
                : engine.getWaveformPeaksForSlot(
                    transport.abMode === 'raw'
                      ? 'raw'
                      : transport.abMode === 'autotune'
                        ? 'autotune'
                        : 'dry',
                    96
                  )
            }
            regenFullBusy={regenFullBusy}
            regenProgress={regenProgress}
            onSwitchToPro={() => setStudioMode('pro')}
            onSetABMode={(id) => engine.setABMode(id)}
            onSeek={(sec) => engine.seek(sec)}
            onMutateWithUndo={mutateWithUndo}
            onRegenerateFullSong={() => void handleRegenerateFullSong()}
            onCancelRegenJob={() => void handleCancelRegenJob()}
            onExport={(fmt, bitrate) => void handleExport(fmt, bitrate)}
            onSaveAimusic={() => void handleSaveAimusic()}
          />
        </Suspense>
      ) : (
        <div className="relative flex min-h-0 flex-1 gap-1.5 overflow-hidden">
          {/* LEFT DAW BROWSER & TRACK INSPECTOR (Responsive Overlay Drawer on <1024px, Docked on lg+) */}
          {browserOpen && (
            <aside className="absolute top-0 bottom-0 left-0 z-40 flex w-60 shrink-0 flex-col overflow-hidden rounded-lg border border-white/15 bg-[#16191f] shadow-2xl lg:static lg:z-auto lg:w-56 lg:border-white/10 lg:shadow-none xl:w-60">
              <div className="flex items-center gap-1 border-b border-white/10 bg-[#1b1e25] p-1">
                <div className="grid flex-1 grid-cols-3 text-[11px] font-bold">
                  {(
                    [
                      ['patterns', 'Patterns'],
                      ['inspector', 'Inspector'],
                      ['templates', 'Presets'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setBrowserTab(id)}
                      className={`rounded py-1 transition ${browserTab === id
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                        }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  aria-label="Đóng Browser"
                  onClick={() => setBrowserOpen(false)}
                  className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white lg:hidden"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto p-3 text-xs">
                {browserTab === 'patterns' && (
                  <>
                    <div className="space-y-2">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Độ dài Arrangement ({project.song_structure.total_bars}b)
                      </p>
                      <div className="grid grid-cols-4 gap-1">
                        {[8, 16, 32, 60].map((bars) => (
                          <button
                            key={bars}
                            type="button"
                            onClick={() => handleApplyTotalBars(bars)}
                            className={`rounded border py-1 font-mono text-[11px] font-bold ${project.song_structure.total_bars === bars
                              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                              : 'border-white/10 bg-[#111317] text-slate-300 hover:bg-white/10'
                              }`}
                          >
                            {bars}b
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Vòng hợp âm nhanh (Chords + Bass)
                      </p>
                      {CHORD_PROGRESSIONS.map((prog) => (
                        <div
                          key={prog.id}
                          className="flex items-center justify-between gap-1.5 rounded border border-white/10 bg-[#1b1e25] px-2.5 py-2 transition hover:border-sky-400/50 hover:bg-[#232730]"
                        >
                          <button
                            type="button"
                            onClick={() => applyChordProgressionPreset(prog.symbols, prog.label)}
                            className="flex min-w-0 flex-1 flex-col text-left"
                          >
                            <span className="truncate text-[11px] font-semibold text-white">{prog.label}</span>
                            <span className="mt-0.5 font-mono text-[10px] text-sky-300">
                              {prog.symbols.join(' – ')}
                            </span>
                          </button>
                          <button
                            type="button"
                            title="Nghe thử vòng hợp âm A/B"
                            onClick={() => engine.auditionChordProgression(prog.symbols)}
                            className="shrink-0 rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-1 text-[9px] font-semibold text-amber-200 hover:bg-amber-500/30"
                          >
                            Nghe thử
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {browserTab === 'inspector' && inspectedTrack && (
                  <div className="space-y-3">
                    <div className="rounded border border-white/10 bg-[#1b1e25] p-2.5">
                      <p className="text-[10px] uppercase tracking-wider text-slate-400">
                        Selected Track
                      </p>
                      <p className="mt-0.5 text-sm font-extrabold uppercase text-amber-300">
                        {inspectedTrackId}
                      </p>
                    </div>

                    {inspectedTrack.type === 'midi' && (
                      <div className="space-y-2">
                        <label
                          htmlFor="inspector-inst-select"
                          className="block text-[10px] font-bold uppercase text-slate-400"
                        >
                          Instrument Preset
                        </label>
                        <select
                          id="inspector-inst-select"
                          name="inspectorInstrument"
                          disabled={Boolean(getTrackLockReason(inspectedTrackId))}
                          value={inspectedTrack.instrument || ''}
                          onChange={(e) => {
                            const lockMsg = getTrackLockReason(inspectedTrackId);
                            if (lockMsg) {
                              setStudioNotice(lockMsg);
                              return;
                            }
                            const nextInst = e.target.value;
                            mutateWithUndo((p) => {
                              const prevTrack = p.tracks[inspectedTrackId];
                              if (!prevTrack || prevTrack.locked) return p;
                              return {
                                ...p,
                                tracks: {
                                  ...p.tracks,
                                  [inspectedTrackId]: { ...prevTrack, instrument: nextInst },
                                },
                              };
                            });
                          }}
                          className="w-full rounded border border-white/15 bg-[#0b0d11] px-2 py-1.5 text-xs text-white disabled:opacity-50"
                        >
                          {(
                            INSTRUMENTS[inspectedTrackId] ||
                            (inspectedTrack.instrument ? [inspectedTrack.instrument] : [])
                          ).map((inst) => (
                            <option key={inst} value={inst}>
                              {inst}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => {
                            if (
                              inspectedTrackId === 'drums' ||
                              inspectedTrackId === 'bass' ||
                              inspectedTrackId === 'harmony' ||
                              inspectedTrackId === 'lead'
                            ) {
                              setSelectedTrack(inspectedTrackId);
                              setActiveTab(inspectedTrackId === 'drums' ? 'sequencer' : 'piano_roll');
                              setDockOpen(true);
                            }
                          }}
                          className="w-full rounded bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
                        >
                          {inspectedTrackId === 'drums'
                            ? 'Mở Step Sequencer Drums'
                            : 'Mở Piano Roll Track này'}
                        </button>

                        <button
                          type="button"
                          disabled={inspectedTrack.locked || busyJobTrack === inspectedTrackId}
                          onClick={() => void handleRegenerateTrack(inspectedTrackId)}
                          className="w-full rounded border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                        >
                          AI Tạo lại Track ({inspectedTrackId})
                        </button>
                      </div>
                    )}

                    {inspectedTrack.type === 'audio' && (
                      <div className="space-y-1.5">
                        <button
                          type="button"
                          disabled={stemsBusy}
                          onClick={() => void handleSeparateStems()}
                          className="w-full rounded border border-cyan-400/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
                        >
                          {stemsBusy ? 'Đang tách Stem...' : 'Tách Stem Vocal / Beat'}
                        </button>
                      </div>
                    )}

                    <div className="space-y-2 border-t border-white/10 pt-2">
                      <label
                        htmlFor="inspector-track-vol"
                        className="flex justify-between text-[11px] text-slate-300"
                      >
                        <span>Volume</span>
                        <span className="font-mono">{Math.round((inspectedTrack.volume ?? 0.85) * 100)}%</span>
                      </label>
                      <input
                        id="inspector-track-vol"
                        name="inspectorTrackVol"
                        type="range"
                        min={0}
                        max={120}
                        value={Math.round((inspectedTrack.volume ?? 0.85) * 100)}
                        onChange={(e) =>
                          handleTrackVolumePan(inspectedTrackId, 'volume', Number(e.target.value) / 100)
                        }
                        className="w-full accent-amber-400"
                      />
                      <label
                        htmlFor="inspector-track-pan"
                        className="flex justify-between text-[11px] text-slate-300"
                      >
                        <span>Pan</span>
                        <span className="font-mono">
                          {Math.round((inspectedTrack.pan ?? 0) * 100) === 0
                            ? 'CENTER'
                            : (inspectedTrack.pan ?? 0) < 0
                              ? `${Math.abs(Math.round((inspectedTrack.pan ?? 0) * 100))}L`
                              : `${Math.round((inspectedTrack.pan ?? 0) * 100)}R`}
                        </span>
                      </label>
                      <input
                        id="inspector-track-pan"
                        name="inspectorTrackPan"
                        type="range"
                        min={-100}
                        max={100}
                        value={Math.round((inspectedTrack.pan ?? 0) * 100)}
                        onChange={(e) =>
                          handleTrackVolumePan(inspectedTrackId, 'pan', Number(e.target.value) / 100)
                        }
                        className="w-full accent-cyan-400"
                      />
                    </div>
                  </div>
                )}

                {browserTab === 'templates' && (
                  <div className="space-y-3">
                    <div className="space-y-2 rounded border border-violet-500/30 bg-violet-500/10 p-2.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-violet-200">
                        AI Remix Toàn Bài (Multi-Agent)
                      </p>
                      <div className="grid grid-cols-2 gap-1.5">
                        <select
                          id="studio-remix-genre"
                          name="remixGenre"
                          aria-label="Chọn Genre phối lại"
                          value={project.config.genre}
                          onChange={(e) =>
                            mutateWithUndo((p) => ({
                              ...p,
                              config: { ...p.config, genre: e.target.value },
                            }))
                          }
                          className="rounded border border-white/15 bg-[#0b0d11] px-1.5 py-1 text-[11px] text-white"
                        >
                          {GENRES.map((g) => (
                            <option key={g} value={g}>
                              {g}
                            </option>
                          ))}
                        </select>
                        <select
                          id="studio-remix-mood"
                          name="remixMood"
                          aria-label="Chọn Mood phối lại"
                          value={project.config.mood}
                          onChange={(e) =>
                            mutateWithUndo((p) => ({
                              ...p,
                              config: { ...p.config, mood: e.target.value },
                            }))
                          }
                          className="rounded border border-white/15 bg-[#0b0d11] px-1.5 py-1 text-[11px] text-white"
                        >
                          {MOODS.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>
                      <button
                        type="button"
                        disabled={regenFullBusy}
                        onClick={() => void handleRegenerateFullSong()}
                        className="flex w-full items-center justify-center gap-1.5 rounded bg-violet-600 py-1.5 text-[11px] font-bold text-white hover:bg-violet-500 disabled:opacity-50"
                      >
                        <Wand2 className="h-3.5 w-3.5" />
                        <span>
                          {regenFullBusy ? `Đang phối lại (${regenProgress}%)...` : 'Phối lại toàn bài'}
                        </span>
                      </button>
                    </div>

                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Đổi nhanh Starter Kit
                    </p>
                    {DAW_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          const fresh = buildProjectFromTemplate(tpl);
                          loadProjectIntoSession(fresh, { dirty: false });
                          navigate(`/studio/${encodeURIComponent(fresh.project_id)}`);
                        }}
                        className="w-full rounded border border-white/10 bg-[#1b1e25] p-2.5 text-left transition hover:border-amber-400/50 hover:bg-[#232730]"
                      >
                        <p className="text-xs font-bold text-white">{tpl.name}</p>
                        <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                          {tpl.bpm} BPM • {tpl.key} {tpl.scale}
                        </p>
                      </button>
                    ))}

                    <Link
                      to="/create"
                      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded border border-sky-400/40 bg-sky-500/15 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/25"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>Mở AI Hum-to-Music</span>
                    </Link>
                  </div>
                )}
              </div>
            </aside>
          )}

          {/* CENTER TIMELINE + RESIZER + PRODUCTION DOCK */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {!(dockOpen && dockMaximized) && (
              <>
                <div className="flex min-h-[150px] flex-1 flex-col overflow-hidden">
                  <TimelineEditor
                    project={project}
                    transport={transport}
                    tool={tool}
                    snapGrid={snapGrid}
                    chordsDirty={chordsDirty}
                    busyJobTrack={busyJobTrack}
                    isOverdubbing={isOverdubbing}
                    autoTrimBusy={autoTrimBusy}
                    clipUploadBusy={clipUploadBusy}
                    loopStartBar={loopStartBar}
                    loopEndBar={loopEndBar}
                    selectedTrackId={inspectedTrackId}
                    onSelectTrackHeader={(tid) => {
                      setInspectedTrackId(tid);
                      if (tid === 'drums' || tid === 'bass' || tid === 'harmony' || tid === 'lead') {
                        setSelectedTrack(tid);
                      }
                    }}
                    onSeekBar={(bar) => engine.seekToBar(bar)}
                    onLoopRegionChange={(s, e) => {
                      setLoopStartBar(s);
                      setLoopEndBar(e);
                      engine.setLoopRegionBars(s, e);
                    }}
                    onMutateWithUndo={mutateWithUndo}
                    onMarkChordsDirty={() => setChordsDirty(true)}
                    onRearrangeChords={() => void handleRearrangeChords()}
                    onToggleTrackFlag={handleToggleTrackFlag}
                    onRegenerateTrack={(tid) => void handleRegenerateTrack(tid)}
                    onStartOverdub={() => void handleStartOverdub()}
                    onAutoTrimVocal={() => void handleAutoTrimVocal()}
                    onUploadTextureClip={(f) => void handleUploadTextureClip(f)}
                    onSelectMidiTrack={(tid) => {
                      setSelectedTrack(tid);
                      setInspectedTrackId(tid);
                      setActiveTab(tid === 'drums' ? 'sequencer' : 'piano_roll');
                      setDockOpen(true);
                    }}
                    getClipDurationSec={getClipDurationSec}
                    onNotice={setStudioNotice}
                  />
                </div>

                {/* Draggable Horizontal Splitter Bar */}
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  title="Kéo lên/xuống để thay đổi chiều cao vùng chỉnh sửa (Double-click để đặt lại)"
                  onPointerDown={startResizeDock}
                  onDoubleClick={() => setDockHeightPx(332)}
                  className="group my-1 flex h-2 shrink-0 cursor-row-resize items-center justify-center rounded bg-[#181b22] hover:bg-amber-500/25"
                >
                  <span className="h-0.5 w-12 rounded-full bg-white/20 group-hover:bg-amber-400" />
                </div>
              </>
            )}

            {/* 3. BOTTOM DAW DOCK (Channel Rack Step Sequencer + Piano Roll + Mixer + Auto-Tune + Lyrics) */}
            <div
              style={dockOpen && !dockMaximized ? { height: `${dockHeightPx}px` } : undefined}
              className={`flex flex-col overflow-hidden rounded-lg border border-white/10 bg-[#16191f] ${dockOpen && dockMaximized ? 'min-h-0 flex-1' : 'shrink-0'
                }`}
            >
              <div
                onDoubleClick={() => {
                  if (dockOpen) setDockMaximized((m) => !m);
                  else setDockOpen(true);
                }}
                className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#1b1e25] px-2.5 py-1"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'sequencer', label: 'Step Sequencer', icon: Grid3X3 },
                      { id: 'piano_roll', label: 'Piano Roll' },
                      { id: 'mixer', label: 'Console Mixer' },
                      { id: 'autotune', label: 'Auto-Tune DSP' },
                      { id: 'lyrics', label: 'Lyrics & Vocal Booth' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(tab.id);
                        setDockOpen(true);
                      }}
                      className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-bold transition ${activeTab === tab.id && dockOpen
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:bg-white/[0.06] hover:text-white'
                        }`}
                    >
                      {'icon' in tab && tab.icon && <tab.icon className="h-3 w-3" />}
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  {dockOpen && (
                    <button
                      type="button"
                      aria-label={dockMaximized ? 'Thu về chế độ chia đôi' : 'Phóng to Editor'}
                      title={dockMaximized ? 'Thu về chế độ chia đôi' : 'Phóng to toàn màn hình Editor'}
                      onClick={() => setDockMaximized((m) => !m)}
                      className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-amber-300"
                    >
                      {dockMaximized ? (
                        <Minimize2 className="h-3.5 w-3.5" />
                      ) : (
                        <Maximize2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={dockOpen ? 'Thu gọn bảng công cụ' : 'Mở bảng công cụ'}
                    onClick={() => {
                      if (dockOpen && dockMaximized) setDockMaximized(false);
                      setDockOpen((o) => !o);
                    }}
                    className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                  >
                    {dockOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {dockOpen && (
                <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-2.5">
                  <Suspense fallback={<div className="p-4 text-xs text-slate-400">Đang tải module...</div>}>
                    {activeTab === 'sequencer' && (
                      <StepSequencer
                        project={project}
                        transport={transport}
                        onMutateWithUndo={mutateWithUndo}
                        onAuditionNote={(pitch, tid) => engine.auditionMidiNote(pitch, tid)}
                        onNotice={setStudioNotice}
                      />
                    )}

                    {activeTab === 'mixer' && (
                      <ConsoleMixerPanel
                        project={project}
                        trackKeys={trackKeys}
                        instruments={INSTRUMENTS}
                        transport={transport}
                        fxBusUi={fxBusUi}
                        autoMixBusy={autoMixBusy}
                        onToggleTrackFlag={handleToggleTrackFlag}
                        onMutateWithUndo={mutateWithUndo}
                        onUpdateProject={updateProject}
                        onChannelEq={handleChannelEq}
                        onChannelSend={handleChannelSend}
                        onChannelFx={handleChannelFx}
                        onMasterFx={handleMasterFx}
                        onTrackVolumePan={handleTrackVolumePan}
                        onFxBusChange={handleFxBusChange}
                        onAutoMix={() => void handleAutoMix()}
                      />
                    )}

                    {/* Tab 2: Interactive Piano Roll */}
                    {activeTab === 'piano_roll' && (
                      <PianoRollEditor
                        project={project}
                        transport={transport}
                        selectedTrack={selectedTrack}
                        snapGrid={snapGrid}
                        onSelectTrack={setSelectedTrack}
                        onMutateWithUndo={mutateWithUndo}
                        onUpdateProject={updateProject}
                        onAuditionNote={(pitch, trackId) => engine.auditionMidiNote(pitch, trackId)}
                        onNotice={setStudioNotice}
                      />
                    )}

                    {/* Tab 3: Auto-Tune Pro VST Rack */}
                    {activeTab === 'autotune' && (
                      <div className="grid items-end gap-4 rounded-xl border border-white/[0.08] bg-[#1b1e25] p-4 sm:grid-cols-2 lg:grid-cols-5">
                        <div>
                          <span className="mb-1.5 block text-[11px] font-medium text-slate-400">
                            Key &amp; Scale
                          </span>
                          <div className="flex gap-1.5">
                            <select
                              id="studio-autotune-key"
                              name="autotuneKey"
                              aria-label="Auto-Tune Key"
                              value={project.autotune_settings.key}
                              onChange={(e) =>
                                updateProject((p) => ({
                                  ...p,
                                  autotune_settings: {
                                    ...p.autotune_settings,
                                    enabled: true,
                                    preset:
                                      p.autotune_settings.preset === 'off'
                                        ? 'balanced'
                                        : p.autotune_settings.preset,
                                    auto_follow_project_key: false,
                                    key: e.target.value,
                                  },
                                }))
                              }
                              className="rounded-lg border border-white/15 bg-[#0b0d11] px-2.5 py-1.5 text-xs font-semibold text-white"
                            >
                              {KEYS.map((k) => (
                                <option key={k} value={k}>
                                  {k}
                                </option>
                              ))}
                            </select>
                            <select
                              id="studio-autotune-scale"
                              name="autotuneScale"
                              aria-label="Auto-Tune Scale"
                              value={project.autotune_settings.scale}
                              onChange={(e) =>
                                updateProject((p) => ({
                                  ...p,
                                  autotune_settings: {
                                    ...p.autotune_settings,
                                    enabled: true,
                                    preset:
                                      p.autotune_settings.preset === 'off'
                                        ? 'balanced'
                                        : p.autotune_settings.preset,
                                    auto_follow_project_key: false,
                                    scale: e.target.value,
                                  },
                                }))
                              }
                              className="flex-1 rounded-lg border border-white/15 bg-[#0b0d11] px-2.5 py-1.5 text-xs text-white"
                            >
                              {SCALES.map((sc) => (
                                <option key={sc} value={sc}>
                                  {sc}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="studio-autotune-retune"
                            className="mb-1.5 block text-[11px] font-medium text-slate-300"
                          >
                            Retune Speed ({project.autotune_settings.retune_speed_ms} ms)
                          </label>
                          <input
                            id="studio-autotune-retune"
                            name="retuneSpeedMs"
                            type="range"
                            min={0}
                            max={200}
                            value={project.autotune_settings.retune_speed_ms}
                            onChange={(e) =>
                              updateProject((p) => ({
                                ...p,
                                autotune_settings: {
                                  ...p.autotune_settings,
                                  enabled: true,
                                  preset:
                                    p.autotune_settings.preset === 'off'
                                      ? 'balanced'
                                      : p.autotune_settings.preset,
                                  retune_speed_ms: Number(e.target.value),
                                },
                              }))
                            }
                            className="w-full accent-amber-400"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="studio-autotune-humanize"
                            className="mb-1.5 block text-[11px] font-medium text-slate-300"
                          >
                            Humanize ({Math.round(project.autotune_settings.humanize * 100)}%)
                          </label>
                          <input
                            id="studio-autotune-humanize"
                            name="autotuneHumanize"
                            type="range"
                            min={0}
                            max={100}
                            value={Math.round(project.autotune_settings.humanize * 100)}
                            onChange={(e) =>
                              updateProject((p) => ({
                                ...p,
                                autotune_settings: {
                                  ...p.autotune_settings,
                                  enabled: true,
                                  preset:
                                    p.autotune_settings.preset === 'off'
                                      ? 'balanced'
                                      : p.autotune_settings.preset,
                                  humanize: Number(e.target.value) / 100,
                                },
                              }))
                            }
                            className="w-full accent-amber-400"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="studio-autotune-mix"
                            className="mb-1.5 block text-[11px] font-medium text-slate-300"
                          >
                            Dry/Wet Mix ({project.autotune_settings.mix_percent}%)
                          </label>
                          <input
                            id="studio-autotune-mix"
                            name="autotuneMixPercent"
                            type="range"
                            min={0}
                            max={100}
                            value={project.autotune_settings.mix_percent}
                            onChange={(e) =>
                              updateProject((p) => ({
                                ...p,
                                autotune_settings: {
                                  ...p.autotune_settings,
                                  enabled: true,
                                  preset:
                                    p.autotune_settings.preset === 'off'
                                      ? 'balanced'
                                      : p.autotune_settings.preset,
                                  mix_percent: Number(e.target.value),
                                },
                              }))
                            }
                            className="w-full accent-emerald-400"
                          />
                        </div>

                        <div className="flex flex-col gap-2">
                          <label
                            htmlFor="studio-autotune-autofollow"
                            className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300"
                          >
                            <input
                              id="studio-autotune-autofollow"
                              name="autoFollowProjectKey"
                              type="checkbox"
                              checked={project.autotune_settings.auto_follow_project_key}
                              onChange={(e) =>
                                updateProject((p) => ({
                                  ...p,
                                  autotune_settings: {
                                    ...p.autotune_settings,
                                    auto_follow_project_key: e.target.checked,
                                  },
                                }))
                              }
                              className="accent-amber-400"
                            />
                            <span>Auto-Follow Key</span>
                          </label>
                          <button
                            type="button"
                            disabled={
                              !project.audio_assets.dry_denoised_ref &&
                              !project.audio_assets.raw_input_ref
                            }
                            title={
                              project.audio_assets.dry_denoised_ref ||
                                project.audio_assets.raw_input_ref
                                ? 'Áp dụng cài đặt Auto-Tune lên Vocal'
                                : 'Cần thu hoặc tải giọng hát để chạy Auto-Tune DSP'
                            }
                            onClick={() => void handleApplyAutotunePro()}
                            className="rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-black hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            Áp dụng Auto-Tune
                          </button>
                          {!project.audio_assets.dry_denoised_ref &&
                            !project.audio_assets.raw_input_ref && (
                              <span className="text-[10px] text-slate-400">
                                Chưa có vocal audio (hãy thu Rec Mic hoặc tải giọng hát trước).
                              </span>
                            )}
                        </div>
                        <div className="sm:col-span-2 lg:col-span-3">
                          <PitchCurveEditor
                            notes={project.analysis.raw_melody_midi || []}
                            musicalKey={project.autotune_settings.key || project.analysis.detected_key}
                            scale={project.autotune_settings.scale || project.analysis.detected_scale}
                            onUpdateNotes={(nextMelody) =>
                              mutateWithUndo((prev) => ({
                                ...prev,
                                analysis: {
                                  ...prev.analysis,
                                  raw_melody_midi: nextMelody,
                                },
                              }))
                            }
                            onApplyResynth={() => void handleApplyAutotunePro()}
                          />
                        </div>
                      </div>
                    )}

                    {/* Tab 4: Lyrics, Vocal Booth & Beat-Entry Map */}
                    {activeTab === 'lyrics' && (
                      <div className="space-y-3">
                        <VocalSongwritingPanel
                          project={project}
                          currentBar={currentBarNow}
                          loopStartBar={loopStartBar}
                          isOverdubbing={isOverdubbing}
                          countInBeatLeft={countInBeatLeft}
                          overdubAnchorMode={overdubAnchorMode}
                          countInBars={countInBars}
                          selectedMicId={selectedMicId}
                          micDevices={micDevices}
                          overdubOffsetMs={overdubOffsetMs}
                          autoLatencyMs={engine.getEstimatedOutputLatencyMs()}
                          clipUploadBusy={clipUploadBusy}
                          lyricLoading={lyricLoading}
                          aiSynthBusy={aiSynthBusy}
                          selectedVoice={selectedAiVoice}
                          onChangeAnchorMode={setOverdubAnchorMode}
                          onChangeCountInBars={setCountInBars}
                          onChangeMicId={setSelectedMicId}
                          onChangeOffsetMs={setOverdubOffsetMs}
                          onChangeVoice={setSelectedAiVoice}
                          onStartSyncedOverdub={(bar) => void handleStartSyncedOverdub(bar)}
                          onUploadVocalClip={(file, bar) => void handleUploadVocalClip(file, bar)}
                          onSeekAndPlaySection={handleSeekAndPlaySection}
                          onSuggestLyricsForSection={(secName, bar) =>
                            void handleSuggestLyrics(secName, bar)
                          }
                          onSynthesizeAiVocal={(text, bar, v) =>
                            void handleSynthesizeAiVocal(text, bar, v)
                          }
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            id="studio-lyric-lang"
                            name="lyricLanguage"
                            aria-label="Ngôn ngữ lời bài hát"
                            value={project.lyrics.language}
                            onChange={(e) =>
                              updateProject((p) => ({
                                ...p,
                                lyrics: { ...p.lyrics, language: e.target.value },
                              }))
                            }
                            className="rounded-xl border border-white/15 bg-[#0b0d11] px-3 py-1.5 text-xs text-white"
                          >
                            <option value="vi">Tiếng Việt</option>
                            <option value="en">Tiếng Anh</option>
                            <option value="bilingual">Song ngữ</option>
                          </select>
                          <input
                            id="studio-lyric-topic"
                            name="lyricTopic"
                            aria-label="Chủ đề lời bài hát"
                            type="text"
                            value={lyricTopic}
                            onChange={(e) => setLyricTopic(e.target.value)}
                            placeholder="Chủ đề lời bài hát..."
                            className="min-w-0 flex-1 rounded-xl border border-white/15 bg-[#0b0d11] px-3 py-1.5 text-xs text-white"
                          />
                          <button
                            type="button"
                            disabled={lyricLoading}
                            onClick={() => void handleSuggestLyrics()}
                            className="flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-black hover:bg-amber-400 disabled:opacity-50"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            <span>{lyricLoading ? 'Đang gợi ý...' : 'AI Gợi ý lời'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const totalBars = Math.max(4, project.song_structure.total_bars || 8);
                              const lines = project.lyrics.lines;
                              const last = lines[lines.length - 1];
                              const nextBar = last
                                ? Math.min(totalBars, last.bar + 1)
                                : Math.max(1, currentBar);
                              const matchSection =
                                project.song_structure.sections.find(
                                  (s) => nextBar >= s.start_bar && nextBar < s.start_bar + s.bars
                                )?.name ||
                                last?.section ||
                                'Verse';
                              mutateWithUndo((p) => ({
                                ...p,
                                lyrics: {
                                  ...p.lyrics,
                                  lines: [
                                    ...p.lyrics.lines,
                                    { section: matchSection, bar: nextBar, text: '' },
                                  ].sort((a, b) => a.bar - b.bar),
                                },
                              }));
                            }}
                            className="flex items-center gap-1 rounded-md border border-white/15 bg-[#1b1e25] px-3 py-1.5 text-xs font-semibold text-white hover:border-amber-400/50 hover:bg-[#242832]"
                          >
                            <Plus className="h-3.5 w-3.5 text-amber-400" />
                            <span>Thêm dòng</span>
                          </button>
                        </div>

                        {project.lyrics.lines.length > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-gradient-to-r from-[#1b1e25] via-[#181b22] to-emerald-950/40 px-4 py-2.5">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                                <span>Karaoke Sync • Bar {currentBar}:{currentBeat}</span>
                                {activeLyricIdx >= 0 && (
                                  <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-emerald-200">
                                    {project.lyrics.lines[activeLyricIdx].section}
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-sm font-bold text-white">
                                {activeLyricIdx >= 0
                                  ? project.lyrics.lines[activeLyricIdx].text || '(Chưa nhập lời)'
                                  : 'Chuẩn bị vào câu hát...'}
                              </p>
                              {activeLyricIdx >= 0 && activeLyricIdx + 1 < project.lyrics.lines.length && (
                                <p className="truncate text-[11px] text-slate-400">
                                  Tiếp theo (b{project.lyrics.lines[activeLyricIdx + 1].bar}):{' '}
                                  {project.lyrics.lines[activeLyricIdx + 1].text}
                                </p>
                              )}
                            </div>
                          </div>
                        )}

                        <div className="space-y-1.5">
                          {project.lyrics.lines.map((line, i) => {
                            const isActiveLine = i === activeLyricIdx;
                            const maxBars = Math.max(4, project.song_structure.total_bars || 8);
                            return (
                              <div
                                key={i}
                                className={`flex flex-wrap items-center gap-1.5 rounded-lg p-1 text-xs transition ${isActiveLine
                                  ? 'border border-emerald-400/60 bg-emerald-500/15 ring-1 ring-emerald-400/30'
                                  : 'border border-white/[0.04] bg-white/[0.015]'
                                  }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => engine.seekToBar(line.bar)}
                                  title={`Nhảy tới Bar ${line.bar}`}
                                  className={`shrink-0 rounded px-2 py-1 font-mono text-[10px] font-bold transition ${isActiveLine
                                    ? 'bg-emerald-400 text-slate-950'
                                    : 'bg-white/10 text-amber-200 hover:bg-white/20'
                                    }`}
                                >
                                  ▶ b{line.bar}
                                </button>
                                <input
                                  id={`studio-lyric-section-${i}`}
                                  name={`lyricSection_${i}`}
                                  aria-label={`Section dòng ${i + 1}`}
                                  value={line.section}
                                  onChange={(e) =>
                                    updateProject((p) => {
                                      const next = [...p.lyrics.lines];
                                      next[i] = { ...next[i], section: e.target.value };
                                      return { ...p, lyrics: { ...p.lyrics, lines: next } };
                                    })
                                  }
                                  className="w-20 shrink-0 rounded border border-white/10 bg-[#0b0d11] px-2 py-1 text-[11px] font-medium text-amber-200"
                                />
                                <label
                                  htmlFor={`studio-lyric-bar-${i}`}
                                  className="flex items-center gap-1 text-[10px] text-slate-400"
                                >
                                  <span>b</span>
                                  <input
                                    id={`studio-lyric-bar-${i}`}
                                    name={`lyricBar_${i}`}
                                    type="number"
                                    min={1}
                                    max={maxBars}
                                    value={line.bar}
                                    onChange={(e) =>
                                      updateProject((p) => {
                                        const next = [...p.lyrics.lines];
                                        next[i] = {
                                          ...next[i],
                                          bar: Math.max(1, Math.min(maxBars, Number(e.target.value) || 1)),
                                        };
                                        return { ...p, lyrics: { ...p.lyrics, lines: next } };
                                      })
                                    }
                                    className="w-11 rounded border border-white/10 bg-[#0b0d11] px-1 py-1 text-center font-mono text-[11px] text-white"
                                  />
                                </label>
                                <input
                                  id={`studio-lyric-line-${i}`}
                                  name={`lyricLine_${i}`}
                                  aria-label={`Lời dòng ${i + 1}`}
                                  value={line.text}
                                  placeholder="Nhập câu lời..."
                                  onChange={(e) =>
                                    updateProject((p) => {
                                      const next = [...p.lyrics.lines];
                                      next[i] = { ...next[i], text: e.target.value };
                                      return { ...p, lyrics: { ...p.lyrics, lines: next } };
                                    })
                                  }
                                  className={`min-w-[180px] flex-1 rounded-lg border px-2.5 py-1 ${isActiveLine
                                    ? 'border-emerald-400/50 bg-[#0d151c] font-semibold text-emerald-100'
                                    : 'border-white/10 bg-[#0b0d11] text-slate-200'
                                    }`}
                                />
                                {isActiveLine && (
                                  <span className="shrink-0 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                    Đang hát
                                  </span>
                                )}
                                <button
                                  type="button"
                                  aria-label={`Xóa dòng lời ${i + 1}`}
                                  title="Xóa dòng lời này"
                                  onClick={() =>
                                    mutateWithUndo((p) => ({
                                      ...p,
                                      lyrics: {
                                        ...p.lyrics,
                                        lines: p.lyrics.lines.filter((_, idx) => idx !== i),
                                      },
                                    }))
                                  }
                                  className="shrink-0 rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            );
                          })}
                          {project.lyrics.lines.length === 0 && (
                            <p className="text-xs text-slate-500">
                              Chưa có lời. Nhập chủ đề rồi bấm &quot;AI Gợi ý lời&quot; hoặc bấm &quot;+ Thêm dòng&quot; để tự viết lời theo từng Bar.
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </Suspense>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {collabOpen && (
        <div className="fixed top-14 right-3 bottom-3 z-40 flex max-w-[calc(100vw-1.5rem)]">
          <Suspense fallback={null}>
            <StudioCollabPanel
              open={collabOpen}
              initialTab={collabDrawerTab}
              onClose={() => setCollabOpen(false)}
              projectId={project.project_id}
              clientId={collab.clientId}
              currentBar={currentBarNow}
              totalBars={project.song_structure.total_bars || 8}
              trackNames={Object.keys(project.tracks)}
              wsConnected={collab.wsConnected}
              roomCode={collab.roomCode}
              isRoomOwner={isRoomOwner}
              canCreateInvite={!isForeignNonInvited && !collabCodeFromUrl}
              canMutateExisting={!isForeignNonInvited}
              peers={collab.peers}
              trackLocks={collab.trackLocks}
              chatMessages={collab.chatMessages}
              lastSyncNotice={collab.lastSyncNotice}
              barComments={collab.barComments}
              versions={collab.versions}
              versionsBusy={collab.versionsBusy}
              collabError={localCollabError || collab.collabError}
              onEnableInvite={async () => {
                setLocalCollabError(null);
                try {
                  const saved = await saveNow(true, undefined, collabCodeFromUrl);
                  const res = (await collab.enableInvite(saved.project_id)) as unknown;
                  if (res === false) {
                    return false;
                  }
                  return true;
                } catch (err) {
                  const msg = err instanceof ApiError ? err.detail : 'Không thể bật phòng cộng tác.';
                  setLocalCollabError(msg);
                  setStudioNotice(msg);
                  return false;
                }
              }}
              onCloseInvite={collab.closeInvite}
              onAddBarComment={async (payload) => {
                setLocalCollabError(null);
                try {
                  const saved = await saveNow(true, undefined, collabCodeFromUrl);
                  const res = (await collab.addBarComment(payload, saved.project_id)) as unknown;
                  if (res === false) {
                    return false;
                  }
                  return true;
                } catch (err) {
                  const msg = err instanceof ApiError ? err.detail : 'Không thể thêm ghi chú.';
                  setLocalCollabError(msg);
                  setStudioNotice(msg);
                  return false;
                }
              }}
              onToggleResolved={collab.toggleResolved}
              onDeleteComment={collab.deleteComment}
              onSeekToBar={handleSeekToBar}
              onBroadcastCue={collab.broadcastCue}
              onToggleTrackLock={collab.toggleTrackLock}
              onSendRoomChat={(text) => {
                setLocalCollabError(null);
                const clean = text.trim();
                if (!clean) return false;
                const res = collab.sendRoomChat(text) as unknown;
                if (res === false || !collab.wsConnected) {
                  if (!collab.wsConnected) {
                    setLocalCollabError('WebSocket chưa kết nối LIVE để gửi tin nhắn.');
                  }
                  return false;
                }
                return true;
              }}
              onSaveCheckpoint={async (label) => {
                setLocalCollabError(null);
                try {
                  const saved = await saveNow(true, undefined, collabCodeFromUrl);
                  const cp = await collab.saveCheckpoint(label, saved, saved.project_id);
                  return Boolean(cp);
                } catch (err) {
                  const msg = err instanceof ApiError ? err.detail : 'Không thể lưu Checkpoint.';
                  setLocalCollabError(msg);
                  setStudioNotice(msg);
                  return false;
                }
              }}
              onRestoreCheckpoint={collab.restoreCheckpoint}
              onDeleteCheckpoint={collab.removeCheckpoint}
              voiceJoined={collab.voiceJoined}
              voiceMuted={collab.voiceMuted}
              voicePeers={collab.voicePeers}
              voiceError={collab.voiceError}
              onJoinVoice={collab.joinVoiceRoom}
              onLeaveVoice={collab.leaveVoiceRoom}
              onToggleVoiceMute={collab.toggleVoiceMute}
            />
          </Suspense>
        </div>
      )}

      {publishModalOpen && (
        <Suspense fallback={null}>
          <StudioPublishModal
            open={publishModalOpen}
            project={project}
            isOwner={isRoomOwner}
            authenticated={authenticated}
            displayName={user.display_name}
            publishArtist={publishArtist}
            publishFormat={publishFormat}
            publishBusy={publishBusy}
            error={publishError}
            onClose={() => {
              setPublishError(null);
              setPublishModalOpen(false);
            }}
            onChangeArtist={setPublishArtist}
            onChangeFormat={setPublishFormat}
            onChangeTargetLufs={(nextLufs) =>
              updateProject((p) => ({
                ...p,
                mastering: { ...p.mastering, target_lufs: nextLufs },
              }))
            }
            onPublish={handlePublishDemo}
            onUnpublish={handleUnpublishDemo}
            onOpenAuthModal={() => setAuthModalOpen(true)}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <StudioShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
