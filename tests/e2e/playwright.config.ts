import fs from 'node:fs';
import { chromium, defineConfig, devices } from '@playwright/test';
import { ensureFakeMicFixtureFile } from './helpers/audioFixtures.ts';
import {
  LIVE_GEMINI_TAG,
  MOBILE_TAG,
  getE2eEnv,
  getFrontendUrl,
  hasLiveGeminiKey,
  loadDotEnv,
} from './helpers/env.ts';

loadDotEnv();
const envConfig = getE2eEnv();
const fakeMicPath = ensureFakeMicFixtureFile();

export { LIVE_GEMINI_TAG, MOBILE_TAG, hasLiveGeminiKey };

function resolveBrowserChannel(): 'chrome' | 'msedge' | undefined {
  const configured = envConfig.browserChannel?.toLowerCase();
  if (configured === 'chrome' || configured === 'msedge') {
    return configured;
  }

  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) {
      return undefined;
    }
  } catch {
    // Fallback below if Playwright Chromium cache is absent
  }

  if (fs.existsSync('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')) {
    return 'msedge';
  }
  if (fs.existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')) {
    return 'chrome';
  }
  return undefined;
}

const browserChannel = resolveBrowserChannel();

const chromiumLaunchArgs = [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${fakeMicPath}`,
  '--autoplay-policy=no-user-gesture-required',
];

const sharedUse = {
  baseURL: getFrontendUrl(),
  permissions: ['microphone'] as string[],
  trace: 'retain-on-failure' as const,
  screenshot: 'only-on-failure' as const,
  video: 'off' as const,
  ...(browserChannel ? { channel: browserChannel } : {}),
  launchOptions: {
    args: chromiumLaunchArgs,
  },
};

export default defineConfig({
  testDir: './specs',
  outputDir: './test-results',
  timeout: envConfig.liveGeminiRequested ? 120_000 : 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: './playwright-report' }],
  ],
  use: sharedUse,
  projects: [
    {
      name: 'desktop',
      grepInvert: /@mobile-only/,
      use: {
        ...devices['Desktop Chrome'],
        ...sharedUse,
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'mobile',
      grep: /@mobile/,
      use: {
        ...devices['Desktop Chrome'],
        ...sharedUse,
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
});
