import { useRef } from 'react';
import { Volume2 } from 'lucide-react';
import { getAudioEngine } from '@/lib/audio/player';
import type { ProjectState } from '@/types/project';
import type { MasterFxPatch } from '../ConsoleMixerPanel';
import { dbToSegmentCount } from './meterUtils';

interface MixerMasterStripProps {
  project: ProjectState;
  masterPeakDb: number;
  autoMixBusy: boolean;
  onMutateWithUndo: (updater: (prev: ProjectState) => ProjectState) => void;
  onUpdateProject: (updater: (prev: ProjectState) => ProjectState) => void;
  onMasterFx?: (patch: MasterFxPatch, withUndo?: boolean) => void;
  onAutoMix: () => void;
}

export default function MixerMasterStrip({
  project,
  masterPeakDb,
  autoMixBusy,
  onMutateWithUndo,
  onUpdateProject,
  onMasterFx,
  onAutoMix,
}: MixerMasterStripProps) {
  const masterFxDragOriginRef = useRef<MasterFxPatch | null>(null);
  const masterFxDragLatestRef = useRef<MasterFxPatch | null>(null);
  const gluePct = Math.round((project.mastering.master_comp_amount ?? 0) * 100);
  const warmthPct = Math.round((project.mastering.master_warmth ?? 0) * 100);
  const masterWidthPct = Math.round((project.mastering.master_stereo_width ?? 1.0) * 100);
  const hasMasterFx = gluePct > 0 || warmthPct > 0 || masterWidthPct !== 100;

  const targetLufs = project.mastering.target_lufs ?? -14;
  const hasPresetLufs = targetLufs === -9 || targetLufs === -14 || targetLufs === -16;

  const currentMasterFxSnapshot = (): MasterFxPatch => ({
    master_comp_amount: project.mastering.master_comp_amount ?? 0,
    master_warmth: project.mastering.master_warmth ?? 0,
    master_stereo_width: project.mastering.master_stereo_width ?? 1,
  });

  const applyMasterFx = (patch: MasterFxPatch, withUndo?: boolean) => {
    const shouldUndo = withUndo ?? masterFxDragOriginRef.current === null;
    if (masterFxDragOriginRef.current && !shouldUndo) {
      masterFxDragLatestRef.current = {
        ...(masterFxDragLatestRef.current ?? masterFxDragOriginRef.current),
        ...patch,
      };
    }
    if (onMasterFx) {
      onMasterFx(patch, shouldUndo);
      return;
    }
    const mutate = shouldUndo ? onMutateWithUndo : onUpdateProject;
    mutate((p) => ({
      ...p,
      mastering: {
        ...p.mastering,
        ...patch,
      },
    }));
    getAudioEngine().setMasterFx({
      masterCompAmount: patch.master_comp_amount,
      masterStereoWidth: patch.master_stereo_width,
      masterWarmth: patch.master_warmth,
    });
  };

  const commitMasterFxDrag = () => {
    const origin = masterFxDragOriginRef.current;
    const latest = masterFxDragLatestRef.current;
    masterFxDragOriginRef.current = null;
    masterFxDragLatestRef.current = null;
    if (!origin || !latest) return;
    const changed = (Object.keys(origin) as Array<keyof MasterFxPatch>).some(
      (k) => origin[k] !== latest[k]
    );
    if (!changed) return;
    applyMasterFx(origin, false);
    applyMasterFx(latest, true);
  };

  const masterFxControls = [
    {
      id: 'glue',
      label: 'Glue',
      ariaLabel: 'Master Glue',
      min: 0,
      max: 100,
      step: 1,
      value: gluePct,
      display: `${gluePct}%`,
      accent: 'accent-emerald-400',
      labelCls: 'text-emerald-300',
      onChange: (val: number) => applyMasterFx({ master_comp_amount: val / 100 }),
    },
    {
      id: 'warmth',
      label: 'Warmth',
      ariaLabel: 'Master Warmth',
      min: 0,
      max: 100,
      step: 1,
      value: warmthPct,
      display: `${warmthPct}%`,
      accent: 'accent-amber-400',
      labelCls: 'text-amber-300',
      onChange: (val: number) => applyMasterFx({ master_warmth: val / 100 }),
    },
    {
      id: 'width',
      label: 'Width',
      ariaLabel: 'Master Width',
      min: 50,
      max: 200,
      step: 5,
      value: masterWidthPct,
      display: `${masterWidthPct}%`,
      accent: 'accent-cyan-400',
      labelCls: 'text-cyan-300',
      onChange: (val: number) => applyMasterFx({ master_stereo_width: val / 100 }),
    },
  ];

  return (
    <div className="flex min-w-[138px] shrink-0 flex-1 flex-col justify-between rounded-lg border border-emerald-500/35 bg-gradient-to-b from-emerald-500/15 to-[#16191f] p-2 sm:sticky sm:right-0 sm:z-10 sm:shadow-[-8px_0_16px_rgba(11,13,17,0.85)]">
      <div className="space-y-0.5">
        <div className="flex items-center justify-between text-xs font-bold text-emerald-300">
          <span className="flex items-center gap-1.5">
            <Volume2 className="h-3.5 w-3.5" /> MASTER
          </span>
          <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px]">
            LIMIT
          </span>
        </div>
        <p className="text-[10px] tabular-nums text-slate-200">
          Ceiling: {project.mastering.limiter_ceiling_db} dBFS
        </p>
        <div className="pt-0.5">
          <label htmlFor="mixer-master-lufs" className="sr-only">
            Target Loudness LUFS
          </label>
          <select
            id="mixer-master-lufs"
            name="masterTargetLufs"
            value={String(targetLufs)}
            onChange={(e) => {
              const nextLufs = Number(e.target.value);
              onMutateWithUndo((p) => ({
                ...p,
                mastering: { ...p.mastering, target_lufs: nextLufs },
              }));
            }}
            className="w-full rounded border border-emerald-400/25 bg-[#0b0d11] px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-200"
          >
            {!hasPresetLufs && (
              <option value={String(targetLufs)}>{targetLufs} LUFS (Tùy chỉnh)</option>
            )}
            <option value="-9">-9 LUFS (Club / EDM)</option>
            <option value="-14">-14 LUFS (Streaming Chuẩn)</option>
            <option value="-16">-16 LUFS (Apple / Dynamic)</option>
          </select>
        </div>
      </div>

      <div className="my-1.5 flex items-center justify-center gap-3 rounded-md border border-emerald-500/20 bg-[#080a10] px-3 py-1.5">
        {[0, 1].map((ch) => (
          <div key={ch} className="flex h-[88px] flex-col-reverse justify-between gap-[1px]">
            {Array.from({ length: 12 }, (_, idx) => {
              const lit = idx < dbToSegmentCount(masterPeakDb, 12);
              const segCls =
                idx >= 10
                  ? 'bg-rose-500'
                  : idx >= 7
                    ? 'bg-amber-400'
                    : 'bg-emerald-400';
              return (
                <span
                  key={idx}
                  className={`h-1 w-3 rounded-[1px] transition-colors duration-75 ${
                    lit ? segCls : 'bg-white/[0.08]'
                  }`}
                />
              );
            })}
          </div>
        ))}
        <div className="font-mono text-[10px] tabular-nums text-emerald-200">
          <p className="font-bold">PEAK</p>
          <p>{masterPeakDb.toFixed(1)}</p>
          <p className="text-[9px] text-slate-300">dBFS</p>
        </div>
      </div>

      {/* Master Bus FX (Glue Compression, Tape Warmth, M/S Stereo Width) */}
      <div className="mb-1.5 space-y-0.5 rounded border border-emerald-500/20 bg-[#0b0d11]/80 px-1.5 py-1">
        <div className="flex min-h-[16px] items-center justify-between text-[8px] font-bold uppercase tracking-wider text-emerald-300">
          <span>MASTER FX</span>
          {hasMasterFx && (
            <button
              type="button"
              aria-label="Reset Master FX"
              onClick={() =>
                applyMasterFx(
                  { master_comp_amount: 0, master_warmth: 0, master_stereo_width: 1 },
                  true
                )
              }
              className="min-h-[24px] px-1 text-[9px] text-amber-300 hover:text-amber-200"
            >
              Reset
            </button>
          )}
        </div>
        {masterFxControls.map((ctrl) => (
          <div key={ctrl.id} className="flex min-w-0 items-center gap-1 font-mono text-[8px]">
            <span className={`w-9 shrink-0 ${ctrl.labelCls}`}>{ctrl.label}</span>
            <input
              id={`mixer-master-fx-${ctrl.id}`}
              name={`masterFx_${ctrl.id}`}
              aria-label={ctrl.ariaLabel}
              type="range"
              min={ctrl.min}
              max={ctrl.max}
              step={ctrl.step}
              value={ctrl.value}
              onPointerDown={() => {
                const snap = currentMasterFxSnapshot();
                masterFxDragOriginRef.current = snap;
                masterFxDragLatestRef.current = { ...snap };
              }}
              onPointerUp={commitMasterFxDrag}
              onPointerCancel={commitMasterFxDrag}
              onBlur={commitMasterFxDrag}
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
                  masterFxDragOriginRef.current = null;
                  masterFxDragLatestRef.current = null;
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

      <div className="space-y-1">
        <label
          htmlFor="studio-automix-checkbox"
          className="flex cursor-pointer items-center gap-1.5 text-[10px] text-slate-200"
        >
          <input
            id="studio-automix-checkbox"
            name="autoMixEnabled"
            type="checkbox"
            checked={project.mastering.auto_mix_enabled}
            onChange={(e) =>
              onUpdateProject((p) => ({
                ...p,
                mastering: { ...p.mastering, auto_mix_enabled: e.target.checked },
              }))
            }
            className="accent-emerald-400"
          />
          <span>Anti-Clip Limiter</span>
        </label>
        <button
          type="button"
          disabled={autoMixBusy}
          onClick={onAutoMix}
          className="min-h-[24px] w-full rounded-md bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          {autoMixBusy ? 'Đang Mix...' : 'Chạy AI Auto-Mix'}
        </button>
      </div>
    </div>
  );
}
