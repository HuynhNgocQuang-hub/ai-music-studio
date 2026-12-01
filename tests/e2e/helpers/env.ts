import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const E2E_ROOT_DIR = path.resolve(__dirname, '..');
export const REPO_ROOT_DIR = path.resolve(E2E_ROOT_DIR, '..', '..');
export const DEFAULT_ENV_FILE = path.join(REPO_ROOT_DIR, '.env');

export const LIVE_GEMINI_TAG = '@live-gemini';
export const MOBILE_TAG = '@mobile';
export const MOBILE_ONLY_TAG = '@mobile-only';

export interface E2eEnvConfig {
  frontendUrl: string;
  backendUrl: string;
  hasLiveGeminiKey: boolean;
  defaultLlmProvider: string;
  browserChannel?: string;
  liveGeminiRequested: boolean;
  envFilePath: string;
  envFileExists: boolean;
}

let cachedDotEnv: Record<string, string> | null = null;

/**
 * Parse a .env file content into key-value pairs without logging or mutating secrets.
 */
export function parseDotEnvContent(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = raw.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }

    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx >= 0) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    if (key) {
      result[key] = value;
    }
  }

  return result;
}

/**
 * Read `d:\Music\.env` (or E2E_ENV_FILE) without overriding existing non-empty `process.env` values.
 */
export function loadDotEnv(envFilePath?: string): Record<string, string> {
  const targetPath = envFilePath || process.env.E2E_ENV_FILE || DEFAULT_ENV_FILE;
  if (!envFilePath && cachedDotEnv) {
    return { ...cachedDotEnv };
  }

  const parsed: Record<string, string> = {};
  if (fs.existsSync(targetPath)) {
    const content = fs.readFileSync(targetPath, 'utf8');
    Object.assign(parsed, parseDotEnvContent(content));
    for (const [key, val] of Object.entries(parsed)) {
      const existing = process.env[key];
      if (existing === undefined || existing === '') {
        process.env[key] = val;
      }
    }
  }

  if (!envFilePath) {
    cachedDotEnv = parsed;
  }
  return { ...parsed };
}

function resolveEnvValue(key: string): string {
  const direct = process.env[key];
  if (typeof direct === 'string' && direct.trim().length > 0) {
    return direct.trim();
  }
  const dotEnv = loadDotEnv();
  const fromFile = dotEnv[key];
  return typeof fromFile === 'string' ? fromFile.trim() : '';
}

export function getFrontendUrl(): string {
  loadDotEnv();
  const raw = resolveEnvValue('E2E_FRONTEND_URL') || 'http://127.0.0.1:3000';
  return raw.replace(/\/+$/, '');
}

export function getBackendUrl(): string {
  loadDotEnv();
  const raw = resolveEnvValue('E2E_BACKEND_URL') || 'http://127.0.0.1:8000';
  return raw.replace(/\/+$/, '');
}

export function getGeminiApiKey(): string {
  loadDotEnv();
  return resolveEnvValue('GEMINI_API_KEY');
}

export function hasLiveGeminiKey(): boolean {
  if (process.env.E2E_LIVE_GEMINI === '0') {
    return false;
  }
  return getGeminiApiKey().length > 0;
}

export function getE2eEnv(): E2eEnvConfig {
  const envFilePath = process.env.E2E_ENV_FILE || DEFAULT_ENV_FILE;
  loadDotEnv(envFilePath);
  const browserChannel = resolveEnvValue('E2E_BROWSER_CHANNEL') || undefined;
  return {
    frontendUrl: getFrontendUrl(),
    backendUrl: getBackendUrl(),
    hasLiveGeminiKey: hasLiveGeminiKey(),
    defaultLlmProvider: resolveEnvValue('DEFAULT_LLM_PROVIDER') || 'gemini',
    browserChannel,
    liveGeminiRequested: process.env.E2E_LIVE_GEMINI === '1',
    envFilePath,
    envFileExists: fs.existsSync(envFilePath),
  };
}

/**
 * Redact any secret token/API key if error strings need formatting.
 */
export function redactSecret(text: string, secret?: string): string {
  const candidate = (secret ?? getGeminiApiKey()).trim();
  if (!candidate || candidate.length < 4) {
    return text;
  }
  return text.split(candidate).join('[REDACTED_KEY]');
}
