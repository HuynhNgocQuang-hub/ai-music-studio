import type { TransportSnapshot } from '@/lib/audio/player';
import type { ProjectState } from '@/types/project';
import MixerChannelStrip from './mixer/MixerChannelStrip';
import MixerFxBusPanel from './mixer/MixerFxBusPanel';
import MixerMasterStrip from './mixer/MixerMasterStrip';

export interface ChannelFxPatch {
  comp_threshold_db?: number;
  comp_ratio?: number;
  stereo_width?: number;
  sidechain_duck?: number;
  saturation?: number;
}

export interface MasterFxPatch {
  master_comp_amount?: number;
  master_stereo_width?: number;
  master_warmth?: number;
}

interface ConsoleMixerPanelProps {
  project: ProjectState;
  trackKeys: string[];
  instruments: Record<string, string[]>;
  transport: TransportSnapshot;
  fxBusUi: { reverbReturn: number; delayReturn: number; bypassed: boolean };
  autoMixBusy: boolean;
  onToggleTrackFlag: (trackId: string, field: 'mute' | 'solo') => void;
  onMutateWithUndo: (updater: (prev: ProjectState) => ProjectState) => void;
  onUpdateProject: (updater: (prev: ProjectState) => ProjectState) => void;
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
  onMasterFx?: (patch: MasterFxPatch, withUndo?: boolean) => void;
  onTrackVolumePan: (trackId: string, field: 'volume' | 'pan', value: number) => void;
  onFxBusChange: (patch: Partial<{ reverbReturn: number; delayReturn: number; bypassed: boolean }>) => void;
  onAutoMix: () => void;
}

export default function ConsoleMixerPanel({
  project,
  trackKeys,
  instruments,
  transport,
  fxBusUi,
  autoMixBusy,
  onToggleTrackFlag,
  onMutateWithUndo,
  onUpdateProject,
  onChannelEq,
  onChannelSend,
  onChannelFx,
  onMasterFx,
  onTrackVolumePan,
  onFxBusChange,
  onAutoMix,
}: ConsoleMixerPanelProps) {
  const syncDelayMs = Math.round(
    Math.max(0.12, Math.min(0.75, 0.75 * (60 / Math.max(40, transport.bpm || 100)))) * 1000
  );
  const formatSendSummary = (field: 'reverb_send' | 'delay_send') => {
    const active = trackKeys
      .map((id) => ({
        tag: id[0].toUpperCase(),
        pct: Math.round((project.tracks[id]?.[field] ?? 0) * 100),
      }))
      .filter((item) => item.pct > 0);
    if (active.length === 0) return 'Dry (0%)';
    return active.map((a) => `${a.tag}:${a.pct}%`).join(' ');
  };
  const reverbSendSummary = formatSendSummary('reverb_send');
  const delaySendSummary = formatSendSummary('delay_send');

  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1">
      {trackKeys.map((trackId) => {
        const track = project.tracks[trackId];
        if (!track) return null;
        const trackInstruments =
          instruments[trackId] || (track.type === 'midi' && track.instrument ? [track.instrument] : []);
        return (
          <MixerChannelStrip
            key={trackId}
            trackId={trackId}
            track={track}
            instruments={trackInstruments}
            channelPeakDb={transport.channelPeakDb?.[trackId] ?? -60}
            isPlaying={transport.isPlaying}
            onToggleTrackFlag={onToggleTrackFlag}
            onMutateWithUndo={onMutateWithUndo}
            onUpdateProject={onUpdateProject}
            onChannelEq={onChannelEq}
            onChannelSend={onChannelSend}
            onChannelFx={onChannelFx}
            onTrackVolumePan={onTrackVolumePan}
          />
        );
      })}

      <MixerFxBusPanel
        fxBusUi={fxBusUi}
        syncDelayMs={syncDelayMs}
        reverbSendSummary={reverbSendSummary}
        delaySendSummary={delaySendSummary}
        onFxBusChange={onFxBusChange}
      />

      <MixerMasterStrip
        project={project}
        masterPeakDb={transport.masterPeakDb}
        autoMixBusy={autoMixBusy}
        onMutateWithUndo={onMutateWithUndo}
        onUpdateProject={onUpdateProject}
        onMasterFx={onMasterFx}
        onAutoMix={onAutoMix}
      />
    </div>
  );
}
