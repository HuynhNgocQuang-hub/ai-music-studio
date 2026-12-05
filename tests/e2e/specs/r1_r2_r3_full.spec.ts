import { expect, test } from '@playwright/test';
import {
  parseWavHeader,
  computeWavSignalStats,
  validVocalWav,
} from '../fixtures/index.ts';
import {
  createApiClient,
  createMinimalProjectState,
} from '../helpers/apiClient.ts';
import {
  getBackendUrl,
  getFrontendUrl,
  hasLiveGeminiKey,
} from '../helpers/env.ts';
import {
  assertNoHorizontalOverflow,
  attachTelemetry,
  getIndexedDbDrafts,
  installSyntheticMic,
  resetBrowserState,
  seedAuth,
  setMobileViewport,
} from '../helpers/studioBrowser.ts';

test.describe('R1, R2 (@live-gemini) & R3 Full Acceptance Suite', () => {
  test('R3.1 + R3.2: Draft banner stays clean across navigation and mobile Studio has zero horizontal overflow @mobile', async ({
    page,
    isMobile,
  }) => {
    const telemetry = attachTelemetry(page);
    await resetBrowserState(page);

    if (isMobile) {
      await setMobileViewport(page);
    }

    await page.goto(getFrontendUrl(), { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: /Modern Pop Kit|Lo-Fi Boom Bap|Piano Ballad/i }).first()).toBeVisible();
    await page.getByRole('button', { name: /Modern Pop Kit|Lo-Fi Boom Bap|Piano Ballad/i }).first().click();

    await page.waitForURL(/\/studio\//, { timeout: 15_000 });
    await expect(page.getByTestId('autosave-badge')).toBeVisible({ timeout: 15_000 });

    if (isMobile) {
      await assertNoHorizontalOverflow(page);
    }

    // Save project cleanly, then navigate across routes and confirm no stale unsaved banner appears
    await page.getByTestId('autosave-badge').click();
    await expect(page.getByTestId('autosave-badge')).toHaveText(/Saved/i, { timeout: 10_000 });

    await page.goto(`${getFrontendUrl()}/share`, { waitUntil: 'domcontentloaded' });
    await page.goto(`${getFrontendUrl()}/library`, { waitUntil: 'domcontentloaded' });
    await page.goto(getFrontendUrl(), { waitUntil: 'domcontentloaded' });

    await expect(page.getByText(/Bản nháp chưa đồng bộ/i)).toHaveCount(0);
    const drafts = await getIndexedDbDrafts(page);
    const dirtyDrafts = drafts.filter((d) => d.dirty === true);
    expect(dirtyDrafts).toHaveLength(0);

    if (isMobile) {
      await page.goto(`${getFrontendUrl()}/studio`, { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('autosave-badge')).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);
    }

    telemetry.assertClean();
  });

  test('R3.3: Showcase /share/:slug renders metadata duration MM:SS before clicking Play', async ({
    page,
  }) => {
    const backendUrl = getBackendUrl();
    const api = createApiClient({ baseUrl: backendUrl });
    const uniq = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const auth = await api.registerUser({
      email: `share_meta_${uniq}@aimusic.local`,
      password: 'Password123!',
      display_name: 'Metadata Tester',
    });

    const userApi = createApiClient({ baseUrl: backendUrl, token: auth.token });
    const state = createMinimalProjectState({
      title: `Meta Duration 16B ${uniq}`,
      owner_id: auth.user.user_id,
      analysis: {
        bpm: 120,
        time_signature: '4/4',
        detected_key: 'C',
        detected_scale: 'major',
        bars: 16,
        duration_sec: 32,
        raw_melody_midi: [],
      },
      song_structure: {
        total_bars: 16,
        sections: [
          { name: 'Intro', start_bar: 1, bars: 4, energy: 0.4, has_user_motif: false },
          { name: 'Chorus', start_bar: 5, bars: 12, energy: 0.9, has_user_motif: true },
        ],
        chords: [],
      },
    });
    await userApi.syncProject(state.project_id, state);
    const published = await userApi.publishProject(state.project_id, {
      title: `Meta Duration 16B ${uniq}`,
      artist: 'Metadata Tester',
      format: 'mp3',
    });

    const telemetry = attachTelemetry(page);
    await page.goto(`${getFrontendUrl()}/share/${published.share_slug}`, {
      waitUntil: 'domcontentloaded',
    });

    await expect(page.getByText(`Meta Duration 16B ${uniq}`).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('0:32').first()).toBeVisible();
    await expect(page.getByText('--:--')).toHaveCount(0);

    telemetry.assertZeroConsoleAndPageErrors();
    telemetry.assertZero403Or500();

    await userApi.unpublishProject(state.project_id).catch(() => {});
    await userApi.deleteProject(state.project_id).catch(() => {});
  });

  test('R3.4: Opening another creator project in Studio & saving auto-clones with ZERO HTTP 403', async ({
    page,
  }) => {
    const backendUrl = getBackendUrl();
    const anonApi = createApiClient({ baseUrl: backendUrl });
    const uniq = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const ownerAuth = await anonApi.registerUser({
      email: `owner_${uniq}@aimusic.local`,
      password: 'Password123!',
      display_name: 'Owner User',
    });
    const guestEditorAuth = await anonApi.registerUser({
      email: `editor_${uniq}@aimusic.local`,
      password: 'Password123!',
      display_name: 'Editor User',
    });

    const ownerApi = createApiClient({ baseUrl: backendUrl, token: ownerAuth.token });
    const sharedProj = createMinimalProjectState({
      title: `Owner Beat ${uniq}`,
      owner_id: ownerAuth.user.user_id,
      visibility: 'public',
      song_structure: {
        total_bars: 16,
        sections: [{ name: 'Verse 1', start_bar: 1, bars: 16, energy: 0.7, has_user_motif: false }],
        chords: [],
      },
    });
    await ownerApi.syncProject(sharedProj.project_id, sharedProj);
    const pub = await ownerApi.publishProject(sharedProj.project_id, {
      title: `Owner Beat ${uniq}`,
      artist: 'Owner User',
    });

    const telemetry = attachTelemetry(page);
    await resetBrowserState(page);
    await seedAuth(page, guestEditorAuth.token!);

    await page.goto(`${getFrontendUrl()}/studio/${sharedProj.project_id}`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.getByTestId('autosave-badge')).toBeVisible({ timeout: 15_000 });

    // Confirm foreign mount produced ZERO 403 errors on collab/comments/versions
    telemetry.assertZero403Or500();

    // Save triggers automatic clone/remix into Editor User ownership
    await page.getByTestId('autosave-badge').click();
    await page.waitForURL(/\/studio\/remix_/, { timeout: 15_000 });
    await expect(page.getByTestId('autosave-badge')).toHaveText(/Saved/i, { timeout: 10_000 });
    telemetry.assertZero403Or500();
    telemetry.assertZeroConsoleAndPageErrors();

    const clonedId = page.url().split('/studio/')[1]?.split('?')[0];
    expect(clonedId).toMatch(/^remix_/);

    await ownerApi.unpublishProject(sharedProj.project_id).catch(() => {});
    await ownerApi.deleteProject(sharedProj.project_id).catch(() => {});
    if (clonedId) {
      const editorApi = createApiClient({ baseUrl: backendUrl, token: guestEditorAuth.token });
      await editorApi.deleteProject(clonedId).catch(() => {});
    }
    void pub;
  });

  test('R1: Vocal-over-Beat Booth, Beat-Entry Map, synced clip upload, playback & mix export', async ({
    page,
  }) => {
    const telemetry = attachTelemetry(page);
    await installSyntheticMic(page, {
      outputLatency: 0.045,
      baseLatency: 0.012,
    });
    await resetBrowserState(page);

    await page.goto(`${getFrontendUrl()}/studio`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('autosave-badge')).toBeVisible({ timeout: 15_000 });

    const vocalTabBtn = page.getByRole('button', { name: /Lyrics & Vocal Booth/i });
    await vocalTabBtn.click();

    await expect(page.getByText(/Vocal Booth & Hát Đè Đồng Bộ Beat/i)).toBeVisible();
    await expect(page.getByText(/Bản Đồ Khoảng Vào Beat/i)).toBeVisible();

    // Verify synthetic mic devices enumerated & count-in/anchor selectors present
    const micOptions = await page.locator('#studio-mic-select option').allTextContents();
    expect(micOptions.some((t) => t.includes('Synthetic USB Condenser Mic'))).toBe(true);
    await page.locator('#studio-overdub-anchor').selectOption('loop');
    await page.locator('#studio-overdub-countin').selectOption('1');

    // Upload external vocal file onto vocal track synced at selected anchor bar
    const fileInput = page.locator('input[aria-label="Tải file vocal ngoài vào Timeline"]');
    const wavBytes = validVocalWav();
    const uploadPromise = page.waitForResponse(
      (res) => res.url().includes('/api/audio/clip-upload') && res.request().method() === 'POST'
    );
    await fileInput.setInputFiles({
      name: 'user_take.wav',
      mimeType: 'audio/wav',
      buffer: wavBytes,
    });
    const uploadRes = await uploadPromise;
    expect(uploadRes.status()).toBe(200);
    const uploadJson = (await uploadRes.json()) as {
      clip?: { source?: string };
      project_state?: { project_id?: string };
    };
    expect(uploadJson.clip?.source).toMatch(/^mem:\/\/clips\//);

    // Export synchronized WAV mix via backend API & verify valid 44.1kHz stereo audio
    const pid = uploadJson.project_state?.project_id;
    expect(pid).toBeTruthy();
    const api = createApiClient({ baseUrl: getBackendUrl() });
    const wavExport = await api.exportAudio(pid!, {
      format: 'wav',
      mode: 'mix',
      target_lufs: -14,
      apply_mastering: true,
    });
    const parsedWav = parseWavHeader(wavExport.buffer);
    expect(parsedWav.sampleRate).toBe(44100);
    expect(parsedWav.durationSec).toBeGreaterThan(2);
    expect(computeWavSignalStats(wavExport.buffer).peak).toBeGreaterThan(0.05);

    // Verify transport Play + Stop works cleanly in browser
    await page.getByRole('button', { name: 'Play' }).click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: 'Stop' }).click();

    telemetry.assertZeroConsoleAndPageErrors();
    telemetry.assertZero403Or500();

    if (pid) {
      await api.deleteProject(pid).catch(() => {});
    }
  });

  test('R2: Google Gemini live co-creation, TTS vocal synthesis, and full-song generation @live-gemini', async () => {
    test.setTimeout(180_000);
    test.skip(!hasLiveGeminiKey(), 'Requires real GEMINI_API_KEY in .env');

    const backendUrl = getBackendUrl();
    const api = createApiClient({ baseUrl: backendUrl });

    // 1. Live connectivity test
    const llmHealth = await api.testLlm();
    expect(llmHealth.ok).toBe(true);
    expect(llmHealth.is_mock).toBe(false);
    expect(llmHealth.provider).toBe('gemini');

    // 2. Real R2a co-creation: lyrics suggestion + coach reply + section vocal TTS
    const state = createMinimalProjectState({
      title: 'Gemini Live Chill Test',
      config: {
        title: 'Gemini Live Chill Test',
        melody_mode: 'enhance',
        output_mode: 'full_song',
        generation_mode: 'beat_prompt',
        structure_preset: 'short',
        genre: 'Lo-fi',
        mood: 'Chill',
        language: 'vi',
        enable_ai_vocals: true,
        vocal_voice: 'Aoede',
        gemini_mode: 'tts',
        user_prompt: 'Piano chill nhẹ nhàng đêm mưa viết lời tự sự',
      },
    });
    await api.syncProject(state.project_id, state);

    const lyricsRes = await api.suggestLyrics({
      project_id: state.project_id,
      language: 'vi',
      topic: 'Đêm mưa nhẹ bên khung cửa sổ',
      section: 'Chorus',
      project_state: state,
    });
    expect(lyricsRes.lines.length).toBeGreaterThan(0);

    const coachRes = await api.chatCoach({
      project_id: state.project_id,
      message: 'Gợi ý nhanh 2 mẹo hòa âm Piano chill trên nền 88 BPM và giữ nhịp vocal',
      mode: 'songwriter',
      project_state: state,
    });
    expect(coachRes.reply.trim().length).toBeGreaterThan(10);

    // 3. Real R2a/R2b single-section vocal synthesis (gemini-3.8-flash-tts -> 44.1kHz WAV)
    const synthRes = await fetch(`${backendUrl}/api/studio/synthesize-vocal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project_id: state.project_id,
        text: 'Mưa rơi nhẹ qua khung cửa đêm nay',
        start_bar: 5,
        voice: 'Aoede',
      }),
    });
    expect(synthRes.status).toBe(200);
    const synthJson = (await synthRes.json()) as {
      audio_ref: string;
      duration_sec: number;
    };
    expect(synthJson.audio_ref).toMatch(/^mem:\/\/clips\//);
    expect(synthJson.duration_sec).toBeGreaterThan(0.5);

    const vocalAsset = await api.getAudioAsset(synthJson.audio_ref);
    const vocalWavInfo = parseWavHeader(vocalAsset.buffer);
    expect(vocalWavInfo.sampleRate).toBe(44100);
    expect(computeWavSignalStats(vocalAsset.buffer).peak).toBeGreaterThan(0.01);

    // 4. Full-song AI generation (beat + Gemini lyrics + synthesized Gemini vocal clips on tracks.vocal)
    const fullState = createMinimalProjectState({
      title: 'Gemini Full Song E2E',
      config: {
        title: 'Gemini Full Song E2E',
        melody_mode: 'enhance',
        output_mode: 'full_song',
        generation_mode: 'beat_prompt',
        structure_preset: 'short',
        genre: 'Pop',
        mood: 'Warm',
        language: 'vi',
        enable_ai_vocals: true,
        vocal_voice: 'Kore',
        gemini_mode: 'tts',
        user_prompt: 'Piano ballad ấm áp về bình minh trên phố',
      },
    });
    await api.syncProject(fullState.project_id, fullState);
    const job = await api.startGenerateJob({
      project_id: fullState.project_id,
      config: fullState.config,
      project_state: fullState,
    });
    const sse = await api.subscribeJobEvents(job.job_id, { timeoutMs: 120_000 });
    expect(sse.finalEvent?.type).toBe('completed');
    expect(sse.completedState).toBeTruthy();

    const genLyrics = (sse.completedState?.lyrics?.lines as unknown[]) || [];
    expect(genLyrics.length).toBeGreaterThan(0);

    const vocalTrack = sse.completedState?.tracks?.vocal as
      | { clips?: Array<{ source?: string }> }
      | undefined;
    expect(Array.isArray(vocalTrack?.clips)).toBe(true);
    expect((vocalTrack?.clips || []).length).toBeGreaterThan(0);

    await api.deleteProject(state.project_id).catch(() => {});
    await api.deleteProject(fullState.project_id).catch(() => {});
  });
});
