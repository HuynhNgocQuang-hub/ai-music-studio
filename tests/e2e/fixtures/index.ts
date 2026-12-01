import {
  FAKE_MIC_FIXTURE_PATH,
  FIXTURES_DIR,
  computeWavSignalStats,
  corruptWav,
  ensureFakeMicFixtureFile,
  generateMultiToneWav,
  generateSilenceWav,
  generateSineWav,
  oversizedBuffer,
  parseWavHeader,
  shortInvalidWav,
  validBeatWav,
  validTtsWav,
  validVocalWav,
} from '../helpers/audioFixtures.ts';

export {
  FAKE_MIC_FIXTURE_PATH,
  FIXTURES_DIR,
  computeWavSignalStats,
  corruptWav,
  ensureFakeMicFixtureFile,
  generateMultiToneWav,
  generateSilenceWav,
  generateSineWav,
  oversizedBuffer,
  parseWavHeader,
  shortInvalidWav,
  validBeatWav,
  validTtsWav,
  validVocalWav,
};

export interface PlaywrightFilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export function createWavUploadPayload(
  buffer: Buffer,
  name = 'sample.wav'
): PlaywrightFilePayload {
  return {
    name,
    mimeType: 'audio/wav',
    buffer,
  };
}
