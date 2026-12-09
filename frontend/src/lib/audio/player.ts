import type { AudioClip, MidiNote, ProjectState } from '@/types/project';
import { resolveAudioUrl } from '@/lib/api/client';
import { getAuthToken } from '@/lib/api/http';
import { getBeatsPerBar } from '@/lib/music/presets';

export type VocalABMode = 'raw' | 'dry' | 'autotune' | 'preserve' | 'enhance' | 'ai_mix';

export interface TrackChannelConfig {
  id: string;
  mute: boolean;
  solo: boolean;
  volume: number; // 0.0 .. 1.2
  pan: number; // -1.0 .. 1.0
  lowDb?: number; // -12 .. +12 dB
  midDb?: number; // -12 .. +12 dB
  highDb?: number; // -12 .. +12 dB
  reverbSend?: number; // 0.0 .. 1.0
  delaySend?: number; // 0.0 .. 1.0
  compThresholdDb?: number; // -60 .. 0 dB
  compRatio?: number; // 1.0 .. 20.0
  stereoWidth?: number; // 0.0 .. 2.0
  sidechainDuck?: number; // 0.0 .. 1.0
  saturation?: number; // 0.0 .. 1.0
}

export interface MasterFxConfig {
  masterCompAmount?: number; // 0.0 .. 1.0
  masterStereoWidth?: number; // 0.5 .. 2.0
  masterWarmth?: number; // 0.0 .. 1.0
}

export interface LoopRegionBars {
  startBar: number;
  endBar: number;
}

export interface TransportSnapshot {
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  bpm: number;
  loopEnabled: boolean;
  metronomeEnabled: boolean;
  loopRegionBars: LoopRegionBars | null;
  abMode: VocalABMode;
  masterPeakDb: number;
  channelPeakDb: Record<string, number>;
}

type TransportListener = (snapshot: TransportSnapshot) => void;

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function clampFinite(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function createWarmthCurve(amount: number): Float32Array<ArrayBuffer> | null {
  if (amount <= 0.005) return null;
  const samples = 1024;
  const curve = new Float32Array(samples);
  const drive = 1 + amount * 10;
  const norm = Math.tanh(drive);
  const mix = Math.min(1, amount * 1.15);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const shaped = Math.tanh(drive * x) / norm;
    curve[i] = (1 - mix) * x + mix * shaped;
  }
  return curve;
}

/**
 * Web Audio API Multi-Track Sync Engine with:
 * - Master Limiter (DynamicsCompressorNode threshold=-1.0 dBFS, ratio=20)
 * - Sample-accurate multi-track scheduling from common t=0 (<10ms sync)
 * - Instant A/B switching (Raw / Dry / Auto-Tune / AI Mix)
 * - Lightweight Web Audio MIDI synthesizer fallback for drums/bass/harmony/lead
 * - Metronome click generator
 */
export class MultiTrackAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterGlueComp: DynamicsCompressorNode | null = null;
  private masterWarmthShaper: WaveShaperNode | null = null;
  private masterWidthGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;

  private buffers: Map<string, AudioBuffer> = new Map();
  private bufferSources: Map<string, string> = new Map();
  private slotEpochs: Map<string, number> = new Map();
  private lastProjectId: string | null = null;
  private channelGains: Map<string, GainNode> = new Map();
  private channelDuckGains: Map<string, GainNode> = new Map();
  private channelLowEq: Map<string, BiquadFilterNode> = new Map();
  private channelMidEq: Map<string, BiquadFilterNode> = new Map();
  private channelHighEq: Map<string, BiquadFilterNode> = new Map();
  private channelFilter: Map<string, BiquadFilterNode> = new Map();
  private channelComps: Map<string, DynamicsCompressorNode> = new Map();
  private channelSaturators: Map<string, WaveShaperNode> = new Map();
  private channelAnalysers: Map<string, AnalyserNode> = new Map();
  private channelPanners: Map<string, StereoPannerNode> = new Map();
  private channelWidthGains: Map<string, GainNode> = new Map();
  private channelReverbSends: Map<string, GainNode> = new Map();
  private channelDelaySends: Map<string, GainNode> = new Map();
  private channelLastSat: Map<string, number> = new Map();
  private channelLastApplied: Map<
    string,
    {
      audible: boolean;
      targetGain: number;
      pan: number;
      lowDb: number;
      midDb: number;
      highDb: number;
      compThresholdDb: number;
      compRatio: number;
      stereoWidth: number;
      reverbSend: number;
      delaySend: number;
      duckActive: boolean;
      duckAmount: number;
      filterReset: boolean;
    }
  > = new Map();
  private automatedParamsActive: Set<string> = new Set();
  private masterLastWarmth = -1;
  private masterFxConfig: Required<MasterFxConfig> = {
    masterCompAmount: 0,
    masterStereoWidth: 1,
    masterWarmth: 0,
  };
  private reverbSendBus: GainNode | null = null;
  private reverbReturnGain: GainNode | null = null;
  private delaySendBus: GainNode | null = null;
  private delayReturnGain: GainNode | null = null;
  private delayLeftNode: DelayNode | null = null;
  private delayRightNode: DelayNode | null = null;
  private reverbReturnLevel = 1.0;
  private delayReturnLevel = 1.0;
  private fxBypassed = false;
  private hallImpulseBuffer: AudioBuffer | null = null;
  private activeSources: AudioBufferSourceNode[] = [];
  private activeOscillators: AudioScheduledSourceNode[] = [];
  private channelConfigs: Map<string, TrackChannelConfig> = new Map();
  private preferPreRenderedMix = false;
  private lastArrangementSig = '';
  private channelMeterScratch = new Float32Array(64);
  private masterMeterScratch = new Float32Array(256);
  private waveformCache = new WeakMap<AudioBuffer, Map<string, number[]>>();

  private isPlayingState = false;
  private startContextTime = 0;
  private playStartOffsetSec = 0;
  private pauseOffsetSec = 0;
  private durationSec = 8;
  private bpm = 100;
  private loopEnabled = false;
  private metronomeEnabled = false;
  private noiseBuffer: AudioBuffer | null = null;
  private loopRegionBars: LoopRegionBars | null = null;
  private abMode: VocalABMode = 'dry';
  private rafId: number | null = null;
  private loopTimer: number | null = null;
  private listeners: Set<TransportListener> = new Set();
  private currentProject: ProjectState | null = null;
  private metronomeTimer: number | null = null;

  private getBeatsPerBar(): number {
    return getBeatsPerBar(this.currentProject?.analysis.time_signature);
  }

  private getSecPerBeat(): number {
    return 60 / Math.max(40, Math.min(220, this.bpm || 100));
  }

  private getSecPerBar(): number {
    return this.getBeatsPerBar() * this.getSecPerBeat();
  }

  private getSyncDelaySec(): number {
    return Math.max(0.12, Math.min(0.75, 0.75 * this.getSecPerBeat()));
  }

  private createHallImpulseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.hallImpulseBuffer && this.hallImpulseBuffer.sampleRate === ctx.sampleRate) {
      return this.hallImpulseBuffer;
    }
    const sr = ctx.sampleRate;
    const len = Math.max(64, Math.floor(1.45 * sr));
    const buf = ctx.createBuffer(2, len, sr);
    let seed = 2026;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    const fadeLen = Math.max(1, Math.floor(0.015 * sr));
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let lp = 0;
      let sumSq = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-4.6 * t) * (i < fadeLen ? i / fadeLen : 1);
        lp = 0.45 * (nextRand() * env) + 0.55 * lp;
        data[i] = lp;
        sumSq += lp * lp;
      }
      const norm = sumSq > 0 ? 0.55 / Math.sqrt(sumSq) : 1;
      for (let i = 0; i < len; i++) {
        data[i] *= norm;
      }
    }
    this.hallImpulseBuffer = buf;
    return buf;
  }

  private setupFxBuses(ctx: AudioContext): void {
    if (!this.masterGain || (this.reverbSendBus && this.delaySendBus)) return;

    // Bus A: Hall Reverb Return
    this.reverbSendBus = ctx.createGain();
    const preDelay = ctx.createDelay(0.1);
    preDelay.delayTime.value = 0.018;
    const revDamp = ctx.createBiquadFilter();
    revDamp.type = 'lowpass';
    revDamp.frequency.value = 4600;
    const convolver = ctx.createConvolver();
    convolver.buffer = this.createHallImpulseBuffer(ctx);
    this.reverbReturnGain = ctx.createGain();
    this.reverbReturnGain.gain.value = this.fxBypassed ? 0 : this.reverbReturnLevel;

    this.reverbSendBus.connect(preDelay);
    preDelay.connect(revDamp);
    revDamp.connect(convolver);
    convolver.connect(this.reverbReturnGain);
    this.reverbReturnGain.connect(this.masterGain);

    // Bus B: Tempo-Synced Ping-Pong Delay Return (dotted-8th note)
    this.delaySendBus = ctx.createGain();
    const delayFilter = ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.value = 3400;
    const syncSec = this.getSyncDelaySec();
    this.delayLeftNode = ctx.createDelay(1.0);
    this.delayLeftNode.delayTime.value = syncSec;
    this.delayRightNode = ctx.createDelay(1.0);
    this.delayRightNode.delayTime.value = syncSec;

    const fbLeftToRight = ctx.createGain();
    fbLeftToRight.gain.value = 0.36;
    const fbRightToLeft = ctx.createGain();
    fbRightToLeft.gain.value = 0.32;
    const panLeft = ctx.createStereoPanner();
    panLeft.pan.value = -0.55;
    const panRight = ctx.createStereoPanner();
    panRight.pan.value = 0.55;
    this.delayReturnGain = ctx.createGain();
    this.delayReturnGain.gain.value = this.fxBypassed ? 0 : this.delayReturnLevel;

    this.delaySendBus.connect(delayFilter);
    delayFilter.connect(this.delayLeftNode);
    this.delayLeftNode.connect(fbLeftToRight);
    fbLeftToRight.connect(this.delayRightNode);
    this.delayRightNode.connect(fbRightToLeft);
    fbRightToLeft.connect(this.delayLeftNode);

    this.delayLeftNode.connect(panLeft);
    this.delayRightNode.connect(panRight);
    panLeft.connect(this.delayReturnGain);
    panRight.connect(this.delayReturnGain);
    this.delayReturnGain.connect(this.masterGain);
  }

  private getActiveLoopBoundsSec(): { startSec: number; endSec: number } {
    if (!this.loopRegionBars) {
      return { startSec: 0, endSec: this.durationSec };
    }
    const secPerBar = this.getSecPerBar();
    const startSec = Math.max(0, Math.min(this.durationSec - 0.1, (this.loopRegionBars.startBar - 1) * secPerBar));
    const rawEnd = (this.loopRegionBars.endBar - 1) * secPerBar;
    const endSec = Math.max(startSec + 0.1, Math.min(this.durationSec, rawEnd));
    return { startSec, endSec };
  }

  private createStereoWidthStage(ctx: AudioContext): {
    input: GainNode;
    output: ChannelMergerNode;
    widthGain: GainNode;
  } {
    const input = ctx.createGain();
    input.channelCount = 2;
    input.channelCountMode = 'explicit';
    input.channelInterpretation = 'speakers';

    const splitter = ctx.createChannelSplitter(2);
    const midSum = ctx.createGain();
    midSum.gain.value = 0.5;
    const sidePos = ctx.createGain();
    sidePos.gain.value = 0.5;
    const sideNeg = ctx.createGain();
    sideNeg.gain.value = -0.5;
    const widthGain = ctx.createGain();
    widthGain.gain.value = 1.0;
    const sideInv = ctx.createGain();
    sideInv.gain.value = -1.0;
    const output = ctx.createChannelMerger(2);

    input.connect(splitter);
    splitter.connect(midSum, 0);
    splitter.connect(midSum, 1);
    splitter.connect(sidePos, 0);
    splitter.connect(sideNeg, 1);
    sidePos.connect(widthGain);
    sideNeg.connect(widthGain);
    widthGain.connect(sideInv);
    midSum.connect(output, 0, 0);
    widthGain.connect(output, 0, 0);
    midSum.connect(output, 0, 1);
    sideInv.connect(output, 0, 1);

    return { input, output, widthGain };
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.95;
      this.masterGain.channelCount = 2;
      this.masterGain.channelCountMode = 'explicit';
      this.masterGain.channelInterpretation = 'speakers';

      this.masterGlueComp = this.ctx.createDynamicsCompressor();
      this.masterWarmthShaper = this.ctx.createWaveShaper();
      this.masterWarmthShaper.oversample = '2x';
      const masterWidth = this.createStereoWidthStage(this.ctx);
      this.masterWidthGain = masterWidth.widthGain;

      // Hard brickwall-style Master Limiter <= -1.0 dBFS (SRS FR-STUDIO)
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1.0;
      this.limiter.knee.value = 0.0;
      this.limiter.ratio.value = 20.0;
      this.limiter.attack.value = 0.001;
      this.limiter.release.value = 0.05;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;

      this.masterGain.connect(this.masterGlueComp);
      this.masterGlueComp.connect(this.masterWarmthShaper);
      this.masterWarmthShaper.connect(masterWidth.input);
      masterWidth.output.connect(this.limiter);
      this.limiter.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this.setupFxBuses(this.ctx);
      this.applyMasterFx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private getOrCreateChannelNodes(trackId: string): {
    gain: GainNode;
    duckGain: GainNode;
    lowEq: BiquadFilterNode;
    midEq: BiquadFilterNode;
    highEq: BiquadFilterNode;
    filter: BiquadFilterNode;
    comp: DynamicsCompressorNode;
    saturator: WaveShaperNode;
    panner: StereoPannerNode;
    widthGain: GainNode;
    reverbSendGain: GainNode;
    delaySendGain: GainNode;
  } {
    const ctx = this.ensureContext();
    let gain = this.channelGains.get(trackId);
    let duckGain = this.channelDuckGains.get(trackId);
    let lowEq = this.channelLowEq.get(trackId);
    let midEq = this.channelMidEq.get(trackId);
    let highEq = this.channelHighEq.get(trackId);
    let filter = this.channelFilter.get(trackId);
    let comp = this.channelComps.get(trackId);
    let saturator = this.channelSaturators.get(trackId);
    let analyser = this.channelAnalysers.get(trackId);
    let panner = this.channelPanners.get(trackId);
    let widthGain = this.channelWidthGains.get(trackId);
    let reverbSendGain = this.channelReverbSends.get(trackId);
    let delaySendGain = this.channelDelaySends.get(trackId);

    if (
      !gain ||
      !duckGain ||
      !lowEq ||
      !midEq ||
      !highEq ||
      !filter ||
      !comp ||
      !saturator ||
      !analyser ||
      !panner ||
      !widthGain ||
      !reverbSendGain ||
      !delaySendGain
    ) {
      gain = ctx.createGain();
      duckGain = ctx.createGain();
      duckGain.gain.value = 1.0;

      lowEq = ctx.createBiquadFilter();
      lowEq.type = 'lowshelf';
      lowEq.frequency.value = 110;

      midEq = ctx.createBiquadFilter();
      midEq.type = 'peaking';
      midEq.frequency.value = 1000;
      midEq.Q.value = 0.9;

      highEq = ctx.createBiquadFilter();
      highEq.type = 'highshelf';
      highEq.frequency.value = 6500;

      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 20000;
      filter.Q.value = 0.85;

      comp = ctx.createDynamicsCompressor();
      comp.threshold.value = 0;
      comp.ratio.value = 1;
      comp.knee.value = 0;
      comp.attack.value = 0.008;
      comp.release.value = 0.14;

      saturator = ctx.createWaveShaper();
      saturator.oversample = '2x';

      analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      panner = ctx.createStereoPanner();
      const widthStage = this.createStereoWidthStage(ctx);
      widthGain = widthStage.widthGain;
      reverbSendGain = ctx.createGain();
      reverbSendGain.gain.value = 0;
      delaySendGain = ctx.createGain();
      delaySendGain.gain.value = 0;

      gain.connect(duckGain);
      duckGain.connect(lowEq);
      lowEq.connect(midEq);
      midEq.connect(highEq);
      highEq.connect(filter);
      filter.connect(comp);
      comp.connect(saturator);
      saturator.connect(analyser);
      analyser.connect(panner);
      panner.connect(widthStage.input);
      widthStage.output.connect(this.masterGain!);
      widthStage.output.connect(reverbSendGain);
      reverbSendGain.connect(this.reverbSendBus!);
      widthStage.output.connect(delaySendGain);
      delaySendGain.connect(this.delaySendBus!);

      this.channelGains.set(trackId, gain);
      this.channelDuckGains.set(trackId, duckGain);
      this.channelLowEq.set(trackId, lowEq);
      this.channelMidEq.set(trackId, midEq);
      this.channelHighEq.set(trackId, highEq);
      this.channelFilter.set(trackId, filter);
      this.channelComps.set(trackId, comp);
      this.channelSaturators.set(trackId, saturator);
      this.channelAnalysers.set(trackId, analyser);
      this.channelPanners.set(trackId, panner);
      this.channelWidthGains.set(trackId, widthGain);
      this.channelReverbSends.set(trackId, reverbSendGain);
      this.channelDelaySends.set(trackId, delaySendGain);
    }
    return {
      gain,
      duckGain,
      lowEq,
      midEq,
      highEq,
      filter,
      comp,
      saturator,
      panner,
      widthGain,
      reverbSendGain,
      delaySendGain,
    };
  }

  public subscribe(listener: TransportListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public getSnapshot(): TransportSnapshot {
    return {
      isPlaying: this.isPlayingState,
      currentTimeSec: this.getCurrentTimeSec(),
      durationSec: this.durationSec,
      bpm: this.bpm,
      loopEnabled: this.loopEnabled,
      metronomeEnabled: this.metronomeEnabled,
      loopRegionBars: this.loopRegionBars,
      abMode: this.abMode,
      masterPeakDb: this.measureMasterPeakDb(),
      channelPeakDb: this.measureAllChannelPeaksDb(),
    };
  }

  public setMetronomeEnabled(enabled: boolean): void {
    this.metronomeEnabled = enabled;
    if (this.isPlayingState) {
      const cur = this.getCurrentTimeSec();
      this.stopSourcesOnly();
      this.startFromOffset(cur);
    } else {
      this.emit();
    }
  }

  public getCurrentTimeSec(): number {
    if (!this.isPlayingState || !this.ctx) {
      return this.pauseOffsetSec;
    }
    const rawElapsed = this.ctx.currentTime - this.startContextTime;
    const elapsed = Math.max(0, this.playStartOffsetSec, rawElapsed);
    if (this.loopEnabled && this.durationSec > 0) {
      const { startSec, endSec } = this.getActiveLoopBoundsSec();
      const span = Math.max(0.05, endSec - startSec);
      if (elapsed >= startSec) {
        return startSec + ((elapsed - startSec) % span);
      }
      return startSec;
    }
    return Math.max(0, Math.min(elapsed, this.durationSec));
  }

  private measureMasterPeakDb(): number {
    if (!this.analyser || !this.isPlayingState) return -60;
    if (this.masterMeterScratch.length !== this.analyser.fftSize) {
      this.masterMeterScratch = new Float32Array(this.analyser.fftSize);
    }
    this.analyser.getFloatTimeDomainData(this.masterMeterScratch);
    let peak = 0;
    for (let i = 0; i < this.masterMeterScratch.length; i++) {
      const abs = Math.abs(this.masterMeterScratch[i]);
      if (abs > peak) peak = abs;
    }
    if (peak <= 0.0001) return -60;
    const db = 20 * Math.log10(peak);
    // Clamped to reflect master limiter ceiling <= -1.0 dBFS
    return Math.min(db, -1.0);
  }

  private measureAllChannelPeaksDb(): Record<string, number> {
    const out: Record<string, number> = {};
    if (!this.isPlayingState) return out;

    for (const [trackId, analyser] of this.channelAnalysers.entries()) {
      analyser.getFloatTimeDomainData(this.channelMeterScratch);
      let peak = 0;
      for (let i = 0; i < this.channelMeterScratch.length; i++) {
        const abs = Math.abs(this.channelMeterScratch[i]);
        if (abs > peak) peak = abs;
      }
      out[trackId] = peak <= 0.0001 ? -60 : Math.min(-0.5, 20 * Math.log10(peak));
    }
    return out;
  }

  public async loadAudioFromBlob(slotKey: string, blob: Blob): Promise<AudioBuffer | null> {
    const epoch = (this.slotEpochs.get(slotKey) ?? 0) + 1;
    this.slotEpochs.set(slotKey, epoch);
    try {
      const ctx = this.ensureContext();
      const arrayBuf = await blob.arrayBuffer();
      const audioBuf = await ctx.decodeAudioData(arrayBuf);
      if (this.slotEpochs.get(slotKey) !== epoch) {
        return null;
      }
      this.buffers.set(slotKey, audioBuf);
      this.bufferSources.set(slotKey, `blob:${Date.now()}:${blob.size}`);
      this.recomputeDuration();
      this.emit();
      return audioBuf;
    } catch {
      return null;
    }
  }

  public async loadAudioFromUrl(
    slotKey: string,
    url: string,
    cacheKey?: string
  ): Promise<AudioBuffer | null> {
    const epoch = (this.slotEpochs.get(slotKey) ?? 0) + 1;
    this.slotEpochs.set(slotKey, epoch);
    try {
      const ctx = this.ensureContext();
      const token = getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const res = await fetch(url, { cache: 'no-store', headers });
      if (!res.ok) return null;
      const arrayBuf = await res.arrayBuffer();
      const audioBuf = await ctx.decodeAudioData(arrayBuf);
      if (this.slotEpochs.get(slotKey) !== epoch) {
        return null;
      }
      this.buffers.set(slotKey, audioBuf);
      this.bufferSources.set(slotKey, cacheKey || url);
      this.recomputeDuration();
      this.emit();
      return audioBuf;
    } catch {
      return null;
    }
  }

  public invalidateSlots(slots?: string[]): void {
    if (!slots) {
      this.buffers.clear();
      this.bufferSources.clear();
      for (const k of this.slotEpochs.keys()) {
        this.slotEpochs.set(k, (this.slotEpochs.get(k) ?? 0) + 1);
      }
      return;
    }
    for (const slot of slots) {
      this.buffers.delete(slot);
      this.bufferSources.delete(slot);
      this.slotEpochs.set(slot, (this.slotEpochs.get(slot) ?? 0) + 1);
    }
  }

  public hasBuffer(slotKey: string): boolean {
    return this.buffers.has(slotKey);
  }

  public async syncFromProject(
    project: ProjectState,
    options?: { forceSlots?: string[]; revisionKey?: string }
  ): Promise<void> {
    if (this.lastProjectId && this.lastProjectId !== project.project_id) {
      this.stop();
      this.invalidateSlots();
      this.channelConfigs.clear();
      this.channelLastSat.clear();
      this.channelLastApplied.clear();
      this.automatedParamsActive.clear();
      this.lastArrangementSig = '';
    }
    this.lastProjectId = project.project_id;
    this.currentProject = project;
    this.bpm = project.analysis.bpm || 100;

    const nextArrangementSig = [
      project.analysis.bpm,
      project.analysis.time_signature,
      project.song_structure.total_bars,
      Object.entries(project.tracks)
        .filter(([, t]) => Boolean(t))
        .map(([id, t]) => {
          const autoSig = t!.automation
            ? (['volume', 'pan', 'filter', 'reverb'] as const)
                .map((p) => {
                  const pts = t!.automation?.[p];
                  return pts && pts.length > 0
                    ? `${p}:${pts.map((pt) => `${pt.bar}@${pt.value}`).join(',')}`
                    : '';
                })
                .filter(Boolean)
                .join(';')
            : '';
          const baseSig =
            t!.type === 'audio'
              ? `${id}:a:${t!.clips
                  .map(
                    (c) =>
                      `${c.id}:${c.source}:${c.start_bar}:${c.trim_start_sec}:${c.trim_end_sec ?? ''}:${c.offset_ms ?? 0}`
                  )
                  .join(',')}`
              : `${id}:m:${t!.instrument || ''}:${t!.notes
                  .map((n) => `${n.pitch}:${n.start_beat}:${n.duration}`)
                  .join(';')}`;
          return autoSig ? `${baseSig}|auto=${autoSig}` : baseSig;
        })
        .join('|'),
    ].join('::');
    const arrangementChanged =
      this.lastArrangementSig !== '' && this.lastArrangementSig !== nextArrangementSig;
    this.lastArrangementSig = nextArrangementSig;

    // Remove deleted tracks from channelConfigs so orphaned solo/mute flags never affect remaining tracks
    const activeTrackIds = new Set(
      Object.entries(project.tracks)
        .filter(([, track]) => Boolean(track))
        .map(([trackId]) => trackId)
    );
    for (const existingId of Array.from(this.channelConfigs.keys())) {
      if (!activeTrackIds.has(existingId)) {
        this.channelConfigs.delete(existingId);
        this.channelLastSat.delete(existingId);
        this.channelLastApplied.delete(existingId);
        const gain = this.channelGains.get(existingId);
        if (gain && this.ctx) {
          gain.gain.cancelScheduledValues(this.ctx.currentTime);
          gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
        }
      }
    }

    // Update channel mute/solo/volume/pan/3-band EQ/Send FX/Channel FX Rack
    for (const [trackId, track] of Object.entries(project.tracks)) {
      if (!track) continue;
      this.mergeChannelConfig(trackId, {
        id: trackId,
        mute: Boolean(track.mute),
        solo: Boolean(track.solo),
        volume: track.volume ?? 0.85,
        pan: track.pan ?? 0.0,
        lowDb: track.low_db ?? 0.0,
        midDb: track.mid_db ?? 0.0,
        highDb: track.high_db ?? 0.0,
        reverbSend: track.reverb_send ?? 0.0,
        delaySend: track.delay_send ?? 0.0,
        compThresholdDb: track.comp_threshold_db ?? -18.0,
        compRatio: track.comp_ratio ?? 1.0,
        stereoWidth: track.stereo_width ?? 1.0,
        sidechainDuck: track.sidechain_duck ?? 0.0,
        saturation: track.saturation ?? 0.0,
      });
    }
    this.applyChannelRouting();
    this.setMasterFx({
      masterCompAmount: project.mastering?.master_comp_amount ?? 0.0,
      masterStereoWidth: project.mastering?.master_stereo_width ?? 1.0,
      masterWarmth: project.mastering?.master_warmth ?? 0.0,
    });
    this.updateDelayTempo();

    // Fetch backend audio refs when missing, forced, or source revision changed
    const pid = project.project_id;
    const forceSet = new Set(options?.forceSlots ?? []);
    const autotuneEnabled = project.autotune_settings?.enabled !== false;
    if (!autotuneEnabled) {
      this.invalidateSlots(['autotune']);
    }

    const refs: Array<[string, string | null | undefined]> = [
      ['raw', project.audio_assets.raw_input_ref],
      ['dry', project.audio_assets.dry_denoised_ref],
      ['autotune', autotuneEnabled ? project.audio_assets.tuned_vocal_ref : null],
      ['ai_mix', project.audio_assets.rendered_mix_ref],
      ['preserve', project.audio_assets.preserve_mix_ref],
      ['enhance', project.audio_assets.enhance_mix_ref],
      ['accompaniment', project.audio_assets.accompaniment_ref],
    ];

    // Also include any custom clip sources from audio tracks (e.g. vocal overdubs, texture, or imported clips)
    const standardVocalSlotRefs = new Set([
      'vocal',
      'raw_input_ref',
      'dry_denoised_ref',
      'tuned_vocal_ref',
    ]);
    const seenSources = new Set<string>(refs.map(([, r]) => r || '').filter(Boolean));
    for (const track of Object.values(project.tracks)) {
      if (!track || track.type !== 'audio') continue;
      for (const clip of track.clips || []) {
        if (
          !clip.source ||
          clip.source.startsWith('idb://') ||
          clip.source === 'overdub' ||
          standardVocalSlotRefs.has(clip.source)
        ) {
          continue;
        }
        if (!seenSources.has(clip.source)) {
          seenSources.add(clip.source);
          refs.push([clip.source, clip.source]);
        }
      }
    }

    let reloadedForced = false;
    await Promise.all(
      refs.map(async ([slot, ref]) => {
        if (!ref) {
          const prevSource = this.bufferSources.get(slot);
          const isBlobLoaded = Boolean(prevSource && prevSource.startsWith('blob:'));
          if (this.buffers.has(slot) && !(slot === 'raw' && isBlobLoaded)) {
            this.invalidateSlots([slot]);
          }
          return;
        }
        const url = resolveAudioUrl(ref, pid);
        if (!url) return;
        const cacheKey = options?.revisionKey ? `${url}#${options.revisionKey}` : url;
        const prevSource = this.bufferSources.get(slot);
        const isBlobLoaded = Boolean(prevSource && prevSource.startsWith('blob:'));
        const sourceChanged = Boolean(prevSource && !isBlobLoaded && prevSource !== cacheKey);
        const shouldLoad = forceSet.has(slot) || !this.buffers.has(slot) || sourceChanged;
        if (!shouldLoad) return;
        const buf = await this.loadAudioFromUrl(slot, url, cacheKey);
        if (buf && forceSet.has(slot)) {
          reloadedForced = true;
        }
      })
    );

    this.recomputeDuration();
    if ((reloadedForced || arrangementChanged) && this.isPlayingState) {
      const offset = this.getCurrentTimeSec();
      this.stopSourcesOnly();
      this.startFromOffset(offset);
      return;
    }
    this.emit();
  }

  private recomputeDuration(): void {
    let maxDur = 0;
    for (const buf of this.buffers.values()) {
      if (buf.duration > maxDur) maxDur = buf.duration;
    }
    if (this.currentProject) {
      const bars = this.currentProject.song_structure.total_bars || 8;
      const secPerBar = this.getSecPerBar();
      const midiDur = bars * secPerBar;
      if (midiDur > maxDur) maxDur = midiDur;

      for (const [trackId, track] of Object.entries(this.currentProject.tracks)) {
        if (!track || track.type !== 'audio') continue;
        for (const clip of track.clips || []) {
          const buf = this.resolveBufferForClip(clip, trackId);
          const clipStart = Math.max(0, (clip.start_bar - 1) * secPerBar + (clip.offset_ms ?? 0) / 1000);
          const rawEnd = clip.trim_end_sec ?? buf?.duration ?? 4;
          const clipDur = Math.max(0, rawEnd - (clip.trim_start_sec || 0));
          if (clipStart + clipDur > maxDur) maxDur = clipStart + clipDur;
        }
      }
    }
    this.durationSec = Math.max(maxDur, 4);
  }

  public getClipBufferDuration(clip: AudioClip, trackId = 'vocal'): number | null {
    const buf = this.resolveBufferForClip(clip, trackId);
    return buf ? buf.duration : null;
  }

  /**
   * Sample normalized amplitude peaks [0..1] for a given decoded AudioBuffer slice.
   * Uses a WeakMap cache keyed by buffer + slice bounds for smooth 60fps DAW rendering.
   */
  private extractBufferPeaks(
    buf: AudioBuffer,
    startSec: number,
    endSec: number,
    bucketCount = 72
  ): number[] {
    const buckets = Math.max(8, Math.min(512, Math.round(bucketCount)));
    const safeStart = Math.max(0, Math.min(buf.duration, startSec));
    const safeEnd = Math.max(safeStart + 0.05, Math.min(buf.duration, endSec));
    const cacheKey = `${safeStart.toFixed(2)}:${safeEnd.toFixed(2)}:${buckets}`;

    let bufCache = this.waveformCache.get(buf);
    if (!bufCache) {
      bufCache = new Map();
      this.waveformCache.set(buf, bufCache);
    }
    const cached = bufCache.get(cacheKey);
    if (cached) return cached;

    const data = buf.getChannelData(0);
    const totalSamples = data.length;
    const startIdx = Math.max(0, Math.floor((safeStart / buf.duration) * totalSamples));
    const endIdx = Math.min(totalSamples, Math.ceil((safeEnd / buf.duration) * totalSamples));
    const span = Math.max(1, endIdx - startIdx);
    const step = span / buckets;
    const stride = Math.max(1, Math.floor(step / 48));

    const rawPeaks = new Array<number>(buckets).fill(0);
    let maxPeak = 0.001;
    for (let b = 0; b < buckets; b++) {
      const from = startIdx + Math.floor(b * step);
      const to = Math.min(endIdx, startIdx + Math.ceil((b + 1) * step));
      let peak = 0;
      for (let i = from; i < to; i += stride) {
        const v = Math.abs(data[i]);
        if (v > peak) peak = v;
      }
      rawPeaks[b] = peak;
      if (peak > maxPeak) maxPeak = peak;
    }

    const scale = maxPeak > 0.05 ? 1 / maxPeak : 1;
    const normalized = rawPeaks.map((p) => Math.max(0.06, Math.min(1, p * scale)));
    bufCache.set(cacheKey, normalized);
    return normalized;
  }

  public getWaveformPeaksForSlot(slotKey: string, bucketCount = 72): number[] | null {
    const buf = this.buffers.get(slotKey);
    if (!buf) return null;
    return this.extractBufferPeaks(buf, 0, buf.duration, bucketCount);
  }

  public getWaveformPeaksForClip(
    clip: AudioClip,
    trackId = 'vocal',
    bucketCount = 72
  ): number[] | null {
    const buf = this.resolveBufferForClip(clip, trackId);
    if (!buf) return null;
    const startSec = clip.trim_start_sec || 0;
    const endSec = clip.trim_end_sec ?? buf.duration;
    return this.extractBufferPeaks(buf, startSec, endSec, bucketCount);
  }

  private resolveBufferForClip(clip: AudioClip, trackId: string): AudioBuffer | undefined {
    const src = clip.source || '';
    if (trackId === 'vocal') {
      if (src.startsWith('idb://overdub') || clip.id.startsWith('clip_overdub_') || src === 'overdub') {
        return this.buffers.get(src) || this.buffers.get(clip.id) || this.buffers.get('overdub');
      }
      const assets = this.currentProject?.audio_assets;
      const isMainVocalSource =
        !src ||
        src === 'vocal' ||
        src === 'raw_input_ref' ||
        src === 'dry_denoised_ref' ||
        src === 'tuned_vocal_ref' ||
        src === assets?.raw_input_ref ||
        src === assets?.dry_denoised_ref ||
        src === assets?.tuned_vocal_ref;

      if (isMainVocalSource) {
        if (this.abMode === 'raw' && this.buffers.has('raw')) return this.buffers.get('raw');
        if (this.abMode === 'dry' && this.buffers.has('dry')) return this.buffers.get('dry');
        if (
          (this.abMode === 'autotune' || this.abMode === 'ai_mix') &&
          this.currentProject?.autotune_settings?.enabled !== false &&
          this.buffers.has('autotune')
        ) {
          return this.buffers.get('autotune');
        }
        const fallbackKey = this.getVocalSlot();
        return fallbackKey ? this.buffers.get(fallbackKey) : undefined;
      }
      if (this.buffers.has(src)) return this.buffers.get(src);
      if (this.buffers.has(clip.id)) return this.buffers.get(clip.id);
      return undefined;
    }

    if (this.buffers.has(src)) return this.buffers.get(src);
    if (this.buffers.has(clip.id)) return this.buffers.get(clip.id);
    return undefined;
  }

  private clampEqDb(value: number | undefined, fallback = 0): number {
    return clampFinite(value, -12, 12, fallback);
  }

  private clampSend(value: number | undefined, fallback = 0): number {
    return clampFinite(value, 0, 1, fallback);
  }

  private mergeChannelConfig(trackId: string, patch: Partial<TrackChannelConfig>): TrackChannelConfig {
    const prev = this.channelConfigs.get(trackId);
    const next: TrackChannelConfig = {
      id: trackId,
      mute: patch.mute ?? prev?.mute ?? false,
      solo: patch.solo ?? prev?.solo ?? false,
      volume: clampFinite(patch.volume, 0, 1.2, prev?.volume ?? 0.85),
      pan: clampFinite(patch.pan, -1, 1, prev?.pan ?? 0),
      lowDb: this.clampEqDb(patch.lowDb, prev?.lowDb ?? 0),
      midDb: this.clampEqDb(patch.midDb, prev?.midDb ?? 0),
      highDb: this.clampEqDb(patch.highDb, prev?.highDb ?? 0),
      reverbSend: this.clampSend(patch.reverbSend, prev?.reverbSend ?? 0),
      delaySend: this.clampSend(patch.delaySend, prev?.delaySend ?? 0),
      compThresholdDb: clampFinite(patch.compThresholdDb, -60, 0, prev?.compThresholdDb ?? -18),
      compRatio: clampFinite(patch.compRatio, 1, 20, prev?.compRatio ?? 1),
      stereoWidth: clampFinite(patch.stereoWidth, 0, 2, prev?.stereoWidth ?? 1),
      sidechainDuck: clampFinite(patch.sidechainDuck, 0, 1, prev?.sidechainDuck ?? 0),
      saturation: clampFinite(patch.saturation, 0, 1, prev?.saturation ?? 0),
    };
    this.channelConfigs.set(trackId, next);
    return next;
  }

  private updateDelayTempo(): void {
    if (!this.ctx || !this.delayLeftNode || !this.delayRightNode) return;
    const syncSec = this.getSyncDelaySec();
    const now = this.ctx.currentTime;
    this.delayLeftNode.delayTime.setTargetAtTime(syncSec, now, 0.03);
    this.delayRightNode.delayTime.setTargetAtTime(syncSec, now, 0.03);
  }

  public setChannelConfig(cfg: TrackChannelConfig): void {
    this.mergeChannelConfig(cfg.id, cfg);
    this.applyChannelRouting();
  }

  public setChannelEq(
    trackId: string,
    eq: { lowDb?: number; midDb?: number; highDb?: number }
  ): void {
    this.mergeChannelConfig(trackId, eq);
    this.applyChannelRouting();
  }

  public setChannelSends(
    trackId: string,
    sends: { reverbSend?: number; delaySend?: number }
  ): void {
    this.mergeChannelConfig(trackId, sends);
    this.applyChannelRouting();
  }

  public setChannelFx(
    trackId: string,
    patch: {
      compThresholdDb?: number;
      compRatio?: number;
      stereoWidth?: number;
      sidechainDuck?: number;
      saturation?: number;
    }
  ): void {
    this.mergeChannelConfig(trackId, patch);
    this.applyChannelRouting();
  }

  public setMasterFx(patch: MasterFxConfig): void {
    this.masterFxConfig = {
      masterCompAmount: clampFinite(
        patch.masterCompAmount,
        0,
        1,
        this.masterFxConfig.masterCompAmount
      ),
      masterStereoWidth: clampFinite(
        patch.masterStereoWidth,
        0.5,
        2,
        this.masterFxConfig.masterStereoWidth
      ),
      masterWarmth: clampFinite(patch.masterWarmth, 0, 1, this.masterFxConfig.masterWarmth),
    };
    this.applyMasterFx();
  }

  private applyMasterFx(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const { masterCompAmount, masterStereoWidth, masterWarmth } = this.masterFxConfig;

    if (this.masterGlueComp) {
      if (masterCompAmount <= 0.005) {
        this.masterGlueComp.threshold.setTargetAtTime(0, now, 0.02);
        this.masterGlueComp.ratio.setTargetAtTime(1, now, 0.02);
        this.masterGlueComp.knee.setTargetAtTime(0, now, 0.02);
      } else {
        this.masterGlueComp.threshold.setTargetAtTime(-6 - masterCompAmount * 18, now, 0.02);
        this.masterGlueComp.ratio.setTargetAtTime(1 + masterCompAmount * 3.5, now, 0.02);
        this.masterGlueComp.knee.setTargetAtTime(10, now, 0.02);
        this.masterGlueComp.attack.setTargetAtTime(0.015, now, 0.02);
        this.masterGlueComp.release.setTargetAtTime(0.18, now, 0.02);
      }
    }

    if (this.masterWarmthShaper && Math.abs(this.masterLastWarmth - masterWarmth) > 0.001) {
      this.masterWarmthShaper.curve = createWarmthCurve(masterWarmth * 0.75);
      this.masterLastWarmth = masterWarmth;
    }

    if (this.masterWidthGain) {
      this.masterWidthGain.gain.setTargetAtTime(masterStereoWidth, now, 0.02);
    }
  }

  public setFxBusConfig(cfg: {
    reverbReturn?: number;
    delayReturn?: number;
    bypassed?: boolean;
  }): void {
    if (cfg.reverbReturn !== undefined) {
      this.reverbReturnLevel = Math.max(0, Math.min(1.2, cfg.reverbReturn));
    }
    if (cfg.delayReturn !== undefined) {
      this.delayReturnLevel = Math.max(0, Math.min(1.2, cfg.delayReturn));
    }
    if (cfg.bypassed !== undefined) {
      this.fxBypassed = cfg.bypassed;
    }
    if (this.ctx) {
      const now = this.ctx.currentTime;
      if (this.reverbReturnGain) {
        this.reverbReturnGain.gain.setTargetAtTime(
          this.fxBypassed ? 0 : this.reverbReturnLevel,
          now,
          0.02
        );
      }
      if (this.delayReturnGain) {
        this.delayReturnGain.gain.setTargetAtTime(
          this.fxBypassed ? 0 : this.delayReturnLevel,
          now,
          0.02
        );
      }
    }
  }

  private getKickTriggerTimesSec(minSec: number, maxSec: number): number[] {
    const secPerBeat = this.getSecPerBeat();
    const drumNotes = this.currentProject?.tracks.drums?.notes || [];
    const kickNotes = drumNotes.filter((n) => n.pitch <= 37);
    const rawTimes: number[] = [];

    if (kickNotes.length > 0) {
      for (const n of kickNotes) {
        const t = n.start_beat * secPerBeat;
        if (t >= minSec && t <= maxSec) {
          rawTimes.push(t);
        }
      }
    } else {
      const firstBeat = Math.max(0, Math.floor(minSec / secPerBeat));
      const lastBeat = Math.floor(maxSec / secPerBeat);
      for (let b = firstBeat; b <= lastBeat; b++) {
        rawTimes.push(b * secPerBeat);
      }
    }

    rawTimes.sort((a, b) => a - b);
    const deduped: number[] = [];
    for (const t of rawTimes) {
      if (deduped.length === 0 || t - deduped[deduped.length - 1] >= 0.04) {
        deduped.push(t);
      }
    }
    return deduped;
  }

  private scheduleSidechainDucking(
    ctx: AudioContext,
    anchorTime: number,
    offsetSec: number,
    playbackEndSec: number,
    onlyTrackIds?: Set<string>
  ): void {
    const secPerBeat = this.getSecPerBeat();
    const releaseSec = Math.min(0.32, Math.max(0.12, secPerBeat * 0.48));
    const attackSec = 0.006;
    const kickTimes = this.getKickTriggerTimesSec(Math.max(0, offsetSec - releaseSec), playbackEndSec);
    const futureKicks = kickTimes.filter((t) => t >= offsetSec);
    const prevKicks = kickTimes.filter((t) => t < offsetSec);
    const lastPrevKick = prevKicks.length > 0 ? prevKicks[prevKicks.length - 1] : null;
    const firstFutureKickSec = futureKicks.length > 0 ? futureKicks[0] : Infinity;

    for (const [id, cfg] of this.channelConfigs.entries()) {
      if (onlyTrackIds && !onlyTrackIds.has(id)) continue;
      const duckGain = this.channelDuckGains.get(id);
      if (!duckGain) continue;
      const duck = clampFinite(cfg.sidechainDuck, 0, 1, 0);
      duckGain.gain.cancelScheduledValues(anchorTime);
      if (duck <= 0.01 || !this.isPlayingState) {
        duckGain.gain.setTargetAtTime(1.0, ctx.currentTime, 0.02);
        continue;
      }

      const minGain = Math.max(0.12, 1.0 - duck * 0.82);
      let prevEndedContinuous = false;

      if (lastPrevKick !== null) {
        const elapsed = offsetSec - lastPrevKick;
        if (elapsed > 0 && elapsed < releaseSec) {
          const frac = elapsed / releaseSec;
          const cur = Math.max(minGain, Math.min(1.0, minGain * Math.pow(1.0 / minGain, frac)));
          duckGain.gain.setValueAtTime(cur, anchorTime);
          const releaseEndSec = lastPrevKick + releaseSec;
          if (firstFutureKickSec < releaseEndSec) {
            const nextWhen = anchorTime + (firstFutureKickSec - offsetSec);
            const endFrac = (firstFutureKickSec - lastPrevKick) / releaseSec;
            const endGain = Math.max(minGain, Math.min(1.0, minGain * Math.pow(1.0 / minGain, endFrac)));
            if (nextWhen > anchorTime + 0.001) {
              duckGain.gain.exponentialRampToValueAtTime(endGain, nextWhen);
            }
            prevEndedContinuous = true;
          } else {
            duckGain.gain.exponentialRampToValueAtTime(1.0, anchorTime + (releaseSec - elapsed));
          }
        } else {
          duckGain.gain.setValueAtTime(1.0, anchorTime);
        }
      } else {
        duckGain.gain.setValueAtTime(1.0, anchorTime);
      }

      for (let i = 0; i < futureKicks.length; i++) {
        const kickSec = futureKicks[i];
        const nextKickSec = i + 1 < futureKicks.length ? futureKicks[i + 1] : Infinity;
        const spacing = nextKickSec - kickSec;
        const when = anchorTime + (kickSec - offsetSec);
        if (!prevEndedContinuous) {
          duckGain.gain.setValueAtTime(1.0, when);
        }
        const effectiveAttack = Math.min(attackSec, Math.max(0.002, spacing * 0.35));
        duckGain.gain.linearRampToValueAtTime(minGain, when + effectiveAttack);

        if (kickSec + releaseSec <= nextKickSec) {
          duckGain.gain.exponentialRampToValueAtTime(1.0, when + releaseSec);
          prevEndedContinuous = false;
        } else {
          const nextWhen = anchorTime + (nextKickSec - offsetSec);
          const spanAfterAttack = Math.max(0.001, releaseSec - effectiveAttack);
          const elapsedAfterAttack = Math.max(0, spacing - effectiveAttack);
          const frac = Math.min(1, elapsedAfterAttack / spanAfterAttack);
          const endGain = Math.max(minGain, Math.min(1.0, minGain * Math.pow(1.0 / minGain, frac)));
          if (nextWhen > when + effectiveAttack + 0.001) {
            duckGain.gain.exponentialRampToValueAtTime(endGain, nextWhen);
          }
          prevEndedContinuous = true;
        }
      }
    }
  }

  private applyChannelRouting(scheduleDynamic = true): void {
    if (!this.ctx) return;
    const anySolo = Array.from(this.channelConfigs.values()).some((c) => c.solo);
    const now = this.ctx.currentTime;
    const duckChangedTracks = new Set<string>();
    const autoRescheduleTracks = new Set<string>();

    for (const [id, cfg] of this.channelConfigs.entries()) {
      const {
        gain,
        duckGain,
        lowEq,
        midEq,
        highEq,
        filter,
        comp,
        saturator,
        panner,
        widthGain,
        reverbSendGain,
        delaySendGain,
      } = this.getOrCreateChannelNodes(id);
      const prev = this.channelLastApplied.get(id);
      const audible = !cfg.mute && (!anySolo || cfg.solo);
      const targetGain = audible ? Math.max(0, Math.min(1.2, cfg.volume)) : 0;

      if (!audible) {
        for (const p of ['volume', 'pan', 'filter', 'reverb'] as const) {
          this.automatedParamsActive.delete(`${id}:${p}`);
        }
      } else if (scheduleDynamic && this.isPlayingState) {
        const trackAuto = this.currentProject?.tracks[id]?.automation;
        if (trackAuto) {
          const hasMissingActiveAuto = (['volume', 'pan', 'filter', 'reverb'] as const).some(
            (p) => (trackAuto[p]?.length ?? 0) > 0 && !this.automatedParamsActive.has(`${id}:${p}`)
          );
          if (!prev?.audible || hasMissingActiveAuto) {
            autoRescheduleTracks.add(id);
          }
        }
      }

      const gainAutoActive =
        this.isPlayingState && this.automatedParamsActive.has(`${id}:volume`) && audible;
      if (!gainAutoActive && (!prev || Math.abs(prev.targetGain - targetGain) > 0.0005)) {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setTargetAtTime(targetGain, now, 0.015);
      }

      const lowDb = this.clampEqDb(cfg.lowDb);
      const midDb = this.clampEqDb(cfg.midDb);
      const highDb = this.clampEqDb(cfg.highDb);
      if (!prev || prev.lowDb !== lowDb) lowEq.gain.setTargetAtTime(lowDb, now, 0.02);
      if (!prev || prev.midDb !== midDb) midEq.gain.setTargetAtTime(midDb, now, 0.02);
      if (!prev || prev.highDb !== highDb) highEq.gain.setTargetAtTime(highDb, now, 0.02);

      const filterAutoActive =
        this.isPlayingState && this.automatedParamsActive.has(`${id}:filter`) && audible;
      const filterShouldReset = !filterAutoActive;
      if (filterShouldReset && (!prev || !prev.filterReset)) {
        filter.frequency.cancelScheduledValues(now);
        filter.frequency.setTargetAtTime(20000, now, 0.02);
      }

      const ratio = clampFinite(cfg.compRatio, 1, 20, 1);
      const thresholdDb = clampFinite(cfg.compThresholdDb, -60, 0, -18);
      if (!prev || prev.compRatio !== ratio || prev.compThresholdDb !== thresholdDb) {
        if (ratio <= 1.01) {
          comp.threshold.setTargetAtTime(0, now, 0.02);
          comp.ratio.setTargetAtTime(1, now, 0.02);
          comp.knee.setTargetAtTime(0, now, 0.02);
        } else {
          comp.threshold.setTargetAtTime(thresholdDb, now, 0.02);
          comp.ratio.setTargetAtTime(ratio, now, 0.02);
          comp.knee.setTargetAtTime(6, now, 0.02);
        }
      }

      const sat = clampFinite(cfg.saturation, 0, 1, 0);
      if ((this.channelLastSat.get(id) ?? -1) !== sat) {
        saturator.curve = createWarmthCurve(sat);
        this.channelLastSat.set(id, sat);
      }

      const targetPan = Math.max(-1, Math.min(1, cfg.pan));
      const panAutoActive =
        this.isPlayingState && this.automatedParamsActive.has(`${id}:pan`) && audible;
      if (!panAutoActive && (!prev || Math.abs(prev.pan - targetPan) > 0.0005)) {
        panner.pan.cancelScheduledValues(now);
        panner.pan.setTargetAtTime(targetPan, now, 0.015);
      }

      const stereoWidth = clampFinite(cfg.stereoWidth, 0, 2, 1);
      if (!prev || prev.stereoWidth !== stereoWidth) {
        widthGain.gain.setTargetAtTime(stereoWidth, now, 0.02);
      }

      const duck = clampFinite(cfg.sidechainDuck, 0, 1, 0);
      const duckActive = this.isPlayingState && duck > 0.01;
      if (!duckActive) {
        if (!prev || prev.duckActive) {
          duckGain.gain.cancelScheduledValues(now);
          duckGain.gain.setTargetAtTime(1.0, now, 0.02);
        }
      } else if (!prev || !prev.duckActive || Math.abs(prev.duckAmount - duck) > 0.001) {
        duckChangedTracks.add(id);
      }

      const targetReverb = audible ? this.clampSend(cfg.reverbSend) * 0.55 : 0;
      const reverbAutoActive = this.isPlayingState && this.automatedParamsActive.has(`${id}:reverb`) && audible;
      if (!reverbAutoActive && (!prev || Math.abs(prev.reverbSend - targetReverb) > 0.0005)) {
        reverbSendGain.gain.cancelScheduledValues(now);
        reverbSendGain.gain.setTargetAtTime(targetReverb, now, 0.02);
      }

      const targetDelay = audible ? this.clampSend(cfg.delaySend) * 0.5 : 0;
      if (!prev || Math.abs(prev.delaySend - targetDelay) > 0.0005) {
        delaySendGain.gain.setTargetAtTime(targetDelay, now, 0.02);
      }

      this.channelLastApplied.set(id, {
        audible,
        targetGain: gainAutoActive && prev ? prev.targetGain : targetGain,
        pan: panAutoActive && prev ? prev.pan : targetPan,
        lowDb,
        midDb,
        highDb,
        compThresholdDb: thresholdDb,
        compRatio: ratio,
        stereoWidth,
        reverbSend: reverbAutoActive && prev ? prev.reverbSend : targetReverb,
        delaySend: targetDelay,
        duckActive,
        duckAmount: duck,
        filterReset: filterShouldReset,
      });
    }

    if (scheduleDynamic && this.isPlayingState && duckChangedTracks.size > 0) {
      const playbackEndSec = this.loopEnabled
        ? this.getActiveLoopBoundsSec().endSec
        : this.durationSec;
      this.scheduleSidechainDucking(
        this.ctx,
        now,
        this.getCurrentTimeSec(),
        playbackEndSec,
        duckChangedTracks
      );
    }

    if (scheduleDynamic && this.isPlayingState && autoRescheduleTracks.size > 0) {
      this.scheduleTrackAutomation(this.ctx, now, this.getCurrentTimeSec(), autoRescheduleTracks);
    }
  }

  public setPreferPreRenderedMix(enabled: boolean): void {
    if (this.preferPreRenderedMix === enabled) return;
    this.preferPreRenderedMix = enabled;
    if (this.isPlayingState) {
      const offset = this.getCurrentTimeSec();
      this.stopSourcesOnly();
      this.startFromOffset(offset);
    } else {
      this.emit();
    }
  }

  /**
   * Instant A/B switch between Raw / Dry / Auto-Tune / AI Mix without losing playback offset.
   */
  public setABMode(mode: VocalABMode): void {
    if (this.abMode === mode) return;
    this.abMode = mode;
    if (this.isPlayingState) {
      const offset = this.getCurrentTimeSec();
      this.stopSourcesOnly();
      this.startFromOffset(offset);
    } else {
      this.emit();
    }
  }

  public setLoop(enabled: boolean): void {
    this.loopEnabled = enabled;
    if (this.isPlayingState) {
      const cur = this.getCurrentTimeSec();
      this.stopSourcesOnly();
      this.startFromOffset(cur);
    } else {
      this.emit();
    }
  }

  public setLoopRegionBars(startBar: number | null, endBar: number | null): void {
    if (startBar === null || endBar === null || endBar <= startBar) {
      this.loopRegionBars = null;
    } else {
      const clampedStart = Math.max(1, startBar);
      const clampedEnd = Math.max(clampedStart + 1, endBar);
      this.loopRegionBars = { startBar: clampedStart, endBar: clampedEnd };
    }
    if (this.isPlayingState && this.loopEnabled) {
      const cur = this.getCurrentTimeSec();
      this.stopSourcesOnly();
      this.startFromOffset(cur);
    } else {
      this.emit();
    }
  }

  public setBpm(bpm: number): void {
    const clamped = Math.max(40, Math.min(220, bpm));
    const prevSecPerBeat = this.getSecPerBeat();
    const curSec = this.getCurrentTimeSec();
    const curBeat = prevSecPerBeat > 0 ? curSec / prevSecPerBeat : 0;

    this.bpm = clamped;
    this.recomputeDuration();
    this.updateDelayTempo();

    const nextSec = Math.max(0, Math.min(this.durationSec, curBeat * this.getSecPerBeat()));
    this.pauseOffsetSec = nextSec;
    if (this.isPlayingState) {
      this.stopSourcesOnly();
      this.startFromOffset(nextSec);
    } else {
      this.emit();
    }
  }

  public play(fromSec?: number): void {
    let offset = fromSec !== undefined ? fromSec : this.pauseOffsetSec;
    if (fromSec === undefined && this.loopEnabled) {
      const { startSec, endSec } = this.getActiveLoopBoundsSec();
      if (endSec > startSec && (offset < startSec || offset >= endSec)) {
        offset = startSec;
      }
    }
    this.startFromOffset(offset);
  }

  public pause(): void {
    if (!this.isPlayingState) return;
    this.pauseOffsetSec = this.getCurrentTimeSec();
    this.isPlayingState = false;
    this.stopSourcesOnly();
    this.stopAnimationLoop();
    this.emit();
  }

  public stop(): void {
    this.isPlayingState = false;
    this.pauseOffsetSec = 0;
    this.stopSourcesOnly();
    this.stopAnimationLoop();
    this.emit();
  }

  public seek(sec: number): void {
    const clamped = Math.max(0, Math.min(sec, this.durationSec));
    this.pauseOffsetSec = clamped;
    if (this.isPlayingState) {
      this.stopSourcesOnly();
      this.startFromOffset(clamped);
    } else {
      this.emit();
    }
  }

  public seekToBar(bar: number): void {
    const sec = Math.max(0, (Math.max(1, bar) - 1) * this.getSecPerBar());
    this.seek(sec);
  }

  private startFromOffset(offsetSec: number): void {
    const ctx = this.ensureContext();
    this.stopSourcesOnly();

    const { startSec: loopStartSec, endSec: loopEndSec } = this.getActiveLoopBoundsSec();
    if (this.loopEnabled && loopEndSec > loopStartSec) {
      if (offsetSec < loopStartSec || offsetSec >= loopEndSec) {
        offsetSec = loopStartSec;
      }
      this.pauseOffsetSec = offsetSec;
    }

    // Common sample-accurate anchor t=0 (+25ms lookahead for <10ms sync)
    const scheduleAnchor = ctx.currentTime + 0.025;
    this.playStartOffsetSec = offsetSec;
    this.startContextTime = scheduleAnchor - offsetSec;
    this.isPlayingState = true;

    const playbackEndSec = this.loopEnabled ? loopEndSec : this.durationSec;

    const vocalClips = this.currentProject?.tracks.vocal?.clips || [];
    const textureClips = this.currentProject?.tracks.texture?.clips || [];
    const hasExplicitClips = vocalClips.length > 0 || textureClips.length > 0;
    const tracks = this.currentProject?.tracks;
    const hasMidiNotes = Boolean(
      tracks &&
      (tracks.drums?.notes?.length ||
        tracks.bass?.notes?.length ||
        tracks.harmony?.notes?.length ||
        tracks.lead?.notes?.length)
    );

    // 1. Pre-rendered full mix buffer only when CreatePage requests it; Studio DAW always uses live multi-track mixer
    const activeKey = this.pickActiveBufferKey();
    const isPreRenderedFullMix =
      this.preferPreRenderedMix &&
      (activeKey === 'preserve' ||
        activeKey === 'enhance' ||
        (activeKey === 'ai_mix' && !hasExplicitClips && this.buffers.has('ai_mix')));

    if (isPreRenderedFullMix && activeKey) {
      const fullBuf = this.buffers.get(activeKey);
      if (fullBuf && offsetSec < Math.min(fullBuf.duration, playbackEndSec)) {
        const src = ctx.createBufferSource();
        src.buffer = fullBuf;
        src.loop = false;
        src.connect(this.masterGain!);
        const playDur = Math.max(0.01, Math.min(fullBuf.duration, playbackEndSec) - offsetSec);
        src.start(scheduleAnchor, offsetSec, playDur);
        this.activeSources.push(src);
      }
    } else if (this.currentProject) {
      // 1a. Vocal track: schedule every AudioClip when present, otherwise fallback to active vocal slot
      if (vocalClips.length > 0) {
        for (const clip of vocalClips) {
          this.scheduleAudioClip(ctx, clip, 'vocal', scheduleAnchor, offsetSec, playbackEndSec);
        }
      } else {
        const vocalKey = this.pickActiveVocalBufferKey();
        const vocalBuf = vocalKey ? this.buffers.get(vocalKey) : undefined;
        if (vocalBuf && offsetSec < Math.min(vocalBuf.duration, playbackEndSec)) {
          const src = ctx.createBufferSource();
          src.buffer = vocalBuf;
          src.loop = false;
          const { gain } = this.getOrCreateChannelNodes('vocal');
          src.connect(gain);
          const playDur = Math.max(0.01, Math.min(vocalBuf.duration, playbackEndSec) - offsetSec);
          src.start(scheduleAnchor, offsetSec, playDur);
          this.activeSources.push(src);
        }
      }

      // 1b. Texture & any additional audio tracks: schedule every AudioClip
      for (const [trackId, track] of Object.entries(this.currentProject.tracks)) {
        if (!track || track.type !== 'audio' || trackId === 'vocal') continue;
        for (const clip of track.clips || []) {
          this.scheduleAudioClip(ctx, clip, trackId, scheduleAnchor, offsetSec, playbackEndSec);
        }
      }

      // 2. Live multi-track MIDI synth in Studio DAW; pre-rendered accompaniment when CreatePage prefers it or no MIDI notes exist
      const canUseAccompaniment =
        this.buffers.has('accompaniment') &&
        (((this.preferPreRenderedMix || !hasMidiNotes) &&
          (this.abMode === 'dry' || this.abMode === 'autotune' || this.abMode === 'raw')) ||
          (this.abMode === 'ai_mix' && !hasMidiNotes));
      if (canUseAccompaniment) {
        const accBuf = this.buffers.get('accompaniment')!;
        if (offsetSec < Math.min(accBuf.duration, playbackEndSec)) {
          const accSrc = ctx.createBufferSource();
          accSrc.buffer = accBuf;
          accSrc.loop = false;
          const { gain } = this.getOrCreateChannelNodes('harmony');
          accSrc.connect(gain);
          const playDur = Math.max(0.01, Math.min(accBuf.duration, playbackEndSec) - offsetSec);
          accSrc.start(scheduleAnchor, offsetSec, playDur);
          this.activeSources.push(accSrc);
        }
      } else {
        this.scheduleMidiTracks(scheduleAnchor, offsetSec, playbackEndSec);
      }
    }

    if (this.metronomeEnabled) {
      this.scheduleTransportMetronome(ctx, scheduleAnchor, offsetSec, playbackEndSec);
    }

    // Re-trigger loop boundary seamlessly at loopEndSec -> loopStartSec (include +25ms scheduleAnchor offset)
    if (this.loopEnabled && playbackEndSec > loopStartSec) {
      const loopDelayMs = Math.max(30, (playbackEndSec - offsetSec) * 1000 + 25);
      this.loopTimer = window.setTimeout(() => {
        if (this.isPlayingState && this.loopEnabled) {
          this.startFromOffset(loopStartSec);
        }
      }, loopDelayMs);
    }

    this.applyChannelRouting(false);
    this.scheduleSidechainDucking(ctx, scheduleAnchor, offsetSec, playbackEndSec);
    this.scheduleTrackAutomation(ctx, scheduleAnchor, offsetSec);
    this.startAnimationLoop();
    this.emit();
  }

  private scheduleTrackAutomation(
    _ctx: AudioContext,
    anchorTime: number,
    offsetSec: number,
    onlyTrackIds?: Set<string>
  ): void {
    const project = this.currentProject;
    if (!project) return;
    const secPerBar = this.getSecPerBar();
    const anySolo = Array.from(this.channelConfigs.values()).some((c) => c.solo);

    for (const [trackId, track] of Object.entries(project.tracks)) {
      if (onlyTrackIds && !onlyTrackIds.has(trackId)) continue;
      const auto = track?.automation;
      if (!track || !auto) continue;
      const cfg = this.channelConfigs.get(trackId);
      const audible = !(cfg?.mute ?? track.mute) && (!anySolo || Boolean(cfg?.solo ?? track.solo));
      if (!audible) continue;

      const { gain, panner, filter, reverbSendGain } = this.getOrCreateChannelNodes(trackId);
      const scheduleCurve = (
        paramName: 'volume' | 'pan' | 'filter' | 'reverb',
        points: Array<{ bar: number; value: number }> | undefined,
        param: AudioParam,
        mapVal: (norm: number) => number
      ) => {
        if (!points || points.length === 0) return;
        this.automatedParamsActive.add(`${trackId}:${paramName}`);
        const mappedPts = [...points]
          .sort((a, b) => a.bar - b.bar)
          .map((pt) => ({
            sec: Math.max(0, (pt.bar - 1) * secPerBar),
            val: mapVal(Math.max(0, Math.min(1, pt.value))),
          }));

        param.cancelScheduledValues(anchorTime);

        let prevIdx = -1;
        for (let i = 0; i < mappedPts.length; i++) {
          if (mappedPts[i].sec <= offsetSec) {
            prevIdx = i;
          } else {
            break;
          }
        }

        if (prevIdx === -1) {
          param.setValueAtTime(mappedPts[0].val, anchorTime);
          for (let i = 0; i < mappedPts.length; i++) {
            const relTime = anchorTime + (mappedPts[i].sec - offsetSec);
            if (i === 0) {
              param.setValueAtTime(mappedPts[0].val, relTime);
            } else {
              param.linearRampToValueAtTime(mappedPts[i].val, relTime);
            }
          }
          return;
        }

        if (prevIdx >= mappedPts.length - 1) {
          param.setValueAtTime(mappedPts[mappedPts.length - 1].val, anchorTime);
          return;
        }

        const a = mappedPts[prevIdx];
        const b = mappedPts[prevIdx + 1];
        const span = b.sec - a.sec;
        const frac = span > 0 ? Math.max(0, Math.min(1, (offsetSec - a.sec) / span)) : 0;
        const startVal = a.val + (b.val - a.val) * frac;
        param.setValueAtTime(startVal, anchorTime);

        for (let i = prevIdx + 1; i < mappedPts.length; i++) {
          const relTime = anchorTime + (mappedPts[i].sec - offsetSec);
          param.linearRampToValueAtTime(mappedPts[i].val, relTime);
        }
      };

      scheduleCurve('volume', auto.volume, gain.gain, (v) => Math.max(0.02, Math.min(1.2, v * 1.15)));
      scheduleCurve('pan', auto.pan, panner.pan, (v) => Math.max(-1, Math.min(1, v * 2 - 1)));
      scheduleCurve('filter', auto.filter, filter.frequency, (v) => 380 * Math.pow(20000 / 380, v));
      scheduleCurve('reverb', auto.reverb, reverbSendGain.gain, (v) => Math.max(0, Math.min(0.65, v * 0.55)));
    }
  }

  private scheduleAudioClip(
    ctx: AudioContext,
    clip: AudioClip,
    trackId: string,
    anchorTime: number,
    offsetSec: number,
    playbackEndSec: number
  ): void {
    const buf = this.resolveBufferForClip(clip, trackId);
    if (!buf) return;

    const secPerBar = this.getSecPerBar();
    const trimStart = Math.max(0, Math.min(buf.duration, clip.trim_start_sec || 0));
    const trimEnd =
      clip.trim_end_sec !== undefined && clip.trim_end_sec !== null
        ? Math.min(buf.duration, Math.max(trimStart, clip.trim_end_sec))
        : buf.duration;
    const segDur = trimEnd - trimStart;
    if (segDur <= 0.01) return;

    const rawTimelineStart =
      (Math.max(1, clip.start_bar || 1) - 1) * secPerBar + (clip.offset_ms ?? 0) / 1000;

    let effectiveTimelineStart = rawTimelineStart;
    let effectiveBufStart = trimStart;
    let effectiveDur = segDur;

    if (rawTimelineStart < 0) {
      const skip = -rawTimelineStart;
      effectiveTimelineStart = 0;
      effectiveBufStart += skip;
      effectiveDur -= skip;
    }

    if (effectiveDur <= 0.01 || effectiveTimelineStart >= playbackEndSec) return;

    const clippedDur = Math.min(effectiveDur, playbackEndSec - effectiveTimelineStart);
    if (effectiveTimelineStart + clippedDur <= offsetSec) return;

    const alreadyElapsed = Math.max(0, offsetSec - effectiveTimelineStart);
    const playWhen = anchorTime + Math.max(0, effectiveTimelineStart - offsetSec);
    const bufOffset = effectiveBufStart + alreadyElapsed;
    const playDur = clippedDur - alreadyElapsed;
    if (playDur <= 0.01 || bufOffset >= trimEnd) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = false;

    const clipGain = ctx.createGain();
    const fadeInSec = Math.min(effectiveDur * 0.5, Math.max(0, (clip.fade_in_ms ?? 0) / 1000));
    const fadeOutSec = Math.min(effectiveDur * 0.5, Math.max(0, (clip.fade_out_ms ?? 0) / 1000));
    const fullClipEndRel = effectiveDur;
    const fadeOutStartRel = Math.max(fadeInSec, fullClipEndRel - fadeOutSec);

    // Compute exact gain envelope accounting for playhead offset inside the clip
    const startGain =
      fadeInSec > 0 && alreadyElapsed < fadeInSec
        ? Math.max(0.0001, alreadyElapsed / fadeInSec)
        : alreadyElapsed > fadeOutStartRel && fadeOutSec > 0
          ? Math.max(0.0001, (fullClipEndRel - alreadyElapsed) / fadeOutSec)
          : 1.0;

    clipGain.gain.setValueAtTime(startGain, playWhen);
    if (fadeInSec > 0 && alreadyElapsed < fadeInSec) {
      clipGain.gain.linearRampToValueAtTime(1.0, playWhen + (fadeInSec - alreadyElapsed));
    }
    const fadeOutAt = playWhen + (fadeOutStartRel - alreadyElapsed);
    const clipEndAt = playWhen + playDur;
    if (fadeOutSec > 0 && fadeOutAt < clipEndAt) {
      if (fadeOutAt > playWhen) {
        clipGain.gain.setValueAtTime(1.0, fadeOutAt);
      }
      clipGain.gain.linearRampToValueAtTime(0.0001, clipEndAt);
    }

    const { gain } = this.getOrCreateChannelNodes(trackId);
    src.connect(clipGain);
    clipGain.connect(gain);
    src.start(playWhen, bufOffset, playDur);
    this.activeSources.push(src);
  }

  private getVocalSlot(): string | null {
    const autotuneEnabled = this.currentProject?.autotune_settings?.enabled !== false;
    if (this.abMode === 'raw' && this.buffers.has('raw')) return 'raw';
    if (this.abMode === 'dry' && this.buffers.has('dry')) return 'dry';
    if (
      autotuneEnabled &&
      (this.abMode === 'autotune' || this.abMode === 'ai_mix') &&
      this.buffers.has('autotune')
    ) {
      return 'autotune';
    }
    if (autotuneEnabled && this.buffers.has('autotune')) return 'autotune';
    if (this.buffers.has('dry')) return 'dry';
    if (this.buffers.has('raw')) return 'raw';
    return null;
  }

  private pickActiveVocalBufferKey(): string | null {
    return this.getVocalSlot();
  }

  private pickActiveBufferKey(): string | null {
    const autotuneEnabled = this.currentProject?.autotune_settings?.enabled !== false;
    if (this.abMode === 'preserve') {
      if (this.buffers.has('preserve')) return 'preserve';
      if (autotuneEnabled && this.buffers.has('autotune')) return 'autotune';
    }
    if (this.abMode === 'enhance') {
      if (this.buffers.has('enhance')) return 'enhance';
      if (autotuneEnabled && this.buffers.has('autotune')) return 'autotune';
    }
    if (this.abMode === 'ai_mix') {
      if (this.buffers.has('ai_mix')) return 'ai_mix';
      if (autotuneEnabled && this.buffers.has('autotune')) return 'autotune';
    }
    return this.getVocalSlot();
  }

  private getOrCreateNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const len = Math.floor(ctx.sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
    return buf;
  }

  private static readonly MELODIC_PROFILES: Record<
    string,
    { wave: OscillatorType; attack: number; releaseRatio: number; cutoffHz: number; q: number }
  > = {
      finger_bass: { wave: 'triangle', attack: 0.008, releaseRatio: 0.85, cutoffHz: 850, q: 1.4 },
      warm_sub_bass: { wave: 'sine', attack: 0.012, releaseRatio: 0.92, cutoffHz: 520, q: 1.2 },
      synth_bass: { wave: 'sawtooth', attack: 0.006, releaseRatio: 0.9, cutoffHz: 620, q: 3.0 },
      '808_bass': { wave: 'sine', attack: 0.008, releaseRatio: 0.95, cutoffHz: 480, q: 1.5 },
      saw_bass: { wave: 'sawtooth', attack: 0.006, releaseRatio: 0.88, cutoffHz: 920, q: 2.6 },
      upright_bass: { wave: 'triangle', attack: 0.015, releaseRatio: 0.72, cutoffHz: 460, q: 1.0 },
      fretless_bass: { wave: 'triangle', attack: 0.018, releaseRatio: 0.86, cutoffHz: 640, q: 1.1 },
      pick_bass: { wave: 'sawtooth', attack: 0.004, releaseRatio: 0.75, cutoffHz: 1100, q: 1.8 },
      grand_piano: { wave: 'triangle', attack: 0.008, releaseRatio: 0.9, cutoffHz: 2800, q: 0.8 },
      rhodes_ep: { wave: 'sine', attack: 0.012, releaseRatio: 0.94, cutoffHz: 1950, q: 0.9 },
      electric_piano: { wave: 'sine', attack: 0.01, releaseRatio: 0.92, cutoffHz: 2200, q: 1.0 },
      acoustic_guitar: { wave: 'triangle', attack: 0.005, releaseRatio: 0.78, cutoffHz: 2400, q: 0.9 },
      muted_guitar: { wave: 'triangle', attack: 0.006, releaseRatio: 0.65, cutoffHz: 1650, q: 1.1 },
      overdrive_guitar: { wave: 'sawtooth', attack: 0.008, releaseRatio: 0.82, cutoffHz: 2600, q: 2.2 },
      lead_guitar: { wave: 'sawtooth', attack: 0.01, releaseRatio: 0.88, cutoffHz: 3100, q: 2.0 },
      warm_pad: { wave: 'sawtooth', attack: 0.08, releaseRatio: 1.0, cutoffHz: 950, q: 0.7 },
      dark_pad: { wave: 'triangle', attack: 0.09, releaseRatio: 1.0, cutoffHz: 780, q: 0.8 },
      supersaw_pad: { wave: 'sawtooth', attack: 0.06, releaseRatio: 1.0, cutoffHz: 2100, q: 1.2 },
      string_ensemble: { wave: 'sawtooth', attack: 0.07, releaseRatio: 0.98, cutoffHz: 1850, q: 0.8 },
      synth_lead: { wave: 'sawtooth', attack: 0.012, releaseRatio: 0.95, cutoffHz: 3200, q: 1.8 },
      pluck_synth: { wave: 'triangle', attack: 0.004, releaseRatio: 0.58, cutoffHz: 2700, q: 1.6 },
      bright_lead: { wave: 'sawtooth', attack: 0.008, releaseRatio: 0.9, cutoffHz: 3800, q: 1.9 },
      flute: { wave: 'sine', attack: 0.045, releaseRatio: 0.92, cutoffHz: 1800, q: 0.6 },
    };

  private triggerMelodicNote(
    ctx: AudioContext,
    trackId: string,
    instrument: string | undefined,
    pitch: number,
    playAt: number,
    durSec: number,
    velGain: number,
    dest: GainNode,
    trackOsc: boolean
  ): void {
    const defaultKey =
      trackId === 'bass' ? 'finger_bass' : trackId === 'lead' ? 'synth_lead' : 'grand_piano';
    const profile =
      (instrument && MultiTrackAudioEngine.MELODIC_PROFILES[instrument]) ||
      MultiTrackAudioEngine.MELODIC_PROFILES[defaultKey];

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = profile.wave;
    osc.frequency.value = midiToFreq(pitch);
    filter.type = 'lowpass';
    filter.frequency.value = profile.cutoffHz;
    filter.Q.value = profile.q;

    const safeDur = Math.max(0.05, durSec);
    const attack = Math.min(profile.attack, safeDur * 0.45);
    const releaseEnd = Math.max(playAt + attack + 0.03, playAt + safeDur * profile.releaseRatio);

    env.gain.setValueAtTime(0.0001, playAt);
    env.gain.linearRampToValueAtTime(Math.max(0.001, velGain), playAt + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, releaseEnd);

    osc.connect(filter);
    filter.connect(env);
    env.connect(dest);
    osc.start(playAt);
    osc.stop(releaseEnd + 0.02);
    if (trackOsc) {
      this.activeOscillators.push(osc);
    }

    // Layered timbres: warmer piano, breathy/vibrato flute, wide detuned pads/strings.
    const instKey = instrument || defaultKey;
    const addLayer = (type: OscillatorType, freqMul: number, gainAmt: number, detuneCents: number) => {
      const layer = ctx.createOscillator();
      const layerGain = ctx.createGain();
      layer.type = type;
      layer.frequency.value = midiToFreq(pitch) * freqMul;
      layer.detune.value = detuneCents;
      layerGain.gain.value = gainAmt;
      layer.connect(layerGain);
      layerGain.connect(filter);
      layer.start(playAt);
      layer.stop(releaseEnd + 0.02);
      if (trackOsc) {
        this.activeOscillators.push(layer);
      }
      return layer;
    };

    if (instKey === 'grand_piano' || instKey === 'rhodes_ep' || instKey === 'electric_piano') {
      addLayer('sine', 2, 0.32, 3);
      addLayer('sine', 3, 0.1, -2);
      // Bright strike that mellows as the note rings, like a real piano string.
      filter.frequency.cancelScheduledValues(playAt);
      filter.frequency.setValueAtTime(Math.min(7000, profile.cutoffHz * 1.7), playAt);
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(400, profile.cutoffHz * 0.55),
        playAt + Math.max(0.2, safeDur * 0.7)
      );
    } else if (instKey === 'flute') {
      addLayer('sine', 2, 0.14, 0);
      const lfo = ctx.createOscillator();
      const lfoDepth = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = 5.2;
      lfoDepth.gain.setValueAtTime(0, playAt);
      lfoDepth.gain.linearRampToValueAtTime(7, playAt + Math.min(0.4, safeDur * 0.6));
      lfo.connect(lfoDepth);
      lfoDepth.connect(osc.detune);
      lfo.start(playAt);
      lfo.stop(releaseEnd + 0.02);
      if (trackOsc) {
        this.activeOscillators.push(lfo);
      }
    } else if (
      instKey === 'warm_pad' ||
      instKey === 'string_ensemble' ||
      instKey === 'dark_pad' ||
      instKey === 'supersaw_pad'
    ) {
      addLayer(profile.wave, 1, 0.55, 9);
      addLayer(profile.wave, 1, 0.55, -9);
    }
  }

  private triggerDrumVoice(
    ctx: AudioContext,
    pitch: number,
    when: number,
    velGain: number,
    dest: GainNode,
    instrument = 'acoustic_kit'
  ): void {
    const kit = (instrument || 'acoustic_kit').toLowerCase();
    const is808 = kit === 'electronic_808' || kit === '808_kit' || kit === 'electronic_kit' || kit === 'rnb_kit';
    const isLofi = kit === 'lofi_kit' || kit === 'brush_kit' || kit === 'cajon_kit';

    if (pitch <= 37) {
      // Kick: deep sub-tail for 808, warm thud for lo-fi, balanced punch for acoustic
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      const startHz = is808 ? 135 : isLofi ? 122 : 155;
      const endHz = is808 ? 36 : isLofi ? 48 : 42;
      const pitchDur = is808 ? 0.17 : isLofi ? 0.09 : 0.11;
      const decayDur = is808 ? 0.4 : isLofi ? 0.19 : 0.24;
      const peakGain = velGain * (is808 ? 1.55 : isLofi ? 1.25 : 1.45);

      osc.frequency.setValueAtTime(startHz, when);
      osc.frequency.exponentialRampToValueAtTime(endHz, when + pitchDur);
      env.gain.setValueAtTime(peakGain, when);
      env.gain.exponentialRampToValueAtTime(0.0001, when + decayDur);
      osc.connect(env);
      env.connect(dest);
      osc.start(when);
      osc.stop(when + decayDur + 0.02);
      this.activeOscillators.push(osc);
      return;
    }

    if (pitch >= 42) {
      // Closed / Open Hi-Hat & Ride shaped by drum kit timbre
      const noise = ctx.createBufferSource();
      noise.buffer = this.getOrCreateNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = is808 ? 7800 : isLofi ? 4800 : 6500;
      const env = ctx.createGain();
      const dur = isLofi ? (pitch >= 45 ? 0.16 : 0.05) : pitch >= 45 ? 0.22 : 0.065;
      const hatGain = velGain * (isLofi ? 0.48 : is808 ? 0.78 : 0.72);
      env.gain.setValueAtTime(hatGain, when);
      env.gain.exponentialRampToValueAtTime(0.0001, when + dur);
      noise.connect(hp);
      hp.connect(env);
      env.connect(dest);
      noise.start(when);
      noise.stop(when + dur + 0.02);
      this.activeSources.push(noise);
      return;
    }

    // Snare / Clap: tonal body + bandpassed noise snap
    const bodyOsc = ctx.createOscillator();
    const bodyEnv = ctx.createGain();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(is808 ? 220 : isLofi ? 170 : 195, when);
    bodyOsc.frequency.exponentialRampToValueAtTime(is808 ? 125 : isLofi ? 105 : 115, when + 0.08);
    bodyEnv.gain.setValueAtTime(velGain * (isLofi ? 0.65 : 0.8), when);
    bodyEnv.gain.exponentialRampToValueAtTime(0.0001, when + 0.1);
    bodyOsc.connect(bodyEnv);
    bodyEnv.connect(dest);
    bodyOsc.start(when);
    bodyOsc.stop(when + 0.12);
    this.activeOscillators.push(bodyOsc);

    const snareNoise = ctx.createBufferSource();
    snareNoise.buffer = this.getOrCreateNoiseBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value =
      pitch === 39 ? (isLofi ? 1350 : 1800) : is808 ? 3100 : isLofi ? 1600 : 2600;
    const noiseEnv = ctx.createGain();
    const noiseDur = isLofi ? 0.11 : 0.15;
    noiseEnv.gain.setValueAtTime(velGain * (isLofi ? 0.75 : 0.95), when);
    noiseEnv.gain.exponentialRampToValueAtTime(0.0001, when + noiseDur);
    snareNoise.connect(bp);
    bp.connect(noiseEnv);
    noiseEnv.connect(dest);
    snareNoise.start(when);
    snareNoise.stop(when + noiseDur + 0.02);
    this.activeSources.push(snareNoise);
  }

  private scheduleTransportMetronome(
    ctx: AudioContext,
    anchorTime: number,
    offsetSec: number,
    maxEndSec: number
  ): void {
    const secPerBeat = this.getSecPerBeat();
    const beatsPerBar = this.getBeatsPerBar();
    const firstBeat = Math.ceil((offsetSec - 0.001) / secPerBeat);
    const lastBeat = Math.floor((maxEndSec - 0.01) / secPerBeat);

    for (let b = Math.max(0, firstBeat); b <= lastBeat; b++) {
      const beatTimeSec = b * secPerBeat;
      const playAt = anchorTime + Math.max(0, beatTimeSec - offsetSec);
      const isDownbeat = b % beatsPerBar === 0;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = isDownbeat ? 1200 : 820;
      env.gain.setValueAtTime(isDownbeat ? 0.18 : 0.1, playAt);
      env.gain.exponentialRampToValueAtTime(0.0001, playAt + 0.045);
      osc.connect(env);
      env.connect(this.masterGain!);
      osc.start(playAt);
      osc.stop(playAt + 0.055);
      this.activeOscillators.push(osc);
    }
  }

  private scheduleMidiTracks(anchorTime: number, offsetSec: number, maxEndSec = this.durationSec): void {
    if (!this.ctx || !this.currentProject) return;
    const secPerBeat = this.getSecPerBeat();
    const tracks = this.currentProject.tracks;

    const midiTrackIds = ['bass', 'harmony', 'lead', 'drums'] as const;

    for (const trackId of midiTrackIds) {
      const track = tracks[trackId];
      const notes: MidiNote[] = track?.notes || [];
      if (!notes.length) continue;
      const instrument = track?.instrument ?? undefined;
      const { gain } = this.getOrCreateChannelNodes(trackId);

      for (const note of notes) {
        const noteStartSec = note.start_beat * secPerBeat;
        if (noteStartSec >= maxEndSec) continue;
        const rawDurSec = Math.max(0.06, note.duration * secPerBeat);
        const noteDurSec = Math.min(rawDurSec, Math.max(0.06, maxEndSec - noteStartSec));
        if (noteStartSec + noteDurSec <= offsetSec) continue;

        const alreadyIntoNote = Math.max(0, offsetSec - noteStartSec);
        const remainingDur = Math.max(0.04, noteDurSec - alreadyIntoNote);
        const playAt = anchorTime + Math.max(0, noteStartSec - offsetSec);
        const velGain = Math.min(0.28, ((note.velocity || 85) / 127) * 0.24);

        if (trackId === 'drums') {
          this.triggerDrumVoice(this.ctx, note.pitch, playAt, velGain, gain, instrument);
          continue;
        }

        this.triggerMelodicNote(
          this.ctx,
          trackId,
          instrument,
          note.pitch,
          playAt,
          remainingDur,
          velGain,
          gain,
          true
        );
      }
    }
  }

  /**
   * Immediately audition a single MIDI note (used by Piano Roll keyboard, Step Sequencer & note editing).
   */
  public auditionMidiNote(pitch: number, trackId = 'harmony'): void {
    const ctx = this.ensureContext();
    const now = ctx.currentTime;
    const { gain } = this.getOrCreateChannelNodes(trackId);
    const track = this.currentProject?.tracks[trackId];
    const instrument = track && track.type === 'midi' ? track.instrument ?? undefined : undefined;

    if (trackId === 'drums') {
      this.triggerDrumVoice(ctx, pitch, now, 0.25, gain, instrument);
      return;
    }

    this.triggerMelodicNote(ctx, trackId, instrument, pitch, now, 0.35, 0.22, gain, false);
  }

  /**
   * Audition a chord progression (up to 4 chords, 0.65s each) for A/B preview before applying.
   */
  public auditionChordProgression(symbols: string[]): void {
    const ctx = this.ensureContext();
    const now = ctx.currentTime + 0.02;
    const { gain } = this.getOrCreateChannelNodes('harmony');
    const noteRoots: Record<string, number> = {
      C: 60, 'C#': 61, Db: 61, D: 62, 'D#': 63, Eb: 63,
      E: 64, F: 65, 'F#': 66, Gb: 66, G: 67, 'G#': 68, Ab: 68, A: 69, 'A#': 70, Bb: 70, B: 71,
    };
    const previewChords = symbols.slice(0, 4);
    previewChords.forEach((rawSym, idx) => {
      const m = rawSym.trim().match(/^([A-G][#b]?)(maj7|m7|min|m|7)?/i);
      const rootName = m ? m[1][0].toUpperCase() + (m[1].slice(1) || '') : 'C';
      const qual = (m?.[2] || '').toLowerCase();
      const rootMidi = noteRoots[rootName] ?? 60;
      const intervals = qual === 'm' || qual === 'min' || qual === 'm7' ? [0, 3, 7] : [0, 4, 7];
      const t = now + idx * 0.62;
      for (const offset of intervals) {
        this.triggerMelodicNote(ctx, 'harmony', 'electric_piano', rootMidi + offset, t, 0.55, 0.14, gain, false);
      }
    });
  }

  private stopSourcesOnly(): void {
    if (this.loopTimer !== null) {
      clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeSources = [];

    for (const osc of this.activeOscillators) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeOscillators = [];

    if (this.ctx) {
      const now = this.ctx.currentTime;
      for (const duckGain of this.channelDuckGains.values()) {
        duckGain.gain.cancelScheduledValues(now);
        duckGain.gain.setTargetAtTime(1.0, now, 0.015);
      }
      if (this.automatedParamsActive.size > 0) {
        const anySolo = Array.from(this.channelConfigs.values()).some((c) => c.solo);
        for (const key of this.automatedParamsActive) {
          const [trackId, paramName] = key.split(':');
          if (!trackId) continue;
          this.channelLastApplied.delete(trackId);
          const cfg = this.channelConfigs.get(trackId);
          const audible = cfg ? !cfg.mute && (!anySolo || cfg.solo) : true;
          if (paramName === 'volume') {
            const gainNode = this.channelGains.get(trackId);
            if (gainNode) {
              const targetGain = audible ? Math.max(0, Math.min(1.2, cfg?.volume ?? 0.85)) : 0;
              gainNode.gain.cancelScheduledValues(now);
              gainNode.gain.setTargetAtTime(targetGain, now, 0.015);
            }
          }
          if (paramName === 'pan') {
            const panNode = this.channelPanners.get(trackId);
            if (panNode) {
              const targetPan = Math.max(-1, Math.min(1, cfg?.pan ?? 0));
              panNode.pan.cancelScheduledValues(now);
              panNode.pan.setTargetAtTime(targetPan, now, 0.015);
            }
          }
          if (paramName === 'filter') {
            const filterNode = this.channelFilter.get(trackId);
            if (filterNode) {
              filterNode.frequency.cancelScheduledValues(now);
              filterNode.frequency.setTargetAtTime(20000, now, 0.02);
            }
          }
          if (paramName === 'reverb') {
            const reverbNode = this.channelReverbSends.get(trackId);
            if (reverbNode) {
              const targetReverb = audible ? this.clampSend(cfg?.reverbSend) * 0.55 : 0;
              reverbNode.gain.cancelScheduledValues(now);
              reverbNode.gain.setTargetAtTime(targetReverb, now, 0.02);
            }
          }
        }
        this.automatedParamsActive.clear();
      }
    }
  }

  private startAnimationLoop(): void {
    this.stopAnimationLoop();
    const tick = () => {
      if (!this.isPlayingState) return;
      const cur = this.getCurrentTimeSec();
      if (!this.loopEnabled && cur >= this.durationSec) {
        this.stop();
        return;
      }
      this.emit();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopAnimationLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /**
   * Play a short metronome click (accent on downbeat).
   */
  public playClick(accent = false): void {
    const ctx = this.ensureContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = accent ? 1100 : 800;
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain);
    gain.connect(this.masterGain!);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public startMetronome(bpm: number, beatsPerBar = 4): void {
    this.stopMetronome();
    let beatIdx = 0;
    const intervalMs = (60 / Math.max(40, Math.min(220, bpm))) * 1000;
    this.playClick(true);
    beatIdx = 1;
    this.metronomeTimer = window.setInterval(() => {
      this.playClick(beatIdx % beatsPerBar === 0);
      beatIdx++;
    }, intervalMs);
  }

  public stopMetronome(): void {
    if (this.metronomeTimer !== null) {
      clearInterval(this.metronomeTimer);
      this.metronomeTimer = null;
    }
  }

  public getEstimatedOutputLatencyMs(): number {
    if (!this.ctx) return 0;
    const anyCtx = this.ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
    const totalSec = (Number(anyCtx.outputLatency) || 0) + (Number(anyCtx.baseLatency) || 0);
    const ms = Math.max(0, Math.min(500, totalSec * 1000));
    return Math.round(ms * 10) / 10;
  }

  public async playCountIn(
    bpm: number,
    beatsPerBar = 4,
    bars = 1,
    onTick?: (remainingBeats: number) => void,
    shouldCancel?: () => boolean
  ): Promise<boolean> {
    const safeBars = Math.max(0, Math.min(4, Math.floor(bars)));
    const safeBpb = Math.max(1, Math.min(12, Math.floor(beatsPerBar)));
    const totalBeats = safeBars * safeBpb;
    if (totalBeats <= 0) return true;
    const intervalMs = (60 / Math.max(40, Math.min(220, bpm || 100))) * 1000;
    for (let i = 0; i < totalBeats; i++) {
      if (shouldCancel?.()) return false;
      this.playClick(i % safeBpb === 0);
      onTick?.(totalBeats - i);
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, intervalMs);
      });
    }
    return !(shouldCancel?.());
  }

  public dispose(): void {
    this.stop();
    this.stopMetronome();
    this.channelAnalysers.clear();
    this.channelGains.clear();
    this.channelDuckGains.clear();
    this.channelLowEq.clear();
    this.channelMidEq.clear();
    this.channelHighEq.clear();
    this.channelFilter.clear();
    this.channelComps.clear();
    this.channelSaturators.clear();
    this.channelPanners.clear();
    this.channelWidthGains.clear();
    this.channelReverbSends.clear();
    this.channelDelaySends.clear();
    this.channelLastSat.clear();
    this.channelLastApplied.clear();
    this.automatedParamsActive.clear();
    this.channelConfigs.clear();
    this.buffers.clear();
    this.bufferSources.clear();
    this.slotEpochs.clear();
    this.currentProject = null;
    this.lastProjectId = null;
    this.lastArrangementSig = '';
    this.playStartOffsetSec = 0;
    this.masterGain = null;
    this.masterGlueComp = null;
    this.masterWarmthShaper = null;
    this.masterWidthGain = null;
    this.masterLastWarmth = -1;
    this.limiter = null;
    this.analyser = null;
    this.noiseBuffer = null;
    this.reverbSendBus = null;
    this.reverbReturnGain = null;
    this.delaySendBus = null;
    this.delayReturnGain = null;
    this.delayLeftNode = null;
    this.delayRightNode = null;
    this.hallImpulseBuffer = null;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

// Singleton instance so navigating /create -> /studio/[id] keeps audio state seamless
let sharedEngine: MultiTrackAudioEngine | null = null;

export function getAudioEngine(): MultiTrackAudioEngine {
  if (!sharedEngine) {
    sharedEngine = new MultiTrackAudioEngine();
  }
  return sharedEngine;
}

function writeAsciiString(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Decode a browser MediaRecorder blob (e.g. audio/webm or audio/ogg) and encode it
 * as a standard Mono 16-bit PCM WAV Blob accepted by the backend audio validator.
 */
export async function encodeBlobToWav(blob: Blob): Promise<Blob> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const sampleRate = audioBuffer.sampleRate;
    const numSamples = audioBuffer.length;
    const numChannels = audioBuffer.numberOfChannels;

    // Mix down to mono float32
    const mono = new Float32Array(numSamples);
    for (let ch = 0; ch < numChannels; ch++) {
      const channelData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < numSamples; i++) {
        mono[i] += channelData[i] / numChannels;
      }
    }

    const dataSize = numSamples * 2; // 16-bit PCM
    const wavBuffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(wavBuffer);

    writeAsciiString(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeAsciiString(view, 8, 'WAVE');
    writeAsciiString(view, 12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
    view.setUint16(22, 1, true); // NumChannels = 1 (Mono)
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // ByteRate
    view.setUint16(32, 2, true); // BlockAlign
    view.setUint16(34, 16, true); // BitsPerSample
    writeAsciiString(view, 36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const sample = Math.max(-1, Math.min(1, mono[i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }

    return new Blob([wavBuffer], { type: 'audio/wav' });
  } finally {
    await ctx.close();
  }
}
