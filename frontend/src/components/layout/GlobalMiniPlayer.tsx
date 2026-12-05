import { Link } from 'react-router-dom';
import {
  ExternalLink,
  Loader2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { usePlayback } from '@/components/providers/PlaybackProvider';
import { TrackArtwork } from '@/components/shared/TrackArtwork';
import { estimateReleaseDurationSec } from '@/lib/music/presets';

function formatMmSs(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export default function GlobalMiniPlayer() {
  const {
    activeRelease,
    queue,
    isPlaying,
    currentTimeSec,
    durationSec,
    volume,
    muted,
    loadingAudio,
    audioError,
    togglePlay,
    seekTo,
    playNext,
    playPrev,
    setVolume,
    toggleMute,
    closePlayer,
  } = usePlayback();

  if (!activeRelease) return null;

  const queueIdx = queue.findIndex((item) => item.share_slug === activeRelease.share_slug);
  const effectiveDurationSec =
    Number.isFinite(durationSec) && durationSec > 0
      ? durationSec
      : estimateReleaseDurationSec(activeRelease);
  const maxDur = Math.max(0.1, effectiveDurationSec || 1);

  return (
    <aside
      data-testid="global-mini-player"
      aria-label="Trình phát Master toàn cục"
      className="shrink-0 border-t border-white/10 bg-[#14171e]/95 px-3 py-2 backdrop-blur-md sm:px-5"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2.5 sm:flex-nowrap sm:gap-4">
        {/* Track Identity */}
        <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:max-w-[260px]">
          <Link
            to={`/share/${encodeURIComponent(activeRelease.share_slug)}`}
            aria-label={`Mở ${activeRelease.title}`}
            className="shrink-0"
          >
            <TrackArtwork
              title={activeRelease.title}
              genre={activeRelease.genre}
              seed={activeRelease.share_slug}
              size="sm"
              isPlaying={isPlaying}
            />
          </Link>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <Link
                to={`/share/${encodeURIComponent(activeRelease.share_slug)}`}
                className="truncate text-xs font-bold text-white hover:text-amber-300"
              >
                {activeRelease.title}
              </Link>
              <span className="hidden rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-amber-300 sm:inline-block">
                {activeRelease.master_format}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              {activeRelease.owner_id ? (
                <Link
                  to={`/creators/${encodeURIComponent(activeRelease.owner_id)}`}
                  className="truncate hover:text-amber-300 hover:underline"
                >
                  {activeRelease.artist}
                </Link>
              ) : (
                <span className="truncate">{activeRelease.artist}</span>
              )}
              {queue.length > 1 && queueIdx >= 0 && (
                <span className="shrink-0 font-mono text-[10px] text-slate-400">
                  · {queueIdx + 1}/{queue.length}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Center Transport & Scrubber */}
        <div className="order-3 flex w-full flex-col items-center gap-1 sm:order-2 sm:max-w-md sm:flex-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={queue.length <= 1}
              onClick={playPrev}
              aria-label="Bài trước"
              title="Bài trước"
              className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-35"
            >
              <SkipBack className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              data-testid="mini-player-toggle-btn"
              aria-label={isPlaying ? 'Tạm dừng phát' : 'Phát nhạc'}
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-amber-500 text-slate-950 shadow transition hover:bg-amber-400"
            >
              {loadingAudio ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="ml-0.5 h-4 w-4 fill-current" />
              )}
            </button>
            <button
              type="button"
              disabled={queue.length <= 1}
              onClick={playNext}
              aria-label="Bài tiếp theo"
              title="Bài tiếp theo"
              className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-full text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-35"
            >
              <SkipForward className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex w-full items-center gap-2 font-mono text-[10px] tabular-nums text-slate-300">
            <span className="w-8 text-right">{formatMmSs(currentTimeSec)}</span>
            <input
              id="mini-player-seek"
              name="miniPlayerSeek"
              aria-label="Tua thời lượng phát"
              type="range"
              min={0}
              max={maxDur}
              step={0.1}
              value={Math.min(maxDur, currentTimeSec)}
              onChange={(e) => seekTo(Number(e.target.value))}
              className="h-1.5 min-h-[24px] flex-1 cursor-pointer accent-amber-400"
            />
            <span className="w-8">{effectiveDurationSec > 0 ? formatMmSs(effectiveDurationSec) : '--:--'}</span>
          </div>
        </div>

        {/* Volume & Actions */}
        <div className="order-2 flex items-center gap-2 sm:order-3">
          <div className="hidden items-center gap-1.5 md:flex">
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? 'Bật tiếng trình phát' : 'Tắt tiếng trình phát'}
              className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded text-slate-300 hover:bg-white/10 hover:text-white"
            >
              {muted || volume <= 0.01 ? (
                <VolumeX className="h-4 w-4 text-rose-300" />
              ) : (
                <Volume2 className="h-4 w-4 text-slate-200" />
              )}
            </button>
            <input
              id="mini-player-volume"
              name="miniPlayerVolume"
              aria-label="Âm lượng trình phát"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="h-1.5 min-h-[24px] w-20 cursor-pointer accent-sky-400"
            />
          </div>

          <Link
            to={`/share/${encodeURIComponent(activeRelease.share_slug)}`}
            aria-label="Mở trang chi tiết bài hát"
            title="Mở trang chi tiết & bình luận"
            className="inline-flex min-h-[28px] items-center gap-1 rounded border border-white/15 bg-[#1d222b] px-2 py-1 text-[11px] font-semibold text-sky-300 hover:border-sky-400/50 hover:text-sky-200"
          >
            <span className="hidden lg:inline">Chi tiết</span>
            <ExternalLink className="h-3 w-3" />
          </Link>

          <button
            type="button"
            onClick={closePlayer}
            aria-label="Đóng trình phát"
            title="Đóng trình phát"
            className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {audioError && (
          <p className="w-full truncate text-[11px] text-rose-400" role="alert">
            {audioError}
          </p>
        )}
      </div>
    </aside>
  );
}
