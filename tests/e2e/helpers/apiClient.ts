import { getBackendUrl, redactSecret } from './env.ts';

export type LLMProviderName = 'gemini' | 'openai' | 'mock';

export interface ApiUser {
  user_id: string;
  email: string;
  display_name: string;
  role: string;
  bio?: string;
}

export interface ApiAuthSession {
  authenticated: boolean;
  token?: string;
  oauth_provider?: string;
  user: ApiUser;
  quota?: Record<string, unknown>;
  cloud?: Record<string, unknown>;
}

export interface ApiHealthResponse {
  status: string;
  app?: string;
  version?: string;
  redis?: Record<string, unknown>;
  engines?: {
    audio_worker_available?: boolean;
    ffmpeg_available?: boolean;
    fluidsynth_available?: boolean;
    soundfont_available?: boolean;
    custom_soundfont_active?: boolean;
    java_fallback_available?: boolean;
    [key: string]: unknown;
  };
  llm_providers?: {
    gemini_configured?: boolean;
    openai_configured?: boolean;
    default?: string;
    [key: string]: unknown;
  };
  cloud?: Record<string, unknown>;
}

export interface ApiLlmTestResponse {
  ok: boolean;
  is_mock?: boolean;
  provider: string;
  model?: string;
  latency_ms?: number;
  message: string;
}

export interface ApiAudioClip {
  id: string;
  source: string;
  start_bar: number;
  trim_start_sec: number;
  trim_end_sec?: number;
  fade_in_ms: number;
  fade_out_ms?: number;
  offset_ms?: number;
  [key: string]: unknown;
}

export interface ApiProjectState {
  project_id: string;
  title?: string;
  version: number;
  created_at?: string;
  updated_at?: string;
  source?: string;
  owner_id?: string;
  visibility?: string;
  share_slug?: string | null;
  published_at?: string | null;
  remixed_from?: Record<string, unknown> | null;
  config: Record<string, unknown>;
  audio_assets: Record<string, unknown>;
  analysis: Record<string, unknown>;
  autotune_settings: Record<string, unknown>;
  song_structure: Record<string, unknown>;
  lyrics: Record<string, unknown>;
  tracks: Record<string, unknown>;
  mastering: Record<string, unknown>;
  qa_status: Record<string, unknown>;
  [key: string]: unknown;
}

export interface JobSseEvent {
  type: 'agent_step' | 'qa_retry' | 'progress' | 'fallback_warning' | 'completed' | 'error' | string;
  job_id?: string;
  code?: string;
  agent?: string;
  step?: string;
  stage?: string;
  progress?: number;
  iteration?: number;
  max_iterations?: number;
  feedback?: string;
  issues?: string[];
  message?: string;
  project_state?: ApiProjectState;
  qa_status?: Record<string, unknown>;
  fallback_used?: boolean;
  warning?: string;
  error?: string;
  [key: string]: unknown;
}

export interface CoachSseResult {
  events: Array<{ event: string; data: Record<string, unknown> }>;
  reply: string;
  provider?: string;
  suggested_actions: Array<Record<string, unknown>>;
}

export interface CollabWsHandle {
  url: string;
  socket: WebSocket;
  messages: Array<Record<string, unknown>>;
  send: (payload: Record<string, unknown>) => void;
  waitForMessage: (
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs?: number
  ) => Promise<Record<string, unknown>>;
  close: () => Promise<void>;
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly method: string;
  readonly url: string;
  readonly detail: string;
  readonly body: unknown;

  constructor(params: {
    status: number;
    method: string;
    url: string;
    detail: string;
    body: unknown;
  }) {
    super(`HTTP ${params.status} ${params.method} ${params.url}: ${params.detail}`);
    this.name = 'ApiHttpError';
    this.status = params.status;
    this.method = params.method;
    this.url = params.url;
    this.detail = params.detail;
    this.body = params.body;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  token?: string | null;
  geminiKey?: string | null;
  llmProvider?: string | null;
  agentProviders?: Record<string, string> | null;
  extraHeaders?: Record<string, string>;
}

function toBlob(data: Buffer | Uint8Array | Blob, mimeType = 'audio/wav'): Blob {
  if (data instanceof Blob) {
    return data;
  }
  return new Blob([new Uint8Array(data)], { type: mimeType });
}

export function createMinimalProjectState(
  overrides: Partial<ApiProjectState> = {}
): ApiProjectState {
  const projectId = overrides.project_id || `proj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  const title = overrides.title || 'E2E Test Session';

  return {
    project_id: projectId,
    title,
    version: 1,
    created_at: now,
    updated_at: now,
    source: 'draft',
    config: {
      title,
      melody_mode: 'preserve',
      output_mode: 'accompaniment',
      motif_position: 'chorus',
      structure_preset: 'standard',
      genre: 'Pop',
      mood: 'Uplifting',
      user_prompt: 'E2E opaque-box session',
      enable_lead_karaoke: false,
      ...(overrides.config || {}),
    },
    audio_assets: {
      raw_input_ref: null,
      dry_denoised_ref: null,
      tuned_vocal_ref: null,
      rendered_mix_ref: null,
      ...(overrides.audio_assets || {}),
    },
    analysis: {
      bpm: 100,
      time_signature: '4/4',
      detected_key: 'C',
      detected_scale: 'major',
      key_confidence: 0.85,
      bars: 8,
      raw_melody_midi: [],
      ...(overrides.analysis || {}),
    },
    autotune_settings: {
      enabled: false,
      preset: 'off',
      key: 'C',
      scale: 'major',
      retune_speed_ms: 50,
      humanize: 0.6,
      mix_percent: 100,
      auto_follow_project_key: true,
      ...(overrides.autotune_settings || {}),
    },
    song_structure: {
      total_bars: 8,
      sections: [{ name: 'Chorus', start_bar: 1, bars: 8, energy: 0.8, has_user_motif: true }],
      chords: [
        { bar: 1, beat: 1, symbol: 'C', duration_beats: 4 },
        { bar: 2, beat: 1, symbol: 'G', duration_beats: 4 },
        { bar: 3, beat: 1, symbol: 'Am', duration_beats: 4 },
        { bar: 4, beat: 1, symbol: 'F', duration_beats: 4 },
        { bar: 5, beat: 1, symbol: 'C', duration_beats: 4 },
        { bar: 6, beat: 1, symbol: 'G', duration_beats: 4 },
        { bar: 7, beat: 1, symbol: 'F', duration_beats: 4 },
        { bar: 8, beat: 1, symbol: 'G', duration_beats: 4 },
      ],
      ...(overrides.song_structure || {}),
    },
    lyrics: {
      language: 'vi',
      lines: [],
      ...(overrides.lyrics || {}),
    },
    tracks: {
      vocal: {
        type: 'audio',
        locked: false,
        mute: false,
        solo: false,
        volume: 0.95,
        pan: 0,
        low_db: 0,
        mid_db: 0,
        high_db: 0,
        reverb_send: 0,
        delay_send: 0,
        clips: [],
      },
      drums: {
        type: 'midi',
        locked: false,
        mute: false,
        solo: false,
        volume: 0.85,
        pan: 0,
        instrument: 'acoustic_kit',
        notes: [],
      },
      bass: {
        type: 'midi',
        locked: false,
        mute: false,
        solo: false,
        volume: 0.85,
        pan: 0,
        instrument: 'finger_bass',
        notes: [],
      },
      harmony: {
        type: 'midi',
        locked: false,
        mute: false,
        solo: false,
        volume: 0.8,
        pan: -0.1,
        instrument: 'grand_piano',
        notes: [],
      },
      lead: {
        type: 'midi',
        locked: false,
        mute: false,
        solo: false,
        volume: 0.75,
        pan: 0.1,
        instrument: 'electric_piano',
        notes: [],
      },
      ...(overrides.tracks || {}),
    },
    mastering: {
      auto_mix_enabled: true,
      limiter_ceiling_db: -1.0,
      target_lufs: -14.0,
      ...(overrides.mastering || {}),
    },
    qa_status: {
      approved: false,
      iterations: 0,
      fallback_used: false,
      feedback: '',
      ...(overrides.qa_status || {}),
    },
    ...overrides,
  };
}

export class E2eApiClient {
  readonly baseUrl: string;
  readonly token: string | null;
  readonly geminiKey: string | null;
  readonly llmProvider: string | null;
  readonly agentProviders: Record<string, string> | null;
  readonly extraHeaders: Record<string, string>;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl || getBackendUrl()).replace(/\/+$/, '');
    this.token = options.token ?? null;
    this.geminiKey = options.geminiKey ?? null;
    this.llmProvider = options.llmProvider ?? null;
    this.agentProviders = options.agentProviders ?? null;
    this.extraHeaders = { ...(options.extraHeaders || {}) };
  }

  private clone(patch: Partial<ApiClientOptions>): E2eApiClient {
    return new E2eApiClient({
      baseUrl: patch.baseUrl ?? this.baseUrl,
      token: patch.token !== undefined ? patch.token : this.token,
      geminiKey: patch.geminiKey !== undefined ? patch.geminiKey : this.geminiKey,
      llmProvider: patch.llmProvider !== undefined ? patch.llmProvider : this.llmProvider,
      agentProviders: patch.agentProviders !== undefined ? patch.agentProviders : this.agentProviders,
      extraHeaders: patch.extraHeaders ?? this.extraHeaders,
    });
  }

  asGuest(): E2eApiClient {
    return this.clone({ token: null });
  }

  withToken(token: string | null): E2eApiClient {
    return this.clone({ token });
  }

  withGeminiKey(geminiKey: string | null): E2eApiClient {
    return this.clone({ geminiKey });
  }

  withLlmProvider(llmProvider: string | null): E2eApiClient {
    return this.clone({ llmProvider });
  }

  withAgentProviders(agentProviders: Record<string, string> | null): E2eApiClient {
    return this.clone({ agentProviders });
  }

  buildHeaders(additional: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.extraHeaders,
      ...additional,
    };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    if (this.geminiKey) {
      headers['X-Gemini-Api-Key'] = this.geminiKey;
    }
    if (this.llmProvider) {
      headers['X-LLM-Provider'] = this.llmProvider;
    }
    if (this.agentProviders) {
      headers['X-Agent-Providers'] = JSON.stringify(this.agentProviders);
    }
    return headers;
  }

  private url(path: string): string {
    return `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  }

  private async parseError(res: Response, method: string, fullUrl: string): Promise<ApiHttpError> {
    let body: unknown = null;
    let detail = res.statusText || `HTTP ${res.status}`;
    const rawText = await res.text().catch(() => '');
    if (rawText) {
      try {
        body = JSON.parse(rawText);
        if (body && typeof body === 'object') {
          const obj = body as Record<string, unknown>;
          if (typeof obj.detail === 'string' && obj.detail) detail = obj.detail;
          else if (typeof obj.message === 'string' && obj.message) detail = obj.message;
        }
      } catch {
        body = rawText;
        detail = rawText.slice(0, 300);
      }
    }
    return new ApiHttpError({
      status: res.status,
      method,
      url: fullUrl,
      detail: redactSecret(detail, this.geminiKey ?? undefined),
      body,
    });
  }

  async requestJson<T>(
    path: string,
    init: RequestInit & { json?: unknown; timeoutMs?: number } = {}
  ): Promise<T> {
    const method = (init.method || 'GET').toUpperCase();
    const fullUrl = this.url(path);
    const headers = this.buildHeaders(
      (init.headers as Record<string, string> | undefined) || {}
    );
    let body = init.body;
    if (init.json !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      body = JSON.stringify(init.json);
    }

    const res = await fetch(fullUrl, {
      ...init,
      method,
      headers,
      body,
      signal: init.signal ?? (init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined),
    });

    if (!res.ok) {
      throw await this.parseError(res, method, fullUrl);
    }
    const text = await res.text();
    if (!text) {
      return {} as T;
    }
    return JSON.parse(text) as T;
  }

  async requestBuffer(
    path: string,
    init: RequestInit & { json?: unknown; timeoutMs?: number } = {}
  ): Promise<{ buffer: Buffer; contentType: string; headers: Headers; status: number }> {
    const method = (init.method || 'GET').toUpperCase();
    const fullUrl = this.url(path);
    const headers = this.buildHeaders(
      (init.headers as Record<string, string> | undefined) || {}
    );
    let body = init.body;
    if (init.json !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      body = JSON.stringify(init.json);
    }

    const res = await fetch(fullUrl, {
      ...init,
      method,
      headers,
      body,
      signal: init.signal ?? (init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined),
    });

    if (!res.ok) {
      throw await this.parseError(res, method, fullUrl);
    }
    const ab = await res.arrayBuffer();
    return {
      buffer: Buffer.from(ab),
      contentType: res.headers.get('content-type') || 'application/octet-stream',
      headers: res.headers,
      status: res.status,
    };
  }

  // ============================================================
  // Auth
  // ============================================================
  async registerUser(payload: {
    email: string;
    password: string;
    display_name?: string;
  }): Promise<ApiAuthSession> {
    return this.requestJson<ApiAuthSession>('/api/auth/register', {
      method: 'POST',
      json: {
        email: payload.email,
        password: payload.password,
        display_name: payload.display_name || payload.email.split('@')[0],
      },
    });
  }

  async loginUser(payload: { email: string; password: string }): Promise<ApiAuthSession> {
    return this.requestJson<ApiAuthSession>('/api/auth/login', {
      method: 'POST',
      json: payload,
    });
  }

  async oauthDev(payload: {
    provider?: 'google' | 'github';
    email?: string;
    display_name?: string;
  } = {}): Promise<ApiAuthSession> {
    return this.requestJson<ApiAuthSession>('/api/auth/oauth/dev', {
      method: 'POST',
      json: { provider: payload.provider || 'google', ...payload },
    });
  }

  async getMe(): Promise<ApiAuthSession> {
    return this.requestJson<ApiAuthSession>('/api/auth/me', { method: 'GET' });
  }

  async logoutUser(): Promise<{
    authenticated: boolean;
    status: string;
    revoked?: boolean;
  }> {
    return this.requestJson('/api/auth/logout', {
      method: 'POST',
      json: {},
    });
  }

  // ============================================================
  // Health & Settings
  // ============================================================
  async getRoot(): Promise<{ name: string; version: string; status: string }> {
    return this.requestJson('/', { method: 'GET' });
  }

  async getHealth(): Promise<ApiHealthResponse> {
    return this.requestJson<ApiHealthResponse>('/api/health', { method: 'GET' });
  }

  async testLlm(): Promise<ApiLlmTestResponse> {
    return this.requestJson<ApiLlmTestResponse>('/api/health/llm-test', {
      method: 'POST',
      json: {},
      timeoutMs: 30_000,
    });
  }

  async clearCache(): Promise<Record<string, unknown>> {
    return this.requestJson('/api/settings/cache/clear', {
      method: 'POST',
      json: {},
    });
  }

  // ============================================================
  // Projects
  // ============================================================
  async listProjects(params: {
    page?: number;
    limit?: number;
    search?: string;
    genre?: string;
    key?: string;
    scope?: 'all' | 'mine' | 'public';
  } = {}): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  }> {
    const qs = new URLSearchParams();
    qs.set('page', String(params.page ?? 1));
    qs.set('limit', String(params.limit ?? 12));
    if (params.search) qs.set('search', params.search);
    if (params.genre) qs.set('genre', params.genre);
    if (params.key) qs.set('key', params.key);
    if (params.scope) qs.set('scope', params.scope);
    return this.requestJson(`/api/projects?${qs.toString()}`, { method: 'GET' });
  }

  async getProject(projectId: string, collabCode?: string | null): Promise<ApiProjectState> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson<ApiProjectState>(
      `/api/projects/${encodeURIComponent(projectId)}${q}`,
      { method: 'GET' }
    );
  }

  async syncProject(
    projectId: string,
    state: ApiProjectState,
    collabCode?: string | null
  ): Promise<ApiProjectState> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson<ApiProjectState>(
      `/api/projects/${encodeURIComponent(projectId)}/sync${q}`,
      { method: 'PUT', json: state }
    );
  }

  async undoProject(projectId: string): Promise<ApiProjectState> {
    return this.requestJson<ApiProjectState>(
      `/api/projects/${encodeURIComponent(projectId)}/undo`,
      { method: 'POST', json: {} }
    );
  }

  async deleteProject(projectId: string): Promise<{ status: string; project_id: string }> {
    return this.requestJson(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
  }

  async exportAudio(
    projectId: string,
    payload: {
      format?: 'wav' | 'mp3' | 'flac' | 'stems';
      apply_mastering?: boolean;
      mode?: string;
      bitrate?: '192k' | '320k';
      title?: string;
      artist?: string;
      album?: string;
      genre?: string;
      target_lufs?: number;
    } = {}
  ): Promise<{ buffer: Buffer; contentType: string; headers: Headers }> {
    return this.requestBuffer(`/api/projects/${encodeURIComponent(projectId)}/export/audio`, {
      method: 'POST',
      json: {
        format: payload.format ?? 'wav',
        apply_mastering: payload.apply_mastering ?? true,
        mode: payload.mode ?? 'ai_mix',
        bitrate: payload.bitrate ?? '320k',
        ...payload,
      },
      timeoutMs: 60_000,
    });
  }

  async exportMidi(projectId: string): Promise<Buffer> {
    const { buffer } = await this.requestBuffer(
      `/api/projects/${encodeURIComponent(projectId)}/export/midi`,
      { method: 'POST', json: {} }
    );
    return buffer;
  }

  async exportAimusic(projectId: string): Promise<Buffer> {
    const { buffer } = await this.requestBuffer(
      `/api/projects/${encodeURIComponent(projectId)}/export/aimusic`,
      { method: 'POST', json: {} }
    );
    return buffer;
  }

  async importAimusic(
    file: Buffer | Uint8Array | Blob,
    filename = 'project.aimusic',
    overwrite = true
  ): Promise<ApiProjectState> {
    const form = new FormData();
    form.append('file', toBlob(file, 'application/zip'), filename);
    form.append('overwrite', String(overwrite));
    return this.requestJson<ApiProjectState>('/api/projects/import', {
      method: 'POST',
      body: form,
    });
  }

  // ============================================================
  // Audio
  // ============================================================
  async uploadAudio(params: {
    file: Buffer | Uint8Array | Blob;
    filename?: string;
    projectId?: string;
    title?: string;
    mode?: 'hum' | 'vocal';
  }): Promise<{
    project_id: string;
    raw_input_ref: string;
    filename: string;
    duration_sec: number;
    sample_rate: number;
    channels: number;
    size_bytes: number;
    format: string;
    warnings: string[];
  }> {
    const form = new FormData();
    form.append('file', toBlob(params.file), params.filename || 'recording.wav');
    if (params.projectId) form.append('project_id', params.projectId);
    if (params.title) form.append('title', params.title);
    if (params.mode) form.append('mode', params.mode);
    return this.requestJson('/api/audio/upload', {
      method: 'POST',
      body: form,
    });
  }

  async uploadTrackClip(params: {
    projectId: string;
    file: Buffer | Uint8Array | Blob;
    filename?: string;
    trackId?: string;
    startBar?: number;
    offsetMs?: number;
    sourceKind?: string;
  }): Promise<{
    project_state: ApiProjectState;
    clip: ApiAudioClip;
    audio_ref: string;
    track_id?: string;
    duration_sec?: number;
    warnings?: string[];
  }> {
    const form = new FormData();
    form.append('project_id', params.projectId);
    form.append('track_id', params.trackId || 'vocal');
    form.append('file', toBlob(params.file), params.filename || 'clip.wav');
    if (params.startBar !== undefined) form.append('start_bar', String(params.startBar));
    if (params.offsetMs !== undefined) form.append('offset_ms', String(params.offsetMs));
    if (params.sourceKind) form.append('source_kind', params.sourceKind);
    return this.requestJson('/api/audio/clip-upload', {
      method: 'POST',
      body: form,
    });
  }

  async denoiseAudio(payload: {
    project_id: string;
    enable_denoise: boolean;
    auto_trim: boolean;
  }): Promise<Record<string, unknown>> {
    return this.requestJson('/api/audio/denoise', {
      method: 'POST',
      json: payload,
    });
  }

  async analyzeAudio(payload: {
    project_id: string;
    source_ref?: string;
    bpm_override?: number;
    key_override?: string;
    scale_override?: string;
  }): Promise<Record<string, unknown>> {
    return this.requestJson('/api/audio/analyze', {
      method: 'POST',
      json: payload,
    });
  }

  async autotuneAudio(payload: {
    project_id: string;
    autotune_settings?: Record<string, unknown>;
    preset?: string;
  }): Promise<Record<string, unknown>> {
    return this.requestJson('/api/audio/autotune', {
      method: 'POST',
      json: payload,
    });
  }

  async getAudioAsset(ref: string): Promise<{ buffer: Buffer; contentType: string }> {
    const qs = new URLSearchParams({ ref });
    const { buffer, contentType } = await this.requestBuffer(
      `/api/audio/asset?${qs.toString()}`,
      { method: 'GET' }
    );
    return { buffer, contentType };
  }

  async getPreviewWav(
    projectId: string,
    mode = 'ai_mix'
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const qs = new URLSearchParams({ mode });
    const { buffer, contentType } = await this.requestBuffer(
      `/api/audio/preview/${encodeURIComponent(projectId)}?${qs.toString()}`,
      { method: 'GET' }
    );
    return { buffer, contentType };
  }

  // ============================================================
  // Studio / Lyrics / Coach
  // ============================================================
  async suggestLyrics(payload: {
    project_id: string;
    language?: string;
    topic?: string;
    section?: string;
    project_state?: ApiProjectState;
  }): Promise<{ language?: string; lines: Array<Record<string, unknown>> }> {
    return this.requestJson('/api/lyrics/suggest', {
      method: 'POST',
      json: payload,
      timeoutMs: 90_000,
    });
  }

  async chatCoach(payload: {
    project_id: string;
    message: string;
    history?: Array<Record<string, unknown>>;
    mode?: string;
    route?: string;
    context?: Record<string, unknown>;
    project_state?: ApiProjectState;
  }): Promise<{
    reply: string;
    provider?: string;
    suggested_actions: Array<Record<string, unknown>>;
  }> {
    return this.requestJson('/api/coach/chat', {
      method: 'POST',
      json: {
        history: [],
        ...payload,
      },
      timeoutMs: 90_000,
    });
  }

  async streamCoachChat(
    payload: {
      project_id: string;
      message: string;
      history?: Array<Record<string, unknown>>;
      mode?: string;
      route?: string;
      context?: Record<string, unknown>;
      project_state?: ApiProjectState;
    },
    handlers: {
      onEvent?: (event: string, data: Record<string, unknown>) => void;
      timeoutMs?: number;
    } = {}
  ): Promise<CoachSseResult> {
    const fullUrl = this.url('/api/coach/chat/stream');
    const headers = this.buildHeaders({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    });

    const res = await fetch(fullUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ history: [], ...payload }),
      signal: AbortSignal.timeout(handlers.timeoutMs ?? 90_000),
    });
    if (!res.ok || !res.body) {
      throw await this.parseError(res, 'POST', fullUrl);
    }

    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    let accReply = '';
    let provider: string | undefined;
    let suggestedActions: Array<Record<string, unknown>> = [];
    let finalReply = '';

    await parseSseStream(res.body, (eventName, rawData) => {
      if (!rawData) return;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawData) as Record<string, unknown>;
      } catch {
        parsed = { raw: rawData };
      }
      events.push({ event: eventName, data: parsed });
      handlers.onEvent?.(eventName, parsed);

      if (eventName === 'chunk' && typeof parsed.text === 'string') {
        accReply += parsed.text;
      } else if (eventName === 'actions') {
        if (typeof parsed.provider === 'string') provider = parsed.provider;
        if (Array.isArray(parsed.suggested_actions)) {
          suggestedActions = parsed.suggested_actions as Array<Record<string, unknown>>;
        }
      } else if (eventName === 'done') {
        if (typeof parsed.reply === 'string') finalReply = parsed.reply;
        if (typeof parsed.provider === 'string') provider = parsed.provider;
        if (Array.isArray(parsed.suggested_actions)) {
          suggestedActions = parsed.suggested_actions as Array<Record<string, unknown>>;
        }
      } else if (eventName === 'error' && typeof parsed.message === 'string') {
        throw new ApiHttpError({
          status: 500,
          method: 'POST',
          url: fullUrl,
          detail: parsed.message,
          body: parsed,
        });
      }
    });

    return {
      events,
      reply: finalReply || accReply,
      provider,
      suggested_actions: suggestedActions,
    };
  }

  async chatCoachAudio(params: {
    project_id: string;
    message: string;
    mode?: string;
    route?: string;
    history?: Array<Record<string, unknown>>;
    project_state?: ApiProjectState;
    file?: Buffer | Uint8Array | Blob;
    filename?: string;
  }): Promise<{
    reply: string;
    provider?: string;
    suggested_actions: Array<Record<string, unknown>>;
  }> {
    const form = new FormData();
    form.append('project_id', params.project_id);
    form.append('message', params.message);
    if (params.mode) form.append('mode', params.mode);
    if (params.route) form.append('route', params.route);
    if (params.history) form.append('history', JSON.stringify(params.history));
    if (params.project_state) form.append('project_state', JSON.stringify(params.project_state));
    if (params.file) {
      form.append('file', toBlob(params.file), params.filename || 'coach_audio.wav');
    }
    return this.requestJson('/api/coach/chat/audio', {
      method: 'POST',
      body: form,
      timeoutMs: 90_000,
    });
  }

  async overdubFitCheck(params: {
    projectId: string;
    file: Buffer | Uint8Array | Blob;
    filename?: string;
  }): Promise<Record<string, unknown>> {
    const form = new FormData();
    form.append('project_id', params.projectId);
    form.append('file', toBlob(params.file), params.filename || 'overdub.wav');
    return this.requestJson('/api/studio/overdub-fit-check', {
      method: 'POST',
      body: form,
    });
  }

  async autoTrimVocal(payload: {
    project_id: string;
    project_state?: ApiProjectState;
  }): Promise<Record<string, unknown>> {
    return this.requestJson('/api/studio/auto-trim-vocal', {
      method: 'POST',
      json: payload,
    });
  }

  async autoMix(payload: {
    project_id: string;
    project_state?: ApiProjectState;
  }): Promise<Record<string, unknown>> {
    return this.requestJson('/api/studio/auto-mix', {
      method: 'POST',
      json: payload,
    });
  }

  async separateStems(payload: {
    project_id: string;
    source_ref?: string;
  }): Promise<Record<string, unknown>> {
    return this.requestJson('/api/studio/separate-stems', {
      method: 'POST',
      json: payload,
    });
  }

  // ============================================================
  // Collab / Versions / Share
  // ============================================================
  async collabSessionGet(projectId: string, collabCode?: string | null): Promise<Record<string, unknown>> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(`/api/studio/${encodeURIComponent(projectId)}/collab/session${q}`, {
      method: 'GET',
    });
  }

  async collabSessionEnable(projectId: string): Promise<Record<string, unknown>> {
    return this.requestJson(`/api/studio/${encodeURIComponent(projectId)}/collab/session`, {
      method: 'POST',
      json: {},
    });
  }

  async collabSessionClose(projectId: string): Promise<Record<string, unknown>> {
    return this.requestJson(`/api/studio/${encodeURIComponent(projectId)}/collab/session`, {
      method: 'DELETE',
    });
  }

  async studioCommentsList(
    projectId: string,
    collabCode?: string | null
  ): Promise<{ project_id: string; items: Array<Record<string, unknown>> }> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(`/api/studio/${encodeURIComponent(projectId)}/comments${q}`, {
      method: 'GET',
    });
  }

  async studioCommentsAdd(
    projectId: string,
    payload: { bar_number?: number; track_id?: string; text: string; author_name?: string },
    collabCode?: string | null
  ): Promise<Record<string, unknown>> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(`/api/studio/${encodeURIComponent(projectId)}/comments${q}`, {
      method: 'POST',
      json: payload,
    });
  }

  async studioCommentsResolve(
    projectId: string,
    commentId: string,
    resolved: boolean,
    collabCode?: string | null
  ): Promise<Record<string, unknown>> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(
      `/api/studio/${encodeURIComponent(projectId)}/comments/${encodeURIComponent(commentId)}${q}`,
      { method: 'PATCH', json: { resolved } }
    );
  }

  async studioCommentsDelete(
    projectId: string,
    commentId: string,
    collabCode?: string | null
  ): Promise<Record<string, unknown>> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(
      `/api/studio/${encodeURIComponent(projectId)}/comments/${encodeURIComponent(commentId)}${q}`,
      { method: 'DELETE' }
    );
  }

  async versionsList(
    projectId: string,
    collabCode?: string | null
  ): Promise<{ project_id: string; items: Array<Record<string, unknown>> }> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(`/api/projects/${encodeURIComponent(projectId)}/versions${q}`, {
      method: 'GET',
    });
  }

  async versionsCreate(
    projectId: string,
    payload: { label?: string; state?: ApiProjectState } = {},
    collabCode?: string | null
  ): Promise<Record<string, unknown>> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(`/api/projects/${encodeURIComponent(projectId)}/versions${q}`, {
      method: 'POST',
      json: payload,
    });
  }

  async versionsRestore(
    projectId: string,
    versionId: string,
    collabCode?: string | null
  ): Promise<{ status: string; version_id: string; label: string; project_state: ApiProjectState }> {
    const q = collabCode ? `?collab=${encodeURIComponent(collabCode)}` : '';
    return this.requestJson(
      `/api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/restore${q}`,
      { method: 'POST', json: {} }
    );
  }

  async versionsDelete(projectId: string, versionId: string): Promise<Record<string, unknown>> {
    return this.requestJson(
      `/api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}`,
      { method: 'DELETE' }
    );
  }

  async publishProject(
    projectId: string,
    payload: {
      format?: 'wav' | 'mp3' | 'flac';
      bitrate?: '192k' | '320k';
      title?: string;
      artist?: string;
      genre?: string;
      apply_mastering?: boolean;
      target_lufs?: number;
    } = {}
  ): Promise<Record<string, unknown>> {
    return this.requestJson(`/api/projects/${encodeURIComponent(projectId)}/publish`, {
      method: 'POST',
      json: { format: 'wav', ...payload },
    });
  }

  async unpublishProject(projectId: string): Promise<{ status: string; project_id: string }> {
    return this.requestJson(`/api/projects/${encodeURIComponent(projectId)}/publish`, {
      method: 'DELETE',
    });
  }

  async listShares(params: {
    page?: number;
    limit?: number;
    search?: string;
    genre?: string;
    sort?: string;
    scope?: string;
    creator?: string;
  } = {}): Promise<{
    items: Array<Record<string, unknown>>;
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  }> {
    const qs = new URLSearchParams();
    qs.set('page', String(params.page ?? 1));
    qs.set('limit', String(params.limit ?? 12));
    if (params.search) qs.set('search', params.search);
    if (params.genre) qs.set('genre', params.genre);
    if (params.sort) qs.set('sort', params.sort);
    if (params.scope) qs.set('scope', params.scope);
    if (params.creator) qs.set('creator', params.creator);
    return this.requestJson(`/api/share?${qs.toString()}`, { method: 'GET' });
  }

  async getShare(slug: string): Promise<Record<string, unknown>> {
    return this.requestJson(`/api/share/${encodeURIComponent(slug)}`, { method: 'GET' });
  }

  async getShareAudio(slug: string): Promise<{ buffer: Buffer; contentType: string }> {
    const { buffer, contentType } = await this.requestBuffer(
      `/api/share/${encodeURIComponent(slug)}/audio`,
      { method: 'GET' }
    );
    return { buffer, contentType };
  }

  async toggleShareLike(slug: string): Promise<{
    share_slug: string;
    liked: boolean;
    likes_count: number;
  }> {
    return this.requestJson(`/api/share/${encodeURIComponent(slug)}/like`, {
      method: 'POST',
      json: {},
    });
  }

  async shareCommentsList(slug: string): Promise<{
    share_slug: string;
    items: Array<Record<string, unknown>>;
    count: number;
  }> {
    return this.requestJson(`/api/share/${encodeURIComponent(slug)}/comments`, {
      method: 'GET',
    });
  }

  async shareCommentsAdd(
    slug: string,
    payload: { timestamp_sec: number; bar_number?: number; text: string; author_name?: string }
  ): Promise<Record<string, unknown>> {
    return this.requestJson(`/api/share/${encodeURIComponent(slug)}/comments`, {
      method: 'POST',
      json: payload,
    });
  }

  async shareCommentsDelete(slug: string, commentId: string): Promise<Record<string, unknown>> {
    return this.requestJson(
      `/api/share/${encodeURIComponent(slug)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' }
    );
  }

  async connectCollabWs(params: {
    projectId: string;
    clientId?: string;
    roomCode?: string;
    displayName?: string;
    timeoutMs?: number;
  }): Promise<CollabWsHandle> {
    const wsBase = this.baseUrl.startsWith('https://')
      ? `wss://${this.baseUrl.slice('https://'.length)}`
      : `ws://${this.baseUrl.replace(/^http:\/\//, '')}`;
    const qs = new URLSearchParams();
    qs.set('projectId', params.projectId);
    qs.set('clientId', params.clientId || `e2e_client_${Date.now()}`);
    if (params.roomCode) qs.set('room', params.roomCode);
    if (params.displayName) qs.set('displayName', params.displayName);
    if (this.token) qs.set('token', this.token);

    const wsUrl = `${wsBase}/ws/collab?${qs.toString()}`;
    const timeoutMs = params.timeoutMs ?? 10_000;

    return await new Promise<CollabWsHandle>((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      const messages: Array<Record<string, unknown>> = [];
      const waiters: Array<{
        predicate: (msg: Record<string, unknown>) => boolean;
        res: (msg: Record<string, unknown>) => void;
        rej: (err: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }> = [];

      const openTimer = setTimeout(() => {
        try {
          socket.close();
        } catch {
          // ignore
        }
        reject(new Error(`Timed out connecting WebSocket ${wsUrl}`));
      }, timeoutMs);

      socket.addEventListener('open', () => {
        clearTimeout(openTimer);
        resolve({
          url: wsUrl,
          socket,
          messages,
          send: (payload) => {
            socket.send(JSON.stringify(payload));
          },
          waitForMessage: (predicate, waitMs = 5_000) => {
            const existing = messages.find(predicate);
            if (existing) return Promise.resolve(existing);
            return new Promise((res, rej) => {
              const timer = setTimeout(() => {
                rej(new Error(`Timed out after ${waitMs}ms waiting for WS message`));
              }, waitMs);
              waiters.push({ predicate, res, rej, timer });
            });
          },
          close: () =>
            new Promise((res) => {
              if (socket.readyState === WebSocket.CLOSED) {
                res();
                return;
              }
              socket.addEventListener('close', () => res(), { once: true });
              socket.close();
            }),
        });
      });

      socket.addEventListener('message', (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as Record<string, unknown>;
          messages.push(parsed);
          for (let i = waiters.length - 1; i >= 0; i--) {
            const w = waiters[i];
            if (w.predicate(parsed)) {
              clearTimeout(w.timer);
              waiters.splice(i, 1);
              w.res(parsed);
            }
          }
        } catch {
          // ignore non-JSON frames
        }
      });

      socket.addEventListener('error', () => {
        clearTimeout(openTimer);
        reject(new Error(`WebSocket connection error on ${wsUrl}`));
      });
    });
  }

  // ============================================================
  // Jobs & SSE
  // ============================================================
  async startGenerateJob(payload: {
    project_id: string;
    config?: Record<string, unknown>;
    project_state?: ApiProjectState;
  }): Promise<{ job_id: string; project_id?: string; status?: string }> {
    return this.requestJson('/api/jobs/generate', {
      method: 'POST',
      json: payload,
    });
  }

  async regenerateTrackJob(payload: {
    project_id: string;
    target_track: 'drums' | 'bass' | 'harmony' | 'lead' | string;
    instrument?: string;
    project_state?: ApiProjectState;
  }): Promise<{ job_id: string; project_id?: string; status?: string; target_track?: string }> {
    return this.requestJson('/api/jobs/regenerate-track', {
      method: 'POST',
      json: payload,
    });
  }

  async rearrangeJob(payload: {
    project_id: string;
    chords: Array<Record<string, unknown>>;
    locked_tracks: string[];
    sections?: Array<Record<string, unknown>>;
    total_bars?: number;
    project_state?: ApiProjectState;
  }): Promise<{ job_id: string; project_id?: string; status?: string }> {
    return this.requestJson('/api/jobs/rearrange', {
      method: 'POST',
      json: payload,
    });
  }

  async subscribeJobEvents(
    jobId: string,
    options: { timeoutMs?: number; onEvent?: (evt: JobSseEvent) => void } = {}
  ): Promise<{
    events: JobSseEvent[];
    finalEvent: JobSseEvent | null;
    completedState: ApiProjectState | null;
  }> {
    const fullUrl = this.url(`/api/jobs/${encodeURIComponent(jobId)}/events`);
    const res = await fetch(fullUrl, {
      method: 'GET',
      headers: this.buildHeaders({ Accept: 'text/event-stream' }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
    });

    if (!res.ok || !res.body) {
      throw await this.parseError(res, 'GET', fullUrl);
    }

    const events: JobSseEvent[] = [];
    let finalEvent: JobSseEvent | null = null;
    let completedState: ApiProjectState | null = null;

    await parseSseStream(res.body, (eventName, rawData) => {
      if (!rawData) return;
      let parsed: Partial<JobSseEvent>;
      try {
        parsed = JSON.parse(rawData) as Partial<JobSseEvent>;
      } catch {
        parsed = { message: rawData };
      }
      const evt: JobSseEvent = {
        ...parsed,
        type: parsed.type || eventName || 'agent_step',
      };
      events.push(evt);
      options.onEvent?.(evt);

      if (evt.type === 'completed' || evt.type === 'error') {
        finalEvent = evt;
        if (evt.project_state) {
          completedState = evt.project_state;
        }
      }
    });

    return { events, finalEvent, completedState };
  }

  async cancelJob(jobId: string): Promise<{ job_id?: string; status: string }> {
    return this.requestJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      json: {},
    });
  }
}

async function parseSseStream(
  stream: ReadableStream<Uint8Array>,
  onEvent: (eventName: string, rawData: string) => void
): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = 'message';
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length > 0) {
      onEvent(eventName, dataLines.join('\n'));
      eventName = 'message';
      dataLines = [];
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (line === '') {
        flush();
      } else if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  flush();
}

export function createApiClient(options: ApiClientOptions = {}): E2eApiClient {
  return new E2eApiClient(options);
}

export interface TwoUsersFixture {
  userA: ApiAuthSession;
  userB: ApiAuthSession;
  clientA: E2eApiClient;
  clientB: E2eApiClient;
}

/**
 * Registers two distinct isolated accounts (User A & User B) for cross-owner R3.4 / RBAC tests.
 */
export async function createTwoUsers(
  baseClient: E2eApiClient = createApiClient(),
  prefix = 'e2e'
): Promise<TwoUsersFixture> {
  const unique = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const password = 'E2ePassword!2026';

  const userA = await baseClient.registerUser({
    email: `${prefix}_a_${unique}@example.local`,
    password,
    display_name: `Producer A ${unique}`,
  });
  const userB = await baseClient.registerUser({
    email: `${prefix}_b_${unique}@example.local`,
    password,
    display_name: `Producer B ${unique}`,
  });

  return {
    userA,
    userB,
    clientA: baseClient.withToken(userA.token || null),
    clientB: baseClient.withToken(userB.token || null),
  };
}
