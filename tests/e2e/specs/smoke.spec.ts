import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  FAKE_MIC_FIXTURE_PATH,
  computeWavSignalStats,
  corruptWav,
  parseWavHeader,
  shortInvalidWav,
  validBeatWav,
  validTtsWav,
  validVocalWav,
} from '../fixtures/index.ts';
import { ApiHttpError, createApiClient } from '../helpers/apiClient.ts';
import { getBackendUrl, hasLiveGeminiKey } from '../helpers/env.ts';
import { attachTelemetry } from '../helpers/studioBrowser.ts';

test.describe('E2E Infrastructure Smoke Suite', () => {
  test('GET /api/health returns 200 with status ok', async () => {
    const api = createApiClient({ baseUrl: getBackendUrl() });
    const health = await api.getHealth();

    expect(health.status).toBe('ok');
    expect(health.engines?.java_fallback_available).toBe(true);
    expect(health.cloud).toBeDefined();
  });

  test('Frontend core routes load in headless Chromium with zero console/page/403/500 errors @mobile', async ({
    page,
  }) => {
    const telemetry = attachTelemetry(page);
    const routes = ['/', '/create', '/studio', '/library', '/share'];

    for (const route of routes) {
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('body')).toBeVisible();
      await page.waitForFunction(
        () => (document.body.innerText || '').trim().length > 20,
        null,
        { timeout: 15_000 }
      );
      const bodyText = await page.locator('body').innerText();
      expect(bodyText.trim().length, `Route ${route} rendered empty body`).toBeGreaterThan(20);
    }

    telemetry.assertZeroConsoleAndPageErrors();
    telemetry.assertZero403Or500();
  });

  test('audioFixtures generates valid 44.1kHz & 24kHz WAVs and backend validates upload constraints', async () => {
    expect(fs.existsSync(FAKE_MIC_FIXTURE_PATH)).toBe(true);
    const fakeMicInfo = parseWavHeader(fs.readFileSync(FAKE_MIC_FIXTURE_PATH));
    expect(fakeMicInfo.riff).toBe('RIFF');
    expect(fakeMicInfo.wave).toBe('WAVE');
    expect(fakeMicInfo.sampleRate).toBe(44100);
    expect(fakeMicInfo.durationSec).toBeGreaterThanOrEqual(3.5);

    const vocalBuf = validVocalWav();
    const beatBuf = validBeatWav();
    const ttsBuf = validTtsWav();

    expect(parseWavHeader(vocalBuf).sampleRate).toBe(44100);
    expect(parseWavHeader(vocalBuf).durationSec).toBeGreaterThanOrEqual(3.5);
    expect(parseWavHeader(beatBuf).channels).toBe(2);
    expect(parseWavHeader(beatBuf).durationSec).toBeGreaterThanOrEqual(4.0);
    expect(parseWavHeader(ttsBuf).sampleRate).toBe(24000);
    expect(parseWavHeader(ttsBuf).channels).toBe(1);
    expect(computeWavSignalStats(vocalBuf).peak).toBeGreaterThan(0.1);

    const api = createApiClient({ baseUrl: getBackendUrl() });
    const uploaded = await api.uploadAudio({
      file: vocalBuf,
      filename: 'smoke_vocal.wav',
      mode: 'vocal',
    });
    expect(uploaded.raw_input_ref).toMatch(/^mem:\/\//);
    expect(uploaded.duration_sec).toBeGreaterThanOrEqual(3.5);
    expect(uploaded.sample_rate).toBe(44100);

    await expect(
      api.uploadAudio({
        file: shortInvalidWav(0.5),
        filename: 'too_short.wav',
        mode: 'hum',
      })
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      api.uploadAudio({
        file: corruptWav(),
        filename: 'corrupt.wav',
        mode: 'hum',
      })
    ).rejects.toBeInstanceOf(ApiHttpError);
  });

  test('Live Gemini connectivity smoke check @live-gemini', async () => {
    test.skip(!hasLiveGeminiKey(), 'GEMINI_API_KEY is not configured in .env or environment');

    const api = createApiClient({ baseUrl: getBackendUrl() });
    const result = await api.testLlm();
    expect(result.ok).toBe(true);
    expect(result.is_mock).not.toBe(true);
    expect(result.provider).toBe('gemini');
  });
});
