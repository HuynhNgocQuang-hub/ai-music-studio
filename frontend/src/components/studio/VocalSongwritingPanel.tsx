import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Mic,
  Music2,
  Play,
  Sliders,
  Sparkles,
  Square,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import type { ProjectState, SongSection } from '@/types/project';
import { getBeatsPerBar } from '@/lib/music/presets';

export type OverdubAnchorMode = 'playhead' | 'loop' | 'bar1';

export const STUDIO_GEMINI_VOICES = [
  { id: 'Aoede', label: 'Aoede (Nữ ấm)' },
  { id: 'Kore', label: 'Kore (Nữ sáng)' },
  { id: 'Puck', label: 'Puck (Trẻ trung)' },
  { id: 'Charon', label: 'Charon (Nam trầm)' },
  { id: 'Fenrir', label: 'Fenrir (Nam mạnh)' },
] as const;

export interface ComputedCueSection extends SongSection {
  endBar: number;
  startSec: number;
  endSec: number;
  coachingHint: string;
}

export function formatTimeMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getSectionCoachingHint(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('intro')) {
    return 'Nhạc dạo mở đầu — giữ không gian chill, chuẩn bị lấy hơi cuối đoạn';
  }
  if (lower.includes('pre')) {
    return 'Đoạn nối (Pre-Chorus) — đẩy cảm xúc tăng dần trước khi vào điệp khúc';
  }
  if (lower.includes('chorus') || lower.includes('hook') || lower.includes('điệp khúc')) {
    return 'Điệp khúc / Hook — điểm sáng cao trào, hát/rap rõ chữ và nhấn giai điệu';
  }
  if (lower.includes('bridge')) {
    return 'Đoạn chuyển (Bridge) — đổi nhịp thở / flow mới tạo bất ngờ';
  }
  if (lower.includes('outro')) {
    return 'Đoạn kết (Outro) — ngân nhẹ, nói ad-lib hoặc để Piano tự fade out';
  }
  return 'Vào lời chính (Verse) — kể chuyện tự nhiên, giữ đúng nhịp trống & piano';
}

export function computeSectionCues(project: ProjectState): ComputedCueSection[] {
  const bpm = Math.max(40, Math.min(220, project.analysis.bpm || 100));
  const beatsPerBar = Math.max(1, getBeatsPerBar(project.analysis.time_signature));
  const secPerBar = (beatsPerBar * 60) / bpm;
  const totalBars = Math.max(4, project.song_structure.total_bars || 16);

  const rawSections =
    project.song_structure.sections && project.song_structure.sections.length > 0
      ? project.song_structure.sections
      : [
          {
            name: 'Intro',
            start_bar: 1,
            bars: Math.min(4, totalBars),
            energy: 0.35,
            has_user_motif: false,
          },
          {
            name: 'Verse 1',
            start_bar: Math.min(totalBars, 5),
            bars: Math.max(4, Math.floor(totalBars * 0.35)),
            energy: 0.6,
            has_user_motif: false,
          },
          {
            name: 'Chorus',
            start_bar: Math.min(totalBars, 5 + Math.max(4, Math.floor(totalBars * 0.35))),
            bars: Math.max(4, totalBars - 4 - Math.max(4, Math.floor(totalBars * 0.35))),
            energy: 0.9,
            has_user_motif: true,
          },
        ];

  return rawSections.map((sec) => {
    const startBar = Math.max(1, sec.start_bar || 1);
    const barsCount = Math.max(1, sec.bars || 4);
    const endBar = Math.min(totalBars, startBar + barsCount - 1);
    const startSec = (startBar - 1) * secPerBar;
    const endSec = endBar * secPerBar;
    return {
      ...sec,
      start_bar: startBar,
      bars: barsCount,
      endBar,
      startSec,
      endSec,
      coachingHint: getSectionCoachingHint(sec.name),
    };
  });
}

interface VocalSongwritingPanelProps {
  project: ProjectState;
  currentBar: number;
  loopStartBar: number;
  isOverdubbing: boolean;
  countInBeatLeft: number | null;
  overdubAnchorMode: OverdubAnchorMode;
  countInBars: 0 | 1 | 2;
  selectedMicId: string;
  micDevices: MediaDeviceInfo[];
  overdubOffsetMs: number;
  autoLatencyMs: number;
  clipUploadBusy: boolean;
  lyricLoading: boolean;
  aiSynthBusy: boolean;
  selectedVoice: string;
  onChangeAnchorMode: (mode: OverdubAnchorMode) => void;
  onChangeCountInBars: (bars: 0 | 1 | 2) => void;
  onChangeMicId: (id: string) => void;
  onChangeOffsetMs: (ms: number) => void;
  onChangeVoice: (voice: string) => void;
  onStartSyncedOverdub: (explicitStartBar?: number) => void;
  onUploadVocalClip: (file: File, explicitStartBar?: number) => void;
  onSeekAndPlaySection: (startBar: number) => void;
  onSuggestLyricsForSection: (sectionName: string, startBar: number) => void;
  onSynthesizeAiVocal: (text: string, startBar: number, voice?: string) => void;
}

export default function VocalSongwritingPanel({
  project,
  currentBar,
  loopStartBar,
  isOverdubbing,
  countInBeatLeft,
  overdubAnchorMode,
  countInBars,
  selectedMicId,
  micDevices,
  overdubOffsetMs,
  autoLatencyMs,
  clipUploadBusy,
  lyricLoading,
  aiSynthBusy,
  selectedVoice,
  onChangeAnchorMode,
  onChangeCountInBars,
  onChangeMicId,
  onChangeOffsetMs,
  onChangeVoice,
  onStartSyncedOverdub,
  onUploadVocalClip,
  onSeekAndPlaySection,
  onSuggestLyricsForSection,
  onSynthesizeAiVocal,
}: VocalSongwritingPanelProps) {
  const vocalFileInputRef = useRef<HTMLInputElement | null>(null);
  const [customPhrase, setCustomPhrase] = useState(
    'Đêm buông nhẹ trên phím đàn, lắng nghe nhịp tim khẽ ngân'
  );
  const maxCustomBars = Math.max(1, project.song_structure.total_bars || 64);
  const [customStartBar, setCustomStartBar] = useState<number>(() =>
    Math.min(5, Math.max(1, project.song_structure.total_bars || 4))
  );

  useEffect(() => {
    setCustomStartBar((curr) => (curr > maxCustomBars ? maxCustomBars : curr));
  }, [maxCustomBars]);

  const cues = useMemo(() => computeSectionCues(project), [project]);
  const beatsPerBar = getBeatsPerBar(project.analysis.time_signature);
  const vocalLocked = Boolean(project.tracks.vocal?.locked);
  const totalSec = useMemo(() => {
    if (cues.length === 0) return 0;
    return cues[cues.length - 1].endSec;
  }, [cues]);

  const resolvedAnchorBar =
    overdubAnchorMode === 'loop'
      ? Math.max(1, loopStartBar)
      : overdubAnchorMode === 'playhead'
        ? Math.max(1, currentBar)
        : 1;

  const getSectionLyricsText = (sec: ComputedCueSection): string => {
    const matched = (project.lyrics.lines || []).filter(
      (line) =>
        line.text.trim().length > 0 &&
        ((line.section && line.section.toLowerCase() === sec.name.toLowerCase()) ||
          (line.bar >= sec.start_bar && line.bar <= sec.endBar))
    );
    if (matched.length > 0) {
      return matched.map((m) => m.text.trim()).join('. ');
    }
    return customPhrase.trim() || `Giai điệu ${project.config.genre} nhẹ nhàng cho đoạn ${sec.name}`;
  };

  return (
    <div className="space-y-3 rounded-xl border border-white/10 bg-[#11141c] p-3 text-slate-200 max-w-full min-w-0">
      {/* 1. Vocal Recording Booth + Latency/Anchor Controls */}
      <div className="space-y-2.5 rounded-lg border border-rose-500/25 bg-[#161a24] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Mic className="h-4 w-4 shrink-0 text-rose-400" />
            <div className="min-w-0">
              <p className="text-xs font-bold text-white">
                Vocal Booth &amp; Hát Đè Đồng Bộ Beat
              </p>
              <p className="text-[10px] text-slate-400">
                Chọn điểm vào bar, bật Count-in đếm nhịp, bù trễ phần cứng ({autoLatencyMs}ms auto) hoặc tải file vocal ngoài.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {countInBeatLeft !== null && (
              <span className="rounded-full border border-amber-400/50 bg-amber-500/20 px-2.5 py-0.5 font-mono text-[11px] font-bold text-amber-200 tabular-nums">
                Đếm nhịp: {countInBeatLeft}
              </span>
            )}
            <button
              type="button"
              disabled={vocalLocked && !isOverdubbing && countInBeatLeft === null}
              onClick={() => onStartSyncedOverdub(resolvedAnchorBar)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-bold transition disabled:opacity-50 ${
                isOverdubbing
                  ? 'bg-rose-600 text-white animate-pulse'
                  : 'bg-rose-500 text-white hover:bg-rose-400'
              }`}
            >
              {isOverdubbing ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
              <span>
                {isOverdubbing
                  ? 'Dừng Thu Mic'
                  : countInBeatLeft !== null
                    ? 'Hủy đếm nhịp'
                    : `Thu Mic tại Bar ${resolvedAnchorBar}`}
              </span>
            </button>

            <input
              ref={vocalFileInputRef}
              type="file"
              accept="audio/*"
              disabled={clipUploadBusy || vocalLocked}
              aria-label="Tải file vocal ngoài vào Timeline"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) onUploadVocalClip(file, resolvedAnchorBar);
              }}
            />
            <button
              type="button"
              disabled={clipUploadBusy || vocalLocked}
              onClick={() => vocalFileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{clipUploadBusy ? 'Đang tải...' : '+ Tải Vocal Ngoài'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block space-y-1 text-[10px] text-slate-400">
            <span className="font-semibold uppercase tracking-wide">Điểm bắt đầu thu</span>
            <select
              id="studio-overdub-anchor"
              value={overdubAnchorMode}
              onChange={(e) => onChangeAnchorMode(e.target.value as OverdubAnchorMode)}
              className="w-full rounded-md border border-white/15 bg-[#0b0d11] px-2 py-1 text-[11px] text-white"
            >
              <option value="playhead">Tại Playhead (Bar {currentBar})</option>
              <option value="loop">Đầu vùng Loop (Bar {loopStartBar})</option>
              <option value="bar1">Đầu bài hát (Bar 1)</option>
            </select>
          </label>

          <label className="block space-y-1 text-[10px] text-slate-400">
            <span className="font-semibold uppercase tracking-wide">Đếm nhịp (Count-in)</span>
            <select
              id="studio-overdub-countin"
              value={countInBars}
              onChange={(e) => onChangeCountInBars(Number(e.target.value) as 0 | 1 | 2)}
              className="w-full rounded-md border border-white/15 bg-[#0b0d11] px-2 py-1 text-[11px] text-white"
            >
              <option value={0}>0 Bar (Thu ngay)</option>
              <option value={1}>1 Bar (Đếm {beatsPerBar} phách)</option>
              <option value={2}>2 Bars (Đếm {beatsPerBar * 2} phách)</option>
            </select>
          </label>

          <label className="block space-y-1 text-[10px] text-slate-400">
            <span className="font-semibold uppercase tracking-wide">Thiết bị Micro</span>
            <select
              id="studio-mic-select"
              value={selectedMicId}
              disabled={isOverdubbing}
              onChange={(e) => onChangeMicId(e.target.value)}
              className="w-full rounded-md border border-white/15 bg-[#0b0d11] px-2 py-1 text-[11px] text-white disabled:opacity-50"
            >
              {micDevices.length === 0 ? (
                <option value="">Microphone mặc định</option>
              ) : (
                micDevices.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Microphone ${idx + 1}`}
                  </option>
                ))
              )}
            </select>
          </label>

          <label className="block space-y-1 text-[10px] text-slate-400">
            <span className="flex items-center justify-between font-semibold uppercase tracking-wide">
              <span>Bù trễ (Offset ms)</span>
              <span className="font-mono text-cyan-300">{overdubOffsetMs}ms</span>
            </span>
            <div className="flex items-center gap-1.5">
              <Sliders className="h-3 w-3 shrink-0 text-slate-400" />
              <input
                id="studio-overdub-offset"
                type="range"
                min={-400}
                max={400}
                step={5}
                value={overdubOffsetMs}
                onChange={(e) => onChangeOffsetMs(Number(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>
          </label>
        </div>
      </div>

      {/* 2. Songwriting Beat-Entry Map (Sections + Timestamps) */}
      <div className="space-y-2 rounded-lg border border-amber-500/25 bg-[#161a24] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Music2 className="h-3.5 w-3.5 text-amber-400" />
            <span className="text-xs font-bold text-white">
              Bản Đồ Khoảng Vào Beat ({project.analysis.bpm} BPM • {project.song_structure.total_bars || 16} Bars ≈ {formatTimeMmSs(totalSec)})
            </span>
          </div>
          <span className="text-[10px] text-amber-200/80">
            Chọn đúng khoảng để tự viết lời, thu mic hoặc nhờ AI hát nháp
          </span>
        </div>

        <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
          {cues.map((sec, idx) => {
            const isActive = currentBar >= sec.start_bar && currentBar <= sec.endBar;
            return (
              <div
                key={`${sec.name}_${sec.start_bar}_${idx}`}
                className={`flex flex-col justify-between gap-1.5 rounded-lg border p-2 transition ${
                  isActive
                    ? 'border-amber-400/60 bg-amber-500/15'
                    : 'border-white/10 bg-[#0d1017]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {sec.name}
                    </span>
                    <span className="font-mono text-[10px] font-semibold text-cyan-300 tabular-nums">
                      Bar {sec.start_bar}–{sec.endBar}
                    </span>
                    <span className="font-mono text-[10px] text-emerald-300 tabular-nums">
                      {formatTimeMmSs(sec.startSec)}–{formatTimeMmSs(sec.endSec)}
                    </span>
                  </div>
                  {isActive && (
                    <span className="rounded-full bg-amber-400 px-1.5 py-0.5 text-[9px] font-bold text-slate-950">
                      Đang phát
                    </span>
                  )}
                </div>

                <p className="text-[10px] text-slate-400">{sec.coachingHint}</p>

                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSeekAndPlaySection(sec.start_bar)}
                    className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-slate-200 hover:bg-white/10"
                  >
                    <Play className="h-2.5 w-2.5" />
                    <span>Nghe</span>
                  </button>
                  <button
                    type="button"
                    disabled={vocalLocked || isOverdubbing || countInBeatLeft !== null}
                    onClick={() => onStartSyncedOverdub(sec.start_bar)}
                    className="inline-flex items-center gap-1 rounded border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                  >
                    <Mic className="h-2.5 w-2.5" />
                    <span>Thu tại Bar {sec.start_bar}</span>
                  </button>
                  <button
                    type="button"
                    disabled={lyricLoading}
                    onClick={() => onSuggestLyricsForSection(sec.name, sec.start_bar)}
                    className="inline-flex items-center gap-1 rounded border border-violet-500/35 bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-50"
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    <span>AI Viết lời</span>
                  </button>
                  <button
                    type="button"
                    disabled={aiSynthBusy || vocalLocked}
                    onClick={() =>
                      onSynthesizeAiVocal(getSectionLyricsText(sec), sec.start_bar, selectedVoice)
                    }
                    className="inline-flex items-center gap-1 rounded border border-cyan-500/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                  >
                    <Volume2 className="h-2.5 w-2.5" />
                    <span>AI Hát thử</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. Custom AI Voice Synthesis (Gemini 3.8 Flash TTS -> Track Vocal) */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-violet-500/25 bg-[#161a24] p-2.5">
        <select
          id="studio-ai-vocal-voice"
          aria-label="Giọng hát AI Gemini"
          value={selectedVoice}
          onChange={(e) => onChangeVoice(e.target.value)}
          className="rounded-md border border-white/15 bg-[#0b0d11] px-2.5 py-1 text-[11px] font-semibold text-white"
        >
          {STUDIO_GEMINI_VOICES.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
        <input
          id="studio-ai-vocal-phrase"
          type="text"
          aria-label="Câu hát để AI hát thử"
          value={customPhrase}
          onChange={(e) => setCustomPhrase(e.target.value)}
          placeholder="Nhập câu hát để Gemini AI hát thử lên track Vocal..."
          className="min-w-[180px] flex-1 rounded-md border border-white/15 bg-[#0b0d11] px-2.5 py-1 text-[11px] text-white"
        />
        <label className="flex items-center gap-1 text-[10px] text-slate-400">
          <span>Bar</span>
          <input
            type="number"
            min={1}
            max={maxCustomBars}
            value={customStartBar}
            onChange={(e) =>
              setCustomStartBar(
                Math.max(1, Math.min(maxCustomBars, Number(e.target.value) || 1))
              )
            }
            className="w-12 rounded-md border border-white/15 bg-[#0b0d11] px-1.5 py-1 text-center font-mono text-[11px] text-white"
          />
        </label>
        <button
          type="button"
          disabled={aiSynthBusy || vocalLocked || !customPhrase.trim()}
          onClick={() => onSynthesizeAiVocal(customPhrase, customStartBar, selectedVoice)}
          className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-violet-500 disabled:opacity-50"
        >
          <Wand2 className="h-3.5 w-3.5" />
          <span>{aiSynthBusy ? 'AI Đang hát...' : 'AI Hát Thử Câu Này'}</span>
        </button>
      </div>
    </div>
  );
}
