import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AUTO_SAVE_INTERVAL_MS,
  clearAllDrafts,
  cloneProjectAudioBlobs,
  deleteDraft,
  getDraft,
  getLatestRestorableDraft,
  isTrivialUntitledDraft,
  markDraftSaved,
  saveDraft,
  type StoredDraft,
} from '@/lib/storage/indexeddb';
import { ApiError, checkHealth, clearBackendCache, syncProject, testLlmConnection } from '@/lib/api/client';
import {
  DAW_TEMPLATES,
  buildProjectFromTemplate,
  generateDrumPattern,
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
import { buildAutoClonedProject, isForeignReadOnlyProject } from '@/lib/music/projectOwnership';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  createDefaultProjectState,
  type AutomationPoint,
  type CoachSuggestedAction,
  type OverdubFitCheckResponse,
  type ProjectState,
  type TrackAutomationParam,
} from '@/types/project';

export type AutoSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export type CoachActionExecutor = (
  act: CoachSuggestedAction
) => Promise<{ notice?: string; revertable?: boolean } | void>;

interface ProjectContextValue {
  project: ProjectState;
  setProject: React.Dispatch<React.SetStateAction<ProjectState>>;
  updateProject: (updater: (prev: ProjectState) => ProjectState) => ProjectState;
  loadProjectIntoSession: (state: ProjectState, options?: { dirty?: boolean }) => void;
  resetProject: () => ProjectState;
  saveNow: (
    syncToBackend?: boolean,
    overrideState?: ProjectState,
    collabCodeOverride?: string | null
  ) => Promise<ProjectState>;
  autoSaveStatus: AutoSaveStatus;
  syncError: string | null;
  lastSavedAt: string | null;
  restorableDraft: StoredDraft | null;
  dismissRestorePrompt: () => void;
  acceptRestoreDraft: (draft: StoredDraft) => void;
  discardDraftById: (projectId: string) => Promise<void>;
  clearLocalDrafts: () => Promise<void>;
  copilotOpen: boolean;
  setCopilotOpen: React.Dispatch<React.SetStateAction<boolean>>;
  latestFitCheck: OverdubFitCheckResponse | null;
  setLatestFitCheck: React.Dispatch<React.SetStateAction<OverdubFitCheckResponse | null>>;
  studioUiMeta: { studioMode?: 'quick' | 'pro'; activeTab?: string };
  setStudioUiMeta: React.Dispatch<
    React.SetStateAction<{ studioMode?: 'quick' | 'pro'; activeTab?: string }>
  >;
  registerCoachExecutor: (executor: CoachActionExecutor | null) => void;
  executeGlobalCoachAction: (
    act: CoachSuggestedAction,
    navigate: (to: string) => void
  ) => Promise<{ notice: string; snapshot?: ProjectState }>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({ children }: { children: React.ReactNode }) {
  const { authenticated, user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [project, setProjectState] = useState<ProjectState>(() => createDefaultProjectState());
  const [autoSaveStatus, setAutoSaveStatus] = useState<AutoSaveStatus>('idle');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [restorableDraft, setRestorableDraft] = useState<StoredDraft | null>(null);
  const [copilotOpen, setCopilotOpen] = useState<boolean>(false);
  const [latestFitCheck, setLatestFitCheck] = useState<OverdubFitCheckResponse | null>(null);
  const [studioUiMeta, setStudioUiMeta] = useState<{
    studioMode?: 'quick' | 'pro';
    activeTab?: string;
  }>({});
  const coachExecutorRef = useRef<CoachActionExecutor | null>(null);

  const isDirtyRef = useRef(false);
  const saveSeqRef = useRef(0);
  const latestProjectRef = useRef(project);
  latestProjectRef.current = project;
  const restorableDraftRef = useRef<StoredDraft | null>(null);
  restorableDraftRef.current = restorableDraft;
  const syncPromiseRef = useRef<Promise<ProjectState> | null>(null);
  const locationRef = useRef(location);
  locationRef.current = location;
  const authRef = useRef({ authenticated, userId: user.user_id });
  authRef.current = { authenticated, userId: user.user_id };

  // Check IndexedDB on mount for an unsaved draft to prompt restore (skip empty untitled stubs)
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const draft = await getLatestRestorableDraft();
        if (active && draft && draft.dirty && !isTrivialUntitledDraft(draft)) {
          setRestorableDraft(draft);
        }
      } catch {
        // ignore IndexedDB unavailable
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const persistDraft = useCallback(
    async (
      state: ProjectState,
      syncBackend = false,
      collabCodeOverride?: string | null
    ): Promise<ProjectState> => {
      const seq = syncBackend ? ++saveSeqRef.current : saveSeqRef.current;
      if (syncBackend) {
        setAutoSaveStatus('saving');
      }

      const { authenticated: isAuth, userId } = authRef.current;
      const currentUserId = isAuth ? userId : 'guest';
      const effectiveCollabCode =
        collabCodeOverride !== undefined
          ? collabCodeOverride
          : new URLSearchParams(locationRef.current.search).get('collab');
      const isForeign = isForeignReadOnlyProject(state, currentUserId, effectiveCollabCode);

      const performAutoCloneAndSync = async (sourceState: ProjectState, ownerId: string): Promise<ProjectState> => {
        const oldId = sourceState.project_id;
        const cloned = buildAutoClonedProject(sourceState, ownerId);
        const synced = await syncProject(cloned.project_id, cloned);
        await cloneProjectAudioBlobs(oldId, synced.project_id).catch(() => {});
        if (seq === saveSeqRef.current) {
          await deleteDraft(oldId).catch(() => {});
        }
        const savedClean = await saveDraft({ ...synced, source: 'saved' }, { dirty: false });
        if (seq === saveSeqRef.current) {
          if (savedClean) {
            setLastSavedAt(savedClean.updated_at);
          }
          latestProjectRef.current = synced;
          setProjectState(synced);
          isDirtyRef.current = false;
          setAutoSaveStatus('saved');
          setSyncError(null);
          setRestorableDraft(null);

          const curPath = locationRef.current.pathname;
          if (curPath.startsWith('/studio/')) {
            const curRouteId = decodeURIComponent(curPath.slice('/studio/'.length).split('/')[0] || '');
            if (curRouteId === oldId) {
              navigate(`/studio/${encodeURIComponent(synced.project_id)}`, { replace: true });
            }
          }
        }
        return synced;
      };

      try {
        if (!isForeign) {
          const saved = await saveDraft(state, { dirty: true });
          if (saved && seq === saveSeqRef.current) {
            setLastSavedAt(saved.updated_at);
          }
        }

        if (syncBackend) {
          try {
            if (isForeign) {
              return await performAutoCloneAndSync(state, currentUserId);
            }

            let synced: ProjectState;
            try {
              synced = await syncProject(state.project_id, state, effectiveCollabCode);
            } catch (err) {
              if (err instanceof ApiError && err.status === 403) {
                return await performAutoCloneAndSync(state, currentUserId);
              }
              throw err;
            }

            if (seq === saveSeqRef.current) {
              const cleanEntry = await saveDraft({ ...synced, source: 'saved' }, { dirty: false });
              if (seq === saveSeqRef.current) {
                if (cleanEntry && latestProjectRef.current.project_id === synced.project_id) {
                  setLastSavedAt(cleanEntry.updated_at);
                }
                latestProjectRef.current = synced;
                setProjectState(synced);
                isDirtyRef.current = false;
                setAutoSaveStatus('saved');
                setSyncError(null);
                setRestorableDraft(null);
              }
            }
            return synced;
          } catch (err) {
            if (seq === saveSeqRef.current) {
              const msg = err instanceof Error ? err.message : 'Lỗi đồng bộ state lên Redis.';
              setSyncError(msg);
              setAutoSaveStatus('error');
            }
            throw err;
          }
        } else if (!isForeign && syncPromiseRef.current === null && seq === saveSeqRef.current) {
          setSyncError(null);
          setAutoSaveStatus('saved');
        }
        return state;
      } catch (err) {
        if (!syncBackend && seq === saveSeqRef.current) {
          setSyncError(err instanceof Error ? err.message : 'Lỗi lưu bản nháp IndexedDB.');
          setAutoSaveStatus('error');
        }
        throw err;
      }
    },
    [navigate]
  );

  // Periodic background auto-save every 7 seconds (within 5-10s spec)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (isDirtyRef.current) {
        void persistDraft(latestProjectRef.current, false).catch(() => {});
      }
    }, AUTO_SAVE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [persistDraft]);

  const setProject = useCallback<React.Dispatch<React.SetStateAction<ProjectState>>>((value) => {
    saveSeqRef.current += 1;
    const prev = latestProjectRef.current;
    const next = typeof value === 'function' ? value(prev) : value;
    latestProjectRef.current = next;
    setProjectState(next);
  }, []);

  const updateProject = useCallback((updater: (prev: ProjectState) => ProjectState): ProjectState => {
    saveSeqRef.current += 1;
    isDirtyRef.current = true;
    const prev = latestProjectRef.current;
    const next = updater(prev);
    const effectiveTitle = next.title ?? next.config.title ?? 'Untitled Session';
    const nextConfig =
      next.config.title === effectiveTitle
        ? next.config
        : {
            ...next.config,
            title: effectiveTitle,
          };
    const normalized: ProjectState = {
      ...next,
      title: effectiveTitle,
      config: nextConfig,
      version: (prev.version || 1) + 1,
      updated_at: new Date().toISOString(),
    };
    latestProjectRef.current = normalized;
    setProjectState(normalized);
    return normalized;
  }, []);

  const loadProjectIntoSession = useCallback(
    (state: ProjectState, options: { dirty?: boolean } = {}) => {
      saveSeqRef.current += 1;
      const effectiveTitle = state.config?.title || state.title || 'Untitled Session';
      const normalized: ProjectState = {
        ...state,
        title: effectiveTitle,
        config: {
          ...state.config,
          title: effectiveTitle,
        },
      };
      isDirtyRef.current = options.dirty ?? false;
      latestProjectRef.current = normalized;
      setProjectState(normalized);
      if (!options.dirty) {
        setRestorableDraft(null);
      }
      void saveDraft(normalized, { dirty: options.dirty ?? false })
        .then((d) => {
          if (d) setLastSavedAt(d.updated_at);
          setSyncError(null);
          setAutoSaveStatus(options.dirty ? 'idle' : 'saved');
        })
        .catch(() => {
          setAutoSaveStatus(options.dirty ? 'idle' : 'error');
        });
    },
    []
  );

  const resetProject = useCallback(() => {
    saveSeqRef.current += 1;
    const fresh = createDefaultProjectState();
    isDirtyRef.current = false;
    latestProjectRef.current = fresh;
    setProjectState(fresh);
    setSyncError(null);
    setAutoSaveStatus('idle');
    return fresh;
  }, []);

  const saveNow = useCallback(
    async (
      syncToBackend = true,
      overrideState?: ProjectState,
      collabCodeOverride?: string | null
    ): Promise<ProjectState> => {
      const targetState = overrideState;
      const callerSeq = targetState ? ++saveSeqRef.current : saveSeqRef.current;
      if (targetState) {
        latestProjectRef.current = targetState;
        setProjectState(targetState);
      }
      if (!syncToBackend) {
        return persistDraft(targetState ?? latestProjectRef.current, false, collabCodeOverride);
      }
      while (syncPromiseRef.current) {
        const prevResult = await syncPromiseRef.current.catch(() => null);
        if (!targetState && !isDirtyRef.current && prevResult) {
          return prevResult;
        }
      }
      const stateToSync =
        targetState && callerSeq === saveSeqRef.current ? targetState : latestProjectRef.current;
      const p = persistDraft(stateToSync, true, collabCodeOverride);
      syncPromiseRef.current = p;
      try {
        return await p;
      } finally {
        if (syncPromiseRef.current === p) {
          syncPromiseRef.current = null;
        }
      }
    },
    [persistDraft]
  );

  const dismissRestorePrompt = useCallback(() => {
    const curr = restorableDraftRef.current;
    setRestorableDraft(null);
    if (curr) {
      void markDraftSaved(curr.project_id).catch(() => {});
    }
  }, []);

  const acceptRestoreDraft = useCallback((draft: StoredDraft) => {
    saveSeqRef.current += 1;
    isDirtyRef.current = Boolean(draft.dirty);
    latestProjectRef.current = draft.state;
    setProjectState(draft.state);
    setLastSavedAt(draft.updated_at);
    setSyncError(null);
    setAutoSaveStatus(draft.dirty ? 'idle' : 'saved');
    setRestorableDraft(null);
  }, []);

  const discardDraftById = useCallback(async (projectId: string) => {
    await deleteDraft(projectId);
    setRestorableDraft((curr) => (curr?.project_id === projectId ? null : curr));
  }, []);

  const clearLocalDrafts = useCallback(async () => {
    await clearAllDrafts();
    setRestorableDraft(null);
  }, []);

  const registerCoachExecutor = useCallback((executor: CoachActionExecutor | null) => {
    coachExecutorRef.current = executor;
  }, []);

  const executeGlobalCoachAction = useCallback(
    async (
      act: CoachSuggestedAction,
      navigate: (to: string) => void
    ): Promise<{ notice: string; snapshot?: ProjectState }> => {
      const prevSnapshot = latestProjectRef.current;
      const payload = act.payload ?? {};

      if (act.action === 'create_template') {
        const requestedGenre = String(payload.genre || 'Pop').toLowerCase();
        const tpl =
          DAW_TEMPLATES.find((t) => t.genre.toLowerCase() === requestedGenre) ||
          DAW_TEMPLATES[0];
        const next = buildProjectFromTemplate(tpl);
        loadProjectIntoSession(next, { dirty: false });
        navigate(`/studio/${encodeURIComponent(next.project_id)}`);
        return { notice: `Đã khởi tạo "${tpl.name}" và mở Studio DAW.` };
      }

      if (act.action === 'test_health') {
        const [h, llm] = await Promise.all([
          checkHealth().catch(() => null),
          testLlmConnection().catch(() => null),
        ]);
        const msg = `Health=${h?.status ?? 'unknown'} | Redis=${h?.redis?.connected ? 'OK' : 'Offline'} | LLM=${llm?.provider ?? 'mock'}: ${llm?.message ?? 'Ready'}`;
        return { notice: msg };
      }

      if (act.action === 'clear_cache') {
        const scope = String(payload.scope || 'backend').toLowerCase();
        if (scope === 'local') {
          await clearLocalDrafts().catch(() => { });
          return { notice: 'Đã dọn bộ nhớ nháp cục bộ (IndexedDB).' };
        }
        const cleared = await clearBackendCache().catch(() => null);
        return { notice: `Đã dọn cache Backend (${cleared?.cleared_assets ?? 0} asset).` };
      }

      if (act.action === 'navigate_route') {
        const target = String(payload.route || '/');
        const safePath =
          target === '/studio'
            ? `/studio/${encodeURIComponent(prevSnapshot.project_id)}`
            : target;
        navigate(safePath);
        return { notice: `Đang chuyển sang trang ${safePath}.` };
      }

      if (coachExecutorRef.current) {
        const res = await coachExecutorRef.current(act);
        return {
          notice: res?.notice || `Đã áp dụng đề xuất: ${act.label}`,
          snapshot: res?.revertable === false ? undefined : prevSnapshot,
        };
      }

      // Non-studio fallback: execute navigation, mix/track/structure/lyrics/mastering mutations directly cleanly
      if (act.action === 'switch_studio_mode') {
        const nextMode = payload.studio_mode === 'quick' ? 'quick' : 'pro';
        setStudioUiMeta((prev) => ({ ...prev, studioMode: nextMode }));
        navigate(`/studio/${encodeURIComponent(prevSnapshot.project_id)}`);
        return { notice: `Mở Studio ở chế độ ${nextMode.toUpperCase()}.` };
      }

      if (act.action === 'navigate_tab') {
        if (typeof payload.tab === 'string') {
          setStudioUiMeta((prev) => ({ ...prev, activeTab: payload.tab as string, studioMode: 'pro' }));
        }
        navigate(`/studio/${encodeURIComponent(prevSnapshot.project_id)}`);
        return { notice: `Đang mở Phòng thu DAW (${prevSnapshot.title || prevSnapshot.project_id}).` };
      }

      if (
        act.action === 'transport_control' ||
        act.action === 'auto_mix' ||
        act.action === 'auto_trim_vocal' ||
        act.action === 'separate_stems' ||
        act.action === 'regenerate_track' ||
        act.action === 'regenerate_song' ||
        act.action === 'export_project' ||
        act.action === 'save_checkpoint' ||
        act.action === 'open_publish_modal' ||
        act.action === 'open_collab_drawer' ||
        act.action === 'update_lyrics_lines' ||
        act.action === 'suggest_lyrics' ||
        act.action === 'rearrange_chords' ||
        act.action === 'apply_autotune' ||
        act.action === 'manage_track'
      ) {
        navigate(`/studio/${encodeURIComponent(prevSnapshot.project_id)}`);
        return { notice: `Đã mở Studio cho "${prevSnapshot.title || prevSnapshot.project_id}" — nhấn lại đề xuất để thực thi ngay trên Studio.` };
      }

      const next = updateProject((prev) => {
        if (act.action === 'set_automation') {
          const tid = String(payload.track_id || 'vocal').toLowerCase();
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
          const currTrack = prev.tracks[tid];
          if (!currTrack || points.length === 0) return prev;
          return {
            ...prev,
            tracks: {
              ...prev.tracks,
              [tid]: {
                ...currTrack,
                automation: {
                  ...(currTrack.automation || {}),
                  [param]: points,
                },
              },
            },
          };
        }
        if (act.action === 'set_mastering') {
          const ceiling =
            typeof payload.limiter_ceiling_db === 'number' && Number.isFinite(payload.limiter_ceiling_db)
              ? Math.min(-1.0, Math.max(-3.0, payload.limiter_ceiling_db))
              : prev.mastering.limiter_ceiling_db;
          const targetLufs =
            typeof payload.target_lufs === 'number' && Number.isFinite(payload.target_lufs)
              ? Math.max(-20, Math.min(-8, payload.target_lufs))
              : prev.mastering.target_lufs;
          return {
            ...prev,
            mastering: {
              ...prev.mastering,
              auto_mix_enabled:
                typeof payload.auto_mix_enabled === 'boolean'
                  ? payload.auto_mix_enabled
                  : prev.mastering.auto_mix_enabled,
              limiter_ceiling_db: ceiling,
              target_lufs: targetLufs,
            },
          };
        }

        if (act.action === 'apply_drum_groove') {
          const styleRaw = String(payload.style || 'pop').toLowerCase();
          const style: DrumGrooveStyle =
            styleRaw === 'trap' || styleRaw === 'lofi' || styleRaw === 'edm' || styleRaw === 'clear'
              ? styleRaw
              : 'pop';
          const bars = Math.max(4, prev.song_structure.total_bars || 8);
          const beats = getBeatsPerBar(prev.analysis.time_signature);
          const notes = generateDrumPattern(style, bars, beats);
          const drums = prev.tracks.drums;
          return {
            ...prev,
            tracks: {
              ...prev.tracks,
              drums: drums
                ? { ...drums, notes }
                : {
                  type: 'midi',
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
                },
            },
          };
        }

        if (act.action === 'humanize_track') {
          const tid = String(payload.track_id || 'harmony').toLowerCase();
          const tr = prev.tracks[tid];
          if (!tr || tr.type !== 'midi' || tr.locked || !tr.notes?.length) return prev;
          const swingPct =
            typeof payload.swing_pct === 'number' && Number.isFinite(payload.swing_pct)
              ? payload.swing_pct
              : 22;
          const velocityJitter =
            typeof payload.velocity_jitter === 'number' && Number.isFinite(payload.velocity_jitter)
              ? payload.velocity_jitter
              : 8;
          return {
            ...prev,
            tracks: {
              ...prev.tracks,
              [tid]: {
                ...tr,
                notes: humanizeMidiNotes(tr.notes, { swingPct, timingJitterBeats: 0.014, velocityJitter, seed: Date.now() }),
              },
            },
          };
        }

        if (act.action === 'transform_midi') {
          const tid = String(payload.track_id || 'harmony').toLowerCase();
          const tr = prev.tracks[tid];
          if (!tr || tr.type !== 'midi' || tr.locked) return prev;
          const op = String(payload.operation || 'revoice').toLowerCase();
          const pattern = String(payload.pattern || '');
          const beatsPerBar = getBeatsPerBar(prev.analysis.time_signature);
          const totalBars = Math.max(1, prev.song_structure.total_bars || 8);
          let nextNotes = tr.notes || [];
          if (op === 'arpeggiate') {
            const arpPat: ArpPattern =
              pattern === 'up' || pattern === 'down' || pattern === 'up_down' || pattern === 'broken_chill'
                ? pattern
                : 'broken_chill';
            nextNotes = generateArpeggioFromChords(prev.song_structure.chords || [], totalBars, beatsPerBar, arpPat, 0.5);
          } else if (op === 'drum_fill') {
            nextNotes = applyDrumTurnaroundFills(nextNotes, prev.song_structure.sections || [], beatsPerBar, prev.config.genre || 'Pop');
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
              [tid]: { ...tr, notes: nextNotes },
            },
          };
        }

        if (act.action === 'set_fx_rack') {
          const clampOpt = (val: unknown, min: number, max: number): number | undefined =>
            typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : undefined;

          const tid = typeof payload.track_id === 'string' && payload.track_id.trim()
            ? payload.track_id.trim().toLowerCase()
            : 'vocal';
          const currTrack = prev.tracks[tid];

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
        }

        if (act.action === 'set_track_mix') {
          const tid = String(payload.track_id || 'vocal').toLowerCase();
          const currTrack = prev.tracks[tid];
          if (!currTrack) return prev;
          const finiteNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
          return {
            ...prev,
            tracks: {
              ...prev.tracks,
              [tid]: {
                ...currTrack,
                volume: finiteNum(payload.volume) ? Math.max(0, Math.min(1.2, payload.volume as number)) : currTrack.volume,
                pan: finiteNum(payload.pan) ? Math.max(-1, Math.min(1, payload.pan as number)) : currTrack.pan,
                low_db: finiteNum(payload.low_db) ? Math.max(-12, Math.min(12, payload.low_db as number)) : currTrack.low_db ?? 0,
                mid_db: finiteNum(payload.mid_db) ? Math.max(-12, Math.min(12, payload.mid_db as number)) : currTrack.mid_db ?? 0,
                high_db: finiteNum(payload.high_db) ? Math.max(-12, Math.min(12, payload.high_db as number)) : currTrack.high_db ?? 0,
                reverb_send: finiteNum(payload.reverb_send) ? Math.max(0, Math.min(1, payload.reverb_send as number)) : currTrack.reverb_send ?? 0,
                delay_send: finiteNum(payload.delay_send) ? Math.max(0, Math.min(1, payload.delay_send as number)) : currTrack.delay_send ?? 0,
                mute: typeof payload.mute === 'boolean' ? payload.mute : currTrack.mute,
                solo: typeof payload.solo === 'boolean' ? payload.solo : currTrack.solo,
                locked: typeof payload.locked === 'boolean' ? payload.locked : currTrack.locked,
              },
            },
          };
        }

        if (act.action === 'edit_structure_and_dynamics') {
          let nextTs = prev.analysis.time_signature;
          if (payload.time_signature === '4/4' || payload.time_signature === '3/4' || payload.time_signature === '6/8') {
            nextTs = payload.time_signature;
          }
          let sections = [...prev.song_structure.sections];
          if (
            typeof payload.target_section === 'string' &&
            typeof payload.section_energy === 'number' &&
            Number.isFinite(payload.section_energy)
          ) {
            const target = payload.target_section.toLowerCase();
            const val = Math.max(0.1, Math.min(1, payload.section_energy));
            sections = sections.map((s) => (s.name.toLowerCase().includes(target) ? { ...s, energy: val } : s));
          }
          let totalBars = prev.song_structure.total_bars;
          if (typeof payload.add_section_name === 'string' && payload.add_section_name.trim()) {
            const rawBars = Number(payload.section_bars);
            const bars = Math.max(1, Math.min(16, Number.isFinite(rawBars) && rawBars > 0 ? rawBars : 4));
            const last = sections[sections.length - 1];
            const startBar = last ? last.start_bar + last.bars : 1;
            sections.push({ name: payload.add_section_name.trim(), start_bar: startBar, bars, energy: 0.85 });
            totalBars = Math.max(4, startBar + bars - 1);
          }
          return {
            ...prev,
            analysis: { ...prev.analysis, time_signature: nextTs },
            song_structure: { ...prev.song_structure, total_bars: totalBars, sections },
          };
        }

        const nextTitle =
          typeof payload.title === 'string' && payload.title.trim()
            ? payload.title.trim()
            : prev.title;
        return {
          ...prev,
          title: nextTitle,
          config: {
            ...prev.config,
            title: nextTitle,
            ...(typeof payload.genre === 'string' ? { genre: payload.genre } : {}),
            ...(typeof payload.mood === 'string' ? { mood: payload.mood } : {}),
          },
          analysis: {
            ...prev.analysis,
            ...(typeof payload.bpm === 'number'
              ? { bpm: Math.max(40, Math.min(220, Math.round(payload.bpm))), bpm_locked: true }
              : {}),
            ...(typeof payload.key === 'string' ? { detected_key: payload.key, key_locked: true } : {}),
            ...(typeof payload.scale === 'string' ? { detected_scale: payload.scale, key_locked: true } : {}),
          },
        };
      });
      await saveNow(true, next).catch(() => { });
      return { notice: `Đã cập nhật: ${act.label}`, snapshot: prevSnapshot };
    },
    [clearLocalDrafts, loadProjectIntoSession, saveNow, updateProject]
  );

  return (
    <ProjectContext.Provider
      value={{
        project,
        setProject,
        updateProject,
        loadProjectIntoSession,
        resetProject,
        saveNow,
        autoSaveStatus,
        syncError,
        lastSavedAt,
        restorableDraft,
        dismissRestorePrompt,
        acceptRestoreDraft,
        discardDraftById,
        clearLocalDrafts,
        copilotOpen,
        setCopilotOpen,
        latestFitCheck,
        setLatestFitCheck,
        studioUiMeta,
        setStudioUiMeta,
        registerCoachExecutor,
        executeGlobalCoachAction,
      }}
    >
      {children}
    </ProjectContext.Provider>
  );
}

export function useProjectSession(): ProjectContextValue {
  const ctx = useContext(ProjectContext);
  if (!ctx) {
    throw new Error('useProjectSession must be used inside <ProjectProvider>');
  }
  return ctx;
}
