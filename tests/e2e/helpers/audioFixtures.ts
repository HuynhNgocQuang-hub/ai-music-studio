import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const E2E_DIR = path.resolve(__dirname, '..');
export const FIXTURES_DIR = path.join(E2E_DIR, 'fixtures');
export const FAKE_MIC_FIXTURE_PATH = path.join(FIXTURES_DIR, 'fake-mic-vocal.wav');

export interface SineWavOptions {
  durationSec: number;
  sampleRate?: 44100 | 24000 | number;
  freqHz?: number;
  amplitude?: number;
  channels?: 1 | 2;
  phaseOffsetRad?: number;
}

export interface MultiToneWavOptions {
  durationSec: number;
  sampleRate?: 44100 | 24000 | number;
  freqsHz?: number[];
  amplitude?: number;
  channels?: 1 | 2;
  pulseHz?: number;
}

export interface SilenceWavOptions {
  durationSec: number;
  sampleRate?: 44100 | 24000 | number;
  channels?: 1 | 2;
}

export interface ParsedWavInfo {
  riff: string;
  wave: string;
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  dataBytes: number;
  numFrames: number;
  durationSec: number;
}

function writeWavHeader(
  buffer: Buffer,
  channels: number,
  sampleRate: number,
  bitsPerSample: number,
  dataBytes: number
): void {
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;

  buffer.write('RIFF', 0, 4, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 4, 'ascii');

  buffer.write('fmt ', 12, 4, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // PCM format = 1
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);

  buffer.write('data', 36, 4, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
}

/**
 * Deterministic RIFF/WAVE 16-bit PCM sine wave generator.
 */
export function generateSineWav(options: SineWavOptions): Buffer {
  const {
    durationSec,
    sampleRate = 44100,
    freqHz = 440,
    amplitude = 0.5,
    channels = 1,
    phaseOffsetRad = 0,
  } = options;

  const numFrames = Math.max(1, Math.round(durationSec * sampleRate));
  const dataBytes = numFrames * channels * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  writeWavHeader(buf, channels, sampleRate, 16, dataBytes);

  const clampedAmp = Math.max(0, Math.min(1, amplitude));
  let offset = 44;

  for (let i = 0; i < numFrames; i++) {
    const t = i / sampleRate;
    const sample = Math.sin(2 * Math.PI * freqHz * t + phaseOffsetRad) * clampedAmp;
    const int16 = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    for (let c = 0; c < channels; c++) {
      buf.writeInt16LE(int16, offset);
      offset += 2;
    }
  }

  return buf;
}

/**
 * Deterministic RIFF/WAVE 16-bit PCM multi-tone harmonic wave generator.
 */
export function generateMultiToneWav(options: MultiToneWavOptions): Buffer {
  const {
    durationSec,
    sampleRate = 44100,
    freqsHz = [220, 440, 660],
    amplitude = 0.45,
    channels = 1,
    pulseHz = 0,
  } = options;

  const numFrames = Math.max(1, Math.round(durationSec * sampleRate));
  const dataBytes = numFrames * channels * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  writeWavHeader(buf, channels, sampleRate, 16, dataBytes);

  const clampedAmp = Math.max(0, Math.min(1, amplitude));
  const toneCount = Math.max(1, freqsHz.length);
  let offset = 44;

  for (let i = 0; i < numFrames; i++) {
    const t = i / sampleRate;
    let sum = 0;
    for (let k = 0; k < toneCount; k++) {
      sum += Math.sin(2 * Math.PI * freqsHz[k] * t) / (k + 1);
    }
    const normFactor = 1 / Math.max(1, toneCount * 0.65);
    const envelope = pulseHz > 0 ? 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * pulseHz * t)) : 1;
    const sample = Math.max(-1, Math.min(1, sum * normFactor * clampedAmp * envelope));
    const int16 = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    for (let c = 0; c < channels; c++) {
      buf.writeInt16LE(int16, offset);
      offset += 2;
    }
  }

  return buf;
}

/**
 * Deterministic RIFF/WAVE 16-bit PCM silence generator.
 */
export function generateSilenceWav(options: SilenceWavOptions): Buffer {
  const { durationSec, sampleRate = 44100, channels = 1 } = options;
  const numFrames = Math.max(1, Math.round(durationSec * sampleRate));
  const dataBytes = numFrames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes, 0);
  writeWavHeader(buf, channels, sampleRate, 16, dataBytes);
  return buf;
}

/**
 * Valid vocal-like tonal WAV (>= 3.5s, 44.1 kHz mono).
 */
export function validVocalWav(durationSec = 3.6): Buffer {
  return generateMultiToneWav({
    durationSec: Math.max(3.5, durationSec),
    sampleRate: 44100,
    freqsHz: [220, 440, 660],
    amplitude: 0.45,
    channels: 1,
    pulseHz: 1.5,
  });
}

/**
 * Valid rhythmic backing beat WAV (>= 4.0s, 44.1 kHz stereo).
 */
export function validBeatWav(durationSec = 4.2): Buffer {
  return generateMultiToneWav({
    durationSec: Math.max(4.0, durationSec),
    sampleRate: 44100,
    freqsHz: [110, 220, 329.63],
    amplitude: 0.5,
    channels: 2,
    pulseHz: 2.0,
  });
}

/**
 * Valid TTS-style vocal WAV (>= 3.5s, 24 kHz mono matching gemini-3.8-flash-tts output).
 */
export function validTtsWav(durationSec = 3.6): Buffer {
  return generateMultiToneWav({
    durationSec: Math.max(3.5, durationSec),
    sampleRate: 24000,
    freqsHz: [261.63, 392.0, 523.25],
    amplitude: 0.45,
    channels: 1,
    pulseHz: 1.2,
  });
}

/**
 * Short WAV (< 1.0s) that violates `/api/audio/upload` 3.0s minimum duration requirement.
 */
export function shortInvalidWav(durationSec = 0.5): Buffer {
  return generateSineWav({
    durationSec,
    sampleRate: 44100,
    freqHz: 440,
    amplitude: 0.4,
    channels: 1,
  });
}

/**
 * Non-RIFF corrupt payload for negative audio upload/import tests.
 */
export function corruptWav(): Buffer {
  return Buffer.from('NOT_A_VALID_RIFF_WAVE_AUDIO_PAYLOAD_0000000000000000', 'utf8');
}

/**
 * Generates an oversized (>50 MB) buffer with a valid RIFF header for 413 payload limit tests.
 */
export function oversizedBuffer(sizeBytes = 51 * 1024 * 1024): Buffer {
  const safeSize = Math.max(50 * 1024 * 1024 + 1024, sizeBytes);
  const buf = Buffer.alloc(safeSize, 0);
  writeWavHeader(buf, 1, 44100, 16, safeSize - 44);
  return buf;
}

/**
 * Parse and validate RIFF/WAVE header fields from a WAV buffer.
 */
export function parseWavHeader(buffer: Buffer): ParsedWavInfo {
  if (buffer.length < 44) {
    throw new Error(`WAV buffer too short: ${buffer.length} bytes`);
  }
  const riff = buffer.toString('ascii', 0, 4);
  const wave = buffer.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new Error(`Invalid WAV signature: riff="${riff}", wave="${wave}"`);
  }

  let pos = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataBytes = 0;

  while (pos + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', pos, pos + 4);
    const chunkSize = buffer.readUInt32LE(pos + 4);
    const dataStart = pos + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && dataStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(dataStart);
      channels = buffer.readUInt16LE(dataStart + 2);
      sampleRate = buffer.readUInt32LE(dataStart + 4);
      byteRate = buffer.readUInt32LE(dataStart + 8);
      blockAlign = buffer.readUInt16LE(dataStart + 12);
      bitsPerSample = buffer.readUInt16LE(dataStart + 14);
    } else if (chunkId === 'data') {
      dataBytes = Math.min(chunkSize, Math.max(0, buffer.length - dataStart));
      break;
    }

    pos = dataStart + chunkSize + (chunkSize % 2);
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const frameBytes = Math.max(1, channels * bytesPerSample);
  const numFrames = Math.floor(dataBytes / frameBytes);
  const durationSec = sampleRate > 0 ? numFrames / sampleRate : 0;

  return {
    riff,
    wave,
    audioFormat,
    channels,
    sampleRate,
    byteRate,
    blockAlign,
    bitsPerSample,
    dataBytes,
    numFrames,
    durationSec,
  };
}

/**
 * Compute normalized peak and RMS amplitude from a 16-bit PCM WAV buffer.
 */
export function computeWavSignalStats(buffer: Buffer): { peak: number; rms: number; frames: number } {
  const info = parseWavHeader(buffer);
  if (info.bitsPerSample !== 16 || info.audioFormat !== 1) {
    throw new Error(`Expected 16-bit PCM WAV, got format=${info.audioFormat}, bits=${info.bitsPerSample}`);
  }
  let pos = 12;
  let dataStart = 44;
  while (pos + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', pos, pos + 4);
    const chunkSize = buffer.readUInt32LE(pos + 4);
    if (chunkId === 'data') {
      dataStart = pos + 8;
      break;
    }
    pos = pos + 8 + chunkSize + (chunkSize % 2);
  }

  const totalSamples = Math.floor(info.dataBytes / 2);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) {
    const s = buffer.readInt16LE(dataStart + i * 2) / 32768;
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSq += s * s;
  }

  return {
    peak,
    rms: totalSamples > 0 ? Math.sqrt(sumSq / totalSamples) : 0,
    frames: info.numFrames,
  };
}

/**
 * Deterministically generate `fixtures/fake-mic-vocal.wav` on disk before Chromium launches
 * with `--use-file-for-fake-audio-capture=...`.
 */
export function ensureFakeMicFixtureFile(durationSec = 4.5): string {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  const wav = validVocalWav(durationSec);

  if (fs.existsSync(FAKE_MIC_FIXTURE_PATH)) {
    const existing = fs.statSync(FAKE_MIC_FIXTURE_PATH);
    if (existing.size === wav.length) {
      return FAKE_MIC_FIXTURE_PATH;
    }
  }

  fs.writeFileSync(FAKE_MIC_FIXTURE_PATH, wav);
  return FAKE_MIC_FIXTURE_PATH;
}
