import { useRef, useState } from 'react';
import { getAudioEngine } from '@/lib/audio/player';
import type { AudioTrackState, MidiTrackState, ProjectState } from '@/types/project';
import type { ChannelFxPatch } from '../ConsoleMixerPanel';
import { CHANNEL_ACCENT, dbToSegmentCount } from './meterUtils';

type ChannelTrack = AudioTrackState | MidiTrackState;

interface MixerChannelStripProps {
  trackId: string;
  track: ChannelTrack;
  instruments: string[];
  channelPeakDb: number;
  isPlaying: boolean;
  onToggleTrackFlag: (trackId: string, field: 'mute' | 'solo') => void;
  onMutateWithUndo: (updater: (prev: ProjectState) => ProjectState) => void;
  onUpdateProject?: (updater: (prev: ProjectState) => ProjectState) => void;
  onChannelEq: (
    trackId: string,
    eqPatch: { lowDb?: number; midDb?: number; highDb?: number },
    withUndo?: boolean
  ) => void;
  onChannelSend: (
    trackId: string,
    sendPatch: { reverbSend?: number; delaySend?: number },
    withUndo?: boolean
  ) => void;
  onChannelFx?: (trackId: string, fxPatch: ChannelFxPatch, withUndo?: boolean) => void;
  onTrackVolumePan: (trackId: string, field: 'volume' | 'pan', value: number) => void;
}

export default function MixerChannelStrip({
  trackId,
  track,
  instruments,
  channelPeakDb,
  isPlaying,
  onToggleTrackFlag,
  onMutateWithUndo,
  onUpdateProject,
  onChannelEq,
  onChannelSend,
  onChannelFx,
  onTrackVolumePan,
}: MixerChannelStripProps) {
  const [fxOpen, setFxOpen] = useState(false);
  const fxDragOriginRef = useRef<ChannelFxPatch | null>(null);
  const fxDragLatestRef = useRef<ChannelFxPatch | null>(null);
  const volPct = Math.round((track.volume ?? 0.85) * 100);
  const panVal = Math.round((track.pan ?? 0) * 100);
  const approxDb = volPct <= 0 ? '-∞ dB' : `${(20 * Math.log10(volPct / 100)).toFixed(1)} dB`;
  const litSegments = track.mute || !isPlaying ? 0 : dbToSegmentCount(channelPeakDb, 12);
  const stripAccent = CHANNEL_ACCENT[trackId] || 'bg-indigo-400';
  const eq = {
    lowDb: Math.round(track.low_db ?? 0),
    midDb: Math.round(track.mid_db ?? 0),
    highDb: Math.round(track.high_db ?? 0),
  };
  const hasEqChange = eq.lowDb !== 0 || eq.midDb !== 0 || eq.highDb !== 0;
  const revPct = Math.round((track.reverb_send ?? 0) * 100);
  const dlyPct = Math.round((track.delay_send ?? 0) * 100);
  const hasSendChange = revPct > 0 || dlyPct > 0;

  const compThreshDb = Math.round(track.comp_threshold_db ?? -18);
  const compRatio = Number((track.comp_ratio ?? 1.0).toFixed(1));
  const satPct = Math.round((track.saturation ?? 0) * 100);
  const widthPct = Math.round((track.stereo_width ?? 1.0) * 100);
  const duckPct = Math.round((track.sidechain_duck ?? 0) * 100);
  const hasFxChange =
    compRatio > 1.05 ||
    Math.abs((track.comp_threshold_db ?? -18) + 18) > 0.5 ||
    satPct > 0 ||
    widthPct !== 100 ||
    duckPct > 0;

  const currentFxSnapshot = (): ChannelFxPatch => ({
    comp_threshold_db: track.comp_threshold_db ?? -18,
    comp_ratio: track.comp_ratio ?? 1,
    stereo_width: track.stereo_width ?? 1,
    sidechain_duck: track.sidechain_duck ?? 0,
    saturation: track.saturation ?? 0,
  });

  const applyChannelFx = (fxPatch: ChannelFxPatch, withUndo?: boolean) => {
    const shouldUndo = withUndo ?? fxDragOriginRef.current === null;
    if (fxDragOriginRef.current && !shouldUndo) {
      fxDragLatestRef.current = { ...(fxDragLatestRef.current ?? fxDragOriginRef.current), ...fxPatch };
    }
    if (onChannelFx) {
      onChannelFx(trackId, fxPatch, shouldUndo);
      return;
    }
    const mutate = shouldUndo || !onUpdateProject ? onMutateWithUndo : onUpdateProject;
    mutate((p) => {
      const curr = p.tracks[trackId];
      if (!curr) return p;
      return {
        ...p,
        tracks: {
          ...p.tracks,
          [trackId]: {
            ...curr,
            ...fxPatch,
          },
        },
      };
    });
    getAudioEngine().setChannelFx(trackId, {
      compThresholdDb: fxPatch.comp_threshold_db,
      compRatio: fxPatch.comp_ratio,
      stereoWidth: fxPatch.stereo_width,
      sidechainDuck: fxPatch.sidechain_duck,
      saturation: fxPatch.saturation,
    });
  };

  const commitFxDrag = () => {
    const origin = fxDragOriginRef.current;
    const latest = fxDragLatestRef.current;
    fxDragOriginRef.current = null;
    fxDragLatestRef.current = null;
    if (!origin || !latest || (!onChannelFx && !onUpdateProject)) return;
    const changed = (Object.keys(origin) as Array<keyof ChannelFxPatch>).some(
      (k) => origin[k] !== latest[k]
    );
    if (!changed) return;
    applyChannelFx(origin, false);
    applyChannelFx(latest, true);
  };

  const fxSliders = [
    {
      id: 'comp-thresh',
      code: 'THR',
      label: `Comp Thresh ${trackId}`,
      min: -60,
      max: 0,
      step: 1,
      value: compThreshDb,
      display: `${compThreshDb}dB`,
      accent: 'accent-teal-400',
      labelCls: 'text-teal-300',
      onChange: (val: number) => applyChannelFx({ comp_threshold_db: val }),
    },
    {
      id: 'comp-ratio',
      code: 'CMP',
      label: `Comp Ratio ${trackId}`,
      min: 1,
      max: 20,
      step: 0.5,
      value: compRatio,
      display: `${compRatio.toFixed(1)}:1`,
      accent: 'accent-emerald-400',
      labelCls: 'text-emerald-300',
      onChange: (val: number) => applyChannelFx({ comp_ratio: val }),
    },
    {
      id: 'drive',
      code: 'DRV',
      label: `Drive ${trackId}`,
      min: 0,
      max: 100,
      step: 1,
      value: satPct,
      display: `${satPct}%`,
      accent: 'accent-orange-400',
      labelCls: 'text-orange-300',
      onChange: (val: number) => applyChannelFx({ saturation: val / 100 }),
    },
    {
      id: 'width',
      code: 'WID',
      label: `Width ${trackId}`,
      min: 0,
      max: 200,
      step: 5,
      value: widthPct,
      display: `${widthPct}%`,
      accent: 'accent-cyan-400',
      labelCls: 'text-cyan-300',
      onChange: (val: number) => applyChannelFx({ stereo_width: val / 100 }),
    },
    {
      id: 'duck',
      code: 'DCK',
      label: `Duck ${trackId}`,
      min: 0,
      max: 100,
      step: 1,
      value: duckPct,
      display: `${duckPct}%`,
      accent: 'accent-fuchsia-400',
      labelCls: 'text-fuchsia-300',
      onChange: (val: number) => applyChannelFx({ sidechain_duck: val / 100 }),
    },
  ];

  return (
    <div className="flex min-w-[122px] flex-1 flex-col justify-between overflow-hidden rounded-lg border border-white/10 bg-[#1b1e25] p-1.5">
      <div className="min-w-0 space-y-1">
        <div className="flex items-center justify-between gap-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className={`h-2 w-2 shrink-0 rounded-full ${stripAccent}`} />
            <span className="truncate text-[10px] font-bold uppercase tracking-wide text-white">
              {trackId}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleTrackFlag(trackId, 'mute')}
              aria-label={`Mute ${trackId}`}
              aria-pressed={track.mute}
              className={`inline-flex min-h-[24px] min-w-[24px] items-center justify-center rounded px-1.5 py-0.5 text-[10px] font-bold ${
                track.mute ? 'bg-rose-500 text-white' : 'bg-white/10 text-slate-300'
              }`}
            >
              M
            </button>
            <button
              type="button"
              onClick={() => onToggleTrackFlag(trackId, 'solo')}
              aria-label={`Solo ${trackId}`}
              aria-pressed={track.solo}
              className={`inline-flex min-h-[24px] min-w-[24px] items-center justify-center rounded px-1.5 py-0.5 text-[10px] font-bold ${
                track.solo ? 'bg-amber-400 text-slate-950' : 'bg-white/10 text-slate-300'
              }`}
            >
              S
            </button>
          </div>
        </div>

        {track.type === 'midi' ? (
          <select
            id={`mixer-inst-${trackId}`}
            name={`mixerInstrument_${trackId}`}
            aria-label={`Nhạc cụ ${trackId}`}
            disabled={track.locked}
            value={track.instrument || ''}
            onChange={(e) => {
              const nextInstrument = e.target.value;
              onMutateWithUndo((p) => {
                const currentTrack = p.tracks[trackId];
                if (!currentTrack || currentTrack.type !== 'midi' || currentTrack.locked) return p;
                return {
                  ...p,
                  tracks: {
                    ...p.tracks,
                    [trackId]: { ...currentTrack, instrument: nextInstrument },
                  },
                };
              });
            }}
            className="w-full rounded border border-white/10 bg-[#0b0d11] px-1.5 py-0.5 text-[10px] text-slate-200 disabled:opacity-50"
          >
            {instruments.map((inst) => (
              <option key={inst} value={inst}>
                {inst}
              </option>
            ))}
          </select>
        ) : (
          <div className="rounded bg-[#0b0d11]/70 px-1.5 py-0.5 text-center text-[10px] text-slate-300">
            Audio Bus
          </div>
        )}

        {/* Persisted 3-Band Channel EQ (-12..+12 dB) */}
        <div className="space-y-0.5 rounded border border-white/[0.06] bg-[#0b0d11]/85 px-1.5 py-1">
          <div className="flex min-h-[16px] items-center justify-between text-[8px] font-bold uppercase tracking-wider text-slate-300">
            <span>EQ</span>
            {hasEqChange && (
              <button
                type="button"
                aria-label={`Reset EQ ${trackId}`}
                onClick={() => onChannelEq(trackId, { lowDb: 0, midDb: 0, highDb: 0 }, true)}
                className="min-h-[24px] px-1 text-[9px] text-amber-300 hover:text-amber-200"
              >
                Reset
              </button>
            )}
          </div>
          {(['lowDb', 'midDb', 'highDb'] as const).map((band) => {
            const bandLabel = band === 'lowDb' ? 'L' : band === 'midDb' ? 'M' : 'H';
            const bandVal = eq[band];
            return (
              <div key={band} className="flex min-w-0 items-center gap-1 font-mono text-[8px]">
                <span className="w-2.5 shrink-0 text-slate-300">{bandLabel}</span>
                <input
                  id={`mixer-eq-${band}-${trackId}`}
                  name={`mixerEq_${band}_${trackId}`}
                  aria-label={`${bandLabel} EQ ${trackId}`}
                  type="range"
                  min={-12}
                  max={12}
                  step={1}
                  value={bandVal}
                  onChange={(e) => onChannelEq(trackId, { [band]: Number(e.target.value) })}
                  className="min-h-[24px] w-full min-w-0 flex-1 cursor-pointer accent-amber-400"
                />
                <span className="w-5 shrink-0 text-right tabular-nums text-slate-300">
                  {bandVal > 0 ? `+${bandVal}` : bandVal}
                </span>
              </div>
            );
          })}
        </div>

        {/* Dedicated Send FX Bus Controls (Reverb / Delay) for All Channels */}
        <div className="min-w-0 space-y-0.5 rounded border border-sky-500/20 bg-sky-950/20 px-1.5 py-1">
            <div className="flex min-h-[16px] items-center justify-between text-[8px] font-bold uppercase tracking-wider text-sky-300">
              <span>FX SEND</span>
              {hasSendChange && (
                <button
                  type="button"
                  aria-label={`Reset FX Send ${trackId}`}
                  onClick={() => onChannelSend(trackId, { reverbSend: 0, delaySend: 0 }, true)}
                  className="min-h-[24px] px-1 text-[9px] text-amber-300 hover:text-amber-200"
                >
                  Reset
                </button>
              )}
            </div>
            <div className="flex min-w-0 items-center gap-1 font-mono text-[8px]">
              <span className="w-5 shrink-0 text-sky-300">REV</span>
              <input
                id={`mixer-send-reverb-${trackId}`}
                name={`mixerReverbSend_${trackId}`}
                aria-label={`Reverb Send ${trackId}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={revPct}
                aria-valuetext={`${revPct}%`}
                type="range"
                min={0}
                max={100}
                step={1}
                value={revPct}
                onChange={(e) =>
                  onChannelSend(trackId, { reverbSend: Number(e.target.value) / 100 })
                }
                className="min-h-[24px] w-full min-w-0 flex-1 cursor-pointer accent-sky-400"
              />
              <span className="w-6 shrink-0 text-right tabular-nums text-slate-300">{revPct}%</span>
            </div>
            <div className="flex min-w-0 items-center gap-1 font-mono text-[8px]">
              <span className="w-5 shrink-0 text-violet-300">DLY</span>
              <input
                id={`mixer-send-delay-${trackId}`}
                name={`mixerDelaySend_${trackId}`}
                aria-label={`Delay Send ${trackId}`}
                type="range"
                min={0}
                max={100}
                step={1}
                value={dlyPct}
                onChange={(e) =>
                  onChannelSend(trackId, { delaySend: Number(e.target.value) / 100 })
                }
                className="min-h-[24px] w-full min-w-0 flex-1 cursor-pointer accent-violet-400"
              />
              <span className="w-6 shrink-0 text-right tabular-nums text-slate-300">{dlyPct}%</span>
            </div>
          </div>

        {/* Collapsible Per-Channel FX Rack (Comp Ratio, Drive, Width, Duck) */}
        <div className="min-w-0 space-y-0.5 rounded border border-emerald-500/20 bg-emerald-950/15 px-1.5 py-0.5">
          <div className="flex min-h-[20px] items-center justify-between gap-1 text-[8px] font-bold uppercase tracking-wider">
            <button
              type="button"
              onClick={() => setFxOpen((v) => !v)}
              aria-expanded={fxOpen}
              aria-label={`FX Rack ${trackId}`}
              className="flex min-h-[24px] flex-1 items-center gap-1 text-left text-emerald-300 hover:text-emerald-200"
            >
              <span>{fxOpen ? '▾' : '▸'}</span>
              <span>FX Rack</span>
              {hasFxChange && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="FX Active" />
              )}
            </button>
            {hasFxChange && (
              <button
                type="button"
                aria-label={`Reset FX Rack ${trackId}`}
                onClick={() =>
                  applyChannelFx(
                    {
                      comp_threshold_db: -18,
                      comp_ratio: 1,
                      stereo_width: 1,
                      sidechain_duck: 0,
                      saturation: 0,
                    },
                    true
                  )
                }
                className="min-h-[24px] px-1 text-[9px] text-amber-300 hover:text-amber-200"
              >
                Reset
              </button>
            )}
          </div>
          {fxOpen && (
            <div className="space-y-0.5 pb-0.5">
              {fxSliders.map((ctrl) => (
                <div key={ctrl.id} className="flex min-w-0 items-center gap-1 font-mono text-[8px]">
                  <span className={`w-5 shrink-0 ${ctrl.labelCls}`}>{ctrl.code}</span>
                  <input
                    id={`mixer-fx-${ctrl.id}-${trackId}`}
                    name={`mixerFx_${ctrl.id}_${trackId}`}
                    aria-label={ctrl.label}
                    type="range"
                    min={ctrl.min}
                    max={ctrl.max}
                    step={ctrl.step}
                    value={ctrl.value}
                    onPointerDown={() => {
                      const snap = currentFxSnapshot();
                      fxDragOriginRef.current = snap;
                      fxDragLatestRef.current = { ...snap };
                    }}
                    onPointerUp={commitFxDrag}
                    onPointerCancel={commitFxDrag}
                    onBlur={commitFxDrag}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'ArrowLeft' ||
                        e.key === 'ArrowRight' ||
                        e.key === 'ArrowUp' ||
                        e.key === 'ArrowDown' ||
                        e.key === 'PageUp' ||
                        e.key === 'PageDown' ||
                        e.key === 'Home' ||
                        e.key === 'End'
                      ) {
                        fxDragOriginRef.current = null;
                        fxDragLatestRef.current = null;
                      }
                    }}
                    onChange={(e) => ctrl.onChange(Number(e.target.value))}
                    className={`min-h-[24px] w-full min-w-0 flex-1 cursor-pointer ${ctrl.accent}`}
                  />
                  <span className="min-w-[34px] shrink-0 text-right tabular-nums text-slate-300">
                    {ctrl.display}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Pan Control */}
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center justify-between font-mono text-[9px] text-slate-300">
            <span>PAN</span>
            <span className="text-slate-100">
              {panVal === 0 ? 'CENTER' : panVal < 0 ? `${Math.abs(panVal)}L` : `${panVal}R`}
            </span>
          </div>
          <input
            id={`mixer-pan-${trackId}`}
            name={`mixerPan_${trackId}`}
            aria-label={`Pan ${trackId}`}
            type="range"
            min={-100}
            max={100}
            value={panVal}
            onChange={(e) => onTrackVolumePan(trackId, 'pan', Number(e.target.value) / 100)}
            className="min-h-[24px] w-full min-w-0 cursor-pointer accent-cyan-400"
          />
        </div>
      </div>

      {/* Vertical Fader + dB Scale + Real-Time VU Meter */}
      <div className="my-1 flex items-center justify-center gap-2 rounded-md border border-white/[0.06] bg-[#0a0c14] px-2 py-1">
        <div className="flex h-[60px] flex-col justify-between font-mono text-[8px] text-slate-300">
          <span>+2</span>
          <span>0</span>
          <span>-6</span>
          <span>-18</span>
          <span>-∞</span>
        </div>

        <input
          id={`mixer-vol-${trackId}`}
          name={`mixerVolume_${trackId}`}
          aria-label={`Volume fader ${trackId}`}
          aria-orientation="vertical"
          type="range"
          min={0}
          max={120}
          value={volPct}
          onChange={(e) => onTrackVolumePan(trackId, 'volume', Number(e.target.value) / 100)}
          className="daw-fader"
        />

        <div
          className="flex h-[60px] flex-col-reverse justify-between gap-[1px] rounded bg-black/50 p-1"
          title={isPlaying ? `${channelPeakDb.toFixed(1)} dBFS` : 'Idle'}
        >
          {Array.from({ length: 12 }, (_, idx) => {
            const lit = idx < litSegments;
            const segCls =
              idx >= 10
                ? 'bg-rose-500 shadow-[0_0_5px_rgba(244,63,94,0.8)]'
                : idx >= 7
                  ? 'bg-amber-400'
                  : 'bg-emerald-400';
            return (
              <span
                key={idx}
                className={`h-1 w-2.5 rounded-[1px] transition-colors duration-75 ${
                  lit ? segCls : 'bg-white/[0.08]'
                }`}
              />
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between rounded bg-[#0b0d11] px-2 py-0.5 font-mono text-[10px] tabular-nums">
        <span className="text-amber-300">{volPct}%</span>
        <span className="text-slate-300">{approxDb}</span>
      </div>
    </div>
  );
}
