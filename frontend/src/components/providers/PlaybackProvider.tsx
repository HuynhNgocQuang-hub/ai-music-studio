import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getPublicShareAudioUrl } from '@/lib/api/client';
import { getAudioEngine } from '@/lib/audio/player';
import type { PublishedRelease } from '@/types/project';

interface PlaybackContextValue {
  activeRelease: PublishedRelease | null;
  queue: PublishedRelease[];
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  loadingAudio: boolean;
  audioError: string | null;
  playRelease: (release: PublishedRelease, nextQueue?: PublishedRelease[]) => void;
  seekReleaseAt: (release: PublishedRelease, timestampSec: number, nextQueue?: PublishedRelease[]) => void;
  togglePlay: () => void;
  pause: () => void;
  seekTo: (sec: number) => void;
  playNext: () => void;
  playPrev: () => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  closePlayer: () => void;
}

const PlaybackContext = createContext<PlaybackContextValue | null>(null);

export function PlaybackProvider({ children }: { children: React.ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeSlugRef = useRef<string | null>(null);
  const activeReleaseRef = useRef<PublishedRelease | null>(null);
  const audioErrorRef = useRef<string | null>(null);
  const queueRef = useRef<PublishedRelease[]>([]);
  const pendingSeekRef = useRef<number | null>(null);
  const prevEnginePlayingRef = useRef<boolean>(false);

  const [activeRelease, setActiveRelease] = useState<PublishedRelease | null>(null);
  const [queue, setQueue] = useState<PublishedRelease[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [volume, setVolumeState] = useState(0.9);
  const [muted, setMuted] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  queueRef.current = queue;
  activeReleaseRef.current = activeRelease;
  activeSlugRef.current = activeRelease?.share_slug ?? null;
  audioErrorRef.current = audioError;

  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  volumeRef.current = volume;
  mutedRef.current = muted;

  const ensureAudio = useCallback((): HTMLAudioElement | null => {
    if (typeof window === 'undefined') return null;
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = 'metadata';
      audio.volume = volumeRef.current;
      audio.muted = mutedRef.current;
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const loadAndPlay = useCallback(
    (release: PublishedRelease, seekSec?: number) => {
      const audio = ensureAudio();
      if (!audio) return;
      const targetSlug = release.share_slug;
      const src = getPublicShareAudioUrl(targetSlug);
      const needsReload =
        audio.dataset.shareSlug !== targetSlug ||
        Boolean(audio.error) ||
        Boolean(audioErrorRef.current) ||
        !audio.getAttribute('src');

      setAudioError(null);
      audioErrorRef.current = null;
      setActiveRelease(release);
      activeReleaseRef.current = release;
      activeSlugRef.current = targetSlug;

      if (needsReload) {
        setLoadingAudio(true);
        setCurrentTimeSec(seekSec ?? 0);
        setDurationSec(0);
        pendingSeekRef.current = typeof seekSec === 'number' ? Math.max(0, seekSec) : null;
        audio.dataset.shareSlug = targetSlug;
        audio.src = src;
        audio.load();
      } else if (typeof seekSec === 'number') {
        audio.currentTime = Math.max(0, seekSec);
        setCurrentTimeSec(audio.currentTime);
      }

      // Pause Studio DAW engine when global Showcase player starts
      const dawEngine = getAudioEngine();
      if (dawEngine.getSnapshot().isPlaying) {
        dawEngine.pause();
      }

      void audio
        .play()
        .then(() => {
          if (activeSlugRef.current === targetSlug) {
            setIsPlaying(true);
            setLoadingAudio(false);
          }
        })
        .catch(() => {
          if (activeSlugRef.current === targetSlug) {
            setIsPlaying(false);
            setLoadingAudio(false);
          }
        });
    },
    [ensureAudio]
  );

  const playNext = useCallback(() => {
    const list = queueRef.current;
    if (list.length === 0) return;
    const idx = list.findIndex((item) => item.share_slug === activeSlugRef.current);
    const nextIdx = idx >= 0 ? (idx + 1) % list.length : 0;
    loadAndPlay(list[nextIdx], 0);
  }, [loadAndPlay]);

  const playPrev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTimeSec(0);
      return;
    }
    const list = queueRef.current;
    if (list.length === 0) return;
    const idx = list.findIndex((item) => item.share_slug === activeSlugRef.current);
    const prevIdx = idx >= 0 ? (idx - 1 + list.length) % list.length : 0;
    loadAndPlay(list[prevIdx], 0);
  }, [loadAndPlay]);

  useEffect(() => {
    const audio = ensureAudio();
    if (!audio) return;

    const onLoadedMetadata = () => {
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      setDurationSec(dur);
      setLoadingAudio(false);
      if (pendingSeekRef.current !== null) {
        const clamped = dur > 0 ? Math.min(dur, Math.max(0, pendingSeekRef.current)) : Math.max(0, pendingSeekRef.current);
        audio.currentTime = clamped;
        setCurrentTimeSec(clamped);
        pendingSeekRef.current = null;
      }
    };
    const onTimeUpdate = () => setCurrentTimeSec(audio.currentTime || 0);
    const onPlay = () => {
      setAudioError(null);
      audioErrorRef.current = null;
      setIsPlaying(true);
      setLoadingAudio(false);
    };
    const onPause = () => setIsPlaying(false);
    const onEnded = () => {
      const list = queueRef.current;
      if (list.length > 1) {
        playNext();
      } else {
        setIsPlaying(false);
      }
    };
    const onError = () => {
      if (!activeSlugRef.current || !audio.dataset.shareSlug || !audio.getAttribute('src')) {
        return;
      }
      setLoadingAudio(false);
      setIsPlaying(false);
      const errMsg = 'Không thể tải luồng audio Master từ máy chủ.';
      audioErrorRef.current = errMsg;
      setAudioError(errMsg);
    };

    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('durationchange', onLoadedMetadata);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('durationchange', onLoadedMetadata);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, [ensureAudio, playNext]);

  // Pause global stream automatically when Studio/Wizard WebAudio transport starts playing
  useEffect(() => {
    const engine = getAudioEngine();
    prevEnginePlayingRef.current = engine.getSnapshot().isPlaying;
    return engine.subscribe((snap) => {
      const started = !prevEnginePlayingRef.current && snap.isPlaying;
      prevEnginePlayingRef.current = snap.isPlaying;
      if (started && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
        setIsPlaying(false);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      activeSlugRef.current = null;
      if (audioRef.current) {
        audioRef.current.pause();
        delete audioRef.current.dataset.shareSlug;
        audioRef.current.removeAttribute('src');
        audioRef.current.load();
        audioRef.current = null;
      }
    };
  }, []);

  const playRelease = useCallback(
    (release: PublishedRelease, nextQueue?: PublishedRelease[]) => {
      if (nextQueue && nextQueue.length > 0) {
        setQueue(nextQueue);
        queueRef.current = nextQueue;
      } else if (!queueRef.current.some((q) => q.share_slug === release.share_slug)) {
        const merged = [release, ...queueRef.current.filter((q) => q.share_slug !== release.share_slug)];
        setQueue(merged);
        queueRef.current = merged;
      }

      const audio = ensureAudio();
      if (
        activeSlugRef.current === release.share_slug &&
        audio &&
        audio.dataset.shareSlug === release.share_slug &&
        !audio.error &&
        !audioErrorRef.current &&
        Boolean(audio.getAttribute('src'))
      ) {
        if (audio.paused) {
          setAudioError(null);
          const dawEngine = getAudioEngine();
          if (dawEngine.getSnapshot().isPlaying) dawEngine.pause();
          void audio.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
        } else {
          audio.pause();
          setIsPlaying(false);
        }
        return;
      }
      loadAndPlay(release);
    },
    [ensureAudio, loadAndPlay]
  );

  const seekReleaseAt = useCallback(
    (release: PublishedRelease, timestampSec: number, nextQueue?: PublishedRelease[]) => {
      if (nextQueue && nextQueue.length > 0) {
        setQueue(nextQueue);
        queueRef.current = nextQueue;
      }
      loadAndPlay(release, Math.max(0, timestampSec));
    },
    [loadAndPlay]
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !activeSlugRef.current) return;
    if (audio.error || audioErrorRef.current || !audio.getAttribute('src')) {
      if (activeReleaseRef.current) {
        loadAndPlay(activeReleaseRef.current);
      }
      return;
    }
    if (audio.paused) {
      setAudioError(null);
      const dawEngine = getAudioEngine();
      if (dawEngine.getSnapshot().isPlaying) dawEngine.pause();
      void audio.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, [loadAndPlay]);

  const pause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    setIsPlaying(false);
  }, []);

  const seekTo = useCallback((sec: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const rawClamped = Math.max(0, sec);
    const hasMeta = audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0;
    if (!hasMeta) {
      pendingSeekRef.current = rawClamped;
      setCurrentTimeSec(rawClamped);
      return;
    }
    const clamped = Math.min(audio.duration, rawClamped);
    audio.currentTime = clamped;
    setCurrentTimeSec(clamped);
  }, []);

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setVolumeState(clamped);
    setMuted(clamped <= 0.001);
    if (audioRef.current) {
      audioRef.current.volume = clamped;
      audioRef.current.muted = clamped <= 0.001;
    }
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (audioRef.current) {
        audioRef.current.muted = next;
      }
      return next;
    });
  }, []);

  const closePlayer = useCallback(() => {
    activeSlugRef.current = null;
    activeReleaseRef.current = null;
    audioErrorRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      delete audioRef.current.dataset.shareSlug;
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    setActiveRelease(null);
    pendingSeekRef.current = null;
    setLoadingAudio(false);
    setIsPlaying(false);
    setCurrentTimeSec(0);
    setDurationSec(0);
    setAudioError(null);
  }, []);

  return (
    <PlaybackContext.Provider
      value={{
        activeRelease,
        queue,
        isPlaying,
        currentTimeSec,
        durationSec,
        volume,
        muted,
        loadingAudio,
        audioError,
        playRelease,
        seekReleaseAt,
        togglePlay,
        pause,
        seekTo,
        playNext,
        playPrev,
        setVolume,
        toggleMute,
        closePlayer,
      }}
    >
      {children}
    </PlaybackContext.Provider>
  );
}

export function usePlayback(): PlaybackContextValue {
  const ctx = useContext(PlaybackContext);
  if (!ctx) {
    throw new Error('usePlayback must be used inside PlaybackProvider');
  }
  return ctx;
}
