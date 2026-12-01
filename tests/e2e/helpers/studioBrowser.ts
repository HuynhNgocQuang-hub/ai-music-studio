import type { Page, Response } from '@playwright/test';
import { getFrontendUrl } from './env.ts';

export const AUTH_TOKEN_STORAGE_KEY = 'ai_music_studio_auth_token_v1';
export const SETTINGS_STORAGE_KEY = 'ai_music_studio_settings_v1';
export const INDEXEDDB_NAME = 'ai_music_studio_db';
export const INDEXEDDB_VERSION = 2;

export interface HttpErrorRecord {
  url: string;
  status: number;
  method: string;
}

export interface BrowserTelemetry {
  consoleErrors: string[];
  pageErrors: string[];
  httpErrors: HttpErrorRecord[];
  get403And500Errors: () => HttpErrorRecord[];
  assertZeroConsoleAndPageErrors: () => void;
  assertZero403Or500: () => void;
  assertClean: (options?: { allowedHttpStatuses?: number[] }) => void;
  clear: () => void;
}

export interface IndexedDbDraftRecord {
  project_id: string;
  state: Record<string, unknown>;
  updated_at: string | number;
  dirty: boolean;
  size_bytes?: number;
}

export interface IndexedDbAudioBlobMeta {
  key: string;
  project_id: string;
  slot: string;
  mime_type?: string;
  size: number;
  updated_at?: string | number;
}

export interface SyntheticMicDeviceSpec {
  deviceId: string;
  label: string;
  groupId?: string;
}

export interface SyntheticMicOptions {
  freqHz?: number;
  amplitude?: number;
  devices?: SyntheticMicDeviceSpec[];
  outputLatency?: number;
  baseLatency?: number;
}

/**
 * Attach console.error, pageerror, and HTTP >= 400 telemetry listeners to a Playwright page.
 */
export function attachTelemetry(page: Page): BrowserTelemetry {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const httpErrors: HttpErrorRecord[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
  });

  page.on('response', (res: Response) => {
    if (res.status() >= 400) {
      httpErrors.push({
        url: res.url(),
        status: res.status(),
        method: res.request().method(),
      });
    }
  });

  const get403And500Errors = () =>
    httpErrors.filter((e) => e.status === 403 || e.status >= 500);

  const assertZeroConsoleAndPageErrors = () => {
    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(
        `Unexpected browser errors.\nconsole.error (${consoleErrors.length}): ${JSON.stringify(consoleErrors)}\npageerror (${pageErrors.length}): ${JSON.stringify(pageErrors)}`
      );
    }
  };

  const assertZero403Or500 = () => {
    const fatal = get403And500Errors();
    if (fatal.length > 0) {
      throw new Error(`Unexpected HTTP 403/5xx responses: ${JSON.stringify(fatal)}`);
    }
  };

  const assertClean = (options: { allowedHttpStatuses?: number[] } = {}) => {
    assertZeroConsoleAndPageErrors();
    const allowed = new Set(options.allowedHttpStatuses || []);
    const unexpectedHttp = httpErrors.filter((e) => !allowed.has(e.status));
    if (unexpectedHttp.length > 0) {
      throw new Error(`Unexpected HTTP >=400 responses: ${JSON.stringify(unexpectedHttp)}`);
    }
  };

  return {
    consoleErrors,
    pageErrors,
    httpErrors,
    get403And500Errors,
    assertZeroConsoleAndPageErrors,
    assertZero403Or500,
    assertClean,
    clear: () => {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      httpErrors.length = 0;
    },
  };
}

/**
 * Seed auth JWT into localStorage (`ai_music_studio_auth_token_v1`).
 * Works both before first navigation (`addInitScript`) and on a loaded page (`evaluate`).
 */
export async function seedAuth(page: Page, token: string): Promise<void> {
  const url = page.url();
  if (!url || url === 'about:blank') {
    await page.addInitScript(
      ({ key, val }) => {
        window.localStorage.setItem(key, val);
      },
      { key: AUTH_TOKEN_STORAGE_KEY, val: token }
    );
    return;
  }

  await page.evaluate(
    ({ key, val }) => {
      window.localStorage.setItem(key, val);
    },
    { key: AUTH_TOKEN_STORAGE_KEY, val: token }
  );
}

/**
 * Seed partial LLM/Studio settings into localStorage (`ai_music_studio_settings_v1`).
 */
export async function seedSettings(
  page: Page,
  partial: Record<string, unknown>
): Promise<void> {
  const applySettings = ({
    key,
    patch,
  }: {
    key: string;
    patch: Record<string, unknown>;
  }) => {
    let current: Record<string, unknown> = {};
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        current = JSON.parse(raw) as Record<string, unknown>;
      }
    } catch {
      current = {};
    }
    window.localStorage.setItem(key, JSON.stringify({ ...current, ...patch }));
  };

  const url = page.url();
  if (!url || url === 'about:blank') {
    await page.addInitScript(applySettings, {
      key: SETTINGS_STORAGE_KEY,
      patch: partial,
    });
    return;
  }

  await page.evaluate(applySettings, {
    key: SETTINGS_STORAGE_KEY,
    patch: partial,
  });
}

/**
 * Clear localStorage keys and all IndexedDB stores (`drafts`, `audio_blobs`, `chat_threads`) in `ai_music_studio_db`.
 */
export async function resetBrowserState(page: Page): Promise<void> {
  const url = page.url();
  if (!url || url === 'about:blank') {
    await page.goto(getFrontendUrl(), { waitUntil: 'domcontentloaded' });
  }

  await page.evaluate(
    async ({ authKey, settingsKey, dbName }) => {
      window.localStorage.removeItem(authKey);
      window.localStorage.removeItem(settingsKey);

      await new Promise<void>((resolve) => {
        const req = window.indexedDB.open(dbName);
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
        req.onsuccess = () => {
          const db = req.result;
          const stores = Array.from(db.objectStoreNames);
          if (stores.length === 0) {
            db.close();
            resolve();
            return;
          }
          const tx = db.transaction(stores, 'readwrite');
          for (const storeName of stores) {
            tx.objectStore(storeName).clear();
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            resolve();
          };
        };
      });
    },
    {
      authKey: AUTH_TOKEN_STORAGE_KEY,
      settingsKey: SETTINGS_STORAGE_KEY,
      dbName: INDEXEDDB_NAME,
    }
  );
}

/**
 * Inspect persisted drafts from IndexedDB `ai_music_studio_db` (`drafts` store).
 */
export async function getIndexedDbDrafts(page: Page): Promise<IndexedDbDraftRecord[]> {
  return await page.evaluate(async (dbName) => {
    return await new Promise<IndexedDbDraftRecord[]>((resolve) => {
      const req = window.indexedDB.open(dbName);
      req.onerror = () => resolve([]);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('drafts')) {
          db.close();
          resolve([]);
          return;
        }
        const tx = db.transaction('drafts', 'readonly');
        const getAll = tx.objectStore('drafts').getAll();
        getAll.onsuccess = () => {
          const rows = Array.isArray(getAll.result) ? (getAll.result as IndexedDbDraftRecord[]) : [];
          db.close();
          resolve(rows);
        };
        getAll.onerror = () => {
          db.close();
          resolve([]);
        };
      };
    });
  }, INDEXEDDB_NAME);
}

/**
 * Inspect persisted audio blob metadata from IndexedDB `ai_music_studio_db` (`audio_blobs` store).
 */
export async function getAudioBlobKeys(page: Page): Promise<IndexedDbAudioBlobMeta[]> {
  return await page.evaluate(async (dbName) => {
    return await new Promise<IndexedDbAudioBlobMeta[]>((resolve) => {
      const req = window.indexedDB.open(dbName);
      req.onerror = () => resolve([]);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('audio_blobs')) {
          db.close();
          resolve([]);
          return;
        }
        const tx = db.transaction('audio_blobs', 'readonly');
        const getAll = tx.objectStore('audio_blobs').getAll();
        getAll.onsuccess = () => {
          const rows = Array.isArray(getAll.result) ? getAll.result : [];
          const mapped: IndexedDbAudioBlobMeta[] = rows.map((row: Record<string, unknown>) => ({
            key: String(row.key ?? ''),
            project_id: String(row.project_id ?? ''),
            slot: String(row.slot ?? ''),
            mime_type: typeof row.mime_type === 'string' ? row.mime_type : undefined,
            size: row.blob instanceof Blob ? row.blob.size : 0,
            updated_at:
              typeof row.updated_at === 'string' || typeof row.updated_at === 'number'
                ? row.updated_at
                : undefined,
          }));
          db.close();
          resolve(mapped);
        };
        getAll.onerror = () => {
          db.close();
          resolve([]);
        };
      };
    });
  }, INDEXEDDB_NAME);
}

export async function setDesktopViewport(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
}

export async function setMobileViewport(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
}

export interface OverflowCheckOptions {
  tolerancePx?: number;
  checkStudioControls?: boolean;
}

/**
 * Verify no horizontal overflow at document level AND on visible Studio transport/export/arrangement controls
 * (which can overflow inside `overflow-hidden` AppShell/StudioPage containers without changing `documentElement.scrollWidth`).
 */
export async function assertNoHorizontalOverflow(
  page: Page,
  options: OverflowCheckOptions = {}
): Promise<void> {
  const tolerancePx = options.tolerancePx ?? 1;
  const checkStudioControls = options.checkStudioControls ?? true;

  const report = await page.evaluate(
    ({ tol, checkControls }) => {
      const innerWidth = window.innerWidth;
      const docScrollWidth = document.documentElement.scrollWidth;
      const docClientWidth = document.documentElement.clientWidth;

      const violations: Array<{
        scope: string;
        label: string;
        left: number;
        right: number;
        innerWidth: number;
      }> = [];

      if (docScrollWidth > docClientWidth + tol) {
        violations.push({
          scope: 'document',
          label: `scrollWidth (${docScrollWidth}) > clientWidth (${docClientWidth})`,
          left: 0,
          right: docScrollWidth,
          innerWidth,
        });
      }

      if (checkControls) {
        const isVisible = (el: Element): boolean => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return false;
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        };

        const isInsideHorizontalScrollBox = (el: Element): boolean => {
          let cur: Element | null = el.parentElement;
          while (cur && cur !== document.body) {
            const ox = window.getComputedStyle(cur).overflowX;
            if ((ox === 'auto' || ox === 'scroll') && cur.scrollWidth > cur.clientWidth + tol) {
              // Ensure the scrollable container itself fits inside viewport
              const cRect = cur.getBoundingClientRect();
              if (cRect.right <= innerWidth + tol && cRect.left >= -tol) {
                return true;
              }
            }
            cur = cur.parentElement;
          }
          return false;
        };

        // Check visible Studio transport/export/arrangement buttons & toolbars
        const candidateSelectors = [
          'main button',
          'main [role="button"]',
          'main input',
          'main select',
        ];
        const seen = new Set<Element>();
        for (const sel of candidateSelectors) {
          for (const el of document.querySelectorAll(sel)) {
            if (seen.has(el) || !isVisible(el)) continue;
            seen.add(el);

            // Skip elements intentionally inside a bounded horizontal scroll region (like timeline tracks)
            if (isInsideHorizontalScrollBox(el)) continue;

            const rect = el.getBoundingClientRect();
            if (rect.right > innerWidth + tol || rect.left < -tol) {
              const label =
                el.getAttribute('aria-label') ||
                el.getAttribute('title') ||
                (el.textContent || '').trim().slice(0, 48) ||
                el.tagName;
              violations.push({
                scope: 'control',
                label,
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                innerWidth,
              });
            }
          }
        }
      }

      return { innerWidth, docScrollWidth, docClientWidth, violations };
    },
    { tol: tolerancePx, checkControls: checkStudioControls }
  );

  if (report.violations.length > 0) {
    throw new Error(
      `Horizontal overflow detected (innerWidth=${report.innerWidth}, scrollWidth=${report.docScrollWidth}, clientWidth=${report.docClientWidth}):\n${JSON.stringify(report.violations, null, 2)}`
    );
  }
}

/**
 * Install deterministic Web Audio synthetic microphone (`getUserMedia`, `enumerateDevices`,
 * and optional `AudioContext.outputLatency` / `baseLatency` overrides) via `page.addInitScript`.
 */
export async function installSyntheticMic(
  page: Page,
  options: SyntheticMicOptions = {}
): Promise<void> {
  await page.addInitScript((opts) => {
    const freqHz = typeof opts.freqHz === 'number' ? opts.freqHz : 440;
    const amplitude = typeof opts.amplitude === 'number' ? opts.amplitude : 0.25;
    const devices = Array.isArray(opts.devices) && opts.devices.length > 0
      ? opts.devices
      : [
          {
            deviceId: 'default',
            label: 'Synthetic Studio Mic (Default)',
            groupId: 'e2e-group-1',
          },
          {
            deviceId: 'e2e-usb-condenser',
            label: 'Synthetic USB Condenser Mic',
            groupId: 'e2e-group-2',
          },
        ];

    if (typeof opts.outputLatency === 'number') {
      try {
        Object.defineProperty(AudioContext.prototype, 'outputLatency', {
          configurable: true,
          get: () => opts.outputLatency,
        });
      } catch {
        // ignore if non-configurable
      }
    }

    if (typeof opts.baseLatency === 'number') {
      try {
        Object.defineProperty(AudioContext.prototype, 'baseLatency', {
          configurable: true,
          get: () => opts.baseLatency,
        });
      } catch {
        // ignore if non-configurable
      }
    }

    const mediaDevices = navigator.mediaDevices || ({} as MediaDevices);
    if (!navigator.mediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: mediaDevices,
      });
    }

    mediaDevices.enumerateDevices = async () => {
      return devices.map((d) => ({
        deviceId: d.deviceId,
        groupId: d.groupId || 'e2e-group',
        kind: 'audioinput' as MediaDeviceKind,
        label: d.label,
        toJSON() {
          return {
            deviceId: d.deviceId,
            groupId: d.groupId || 'e2e-group',
            kind: 'audioinput',
            label: d.label,
          };
        },
      }));
    };

    mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      if (constraints && constraints.audio === false) {
        throw new DOMException('Audio constraint disabled', 'NotFoundError');
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freqHz;

      const gain = ctx.createGain();
      gain.gain.value = amplitude;

      const dest = ctx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      osc.start();

      const stream = dest.stream;
      const originalStopFns = stream.getTracks().map((t) => t.stop.bind(t));
      stream.getTracks().forEach((track, idx) => {
        track.stop = () => {
          try {
            osc.stop();
          } catch {
            // ignore
          }
          try {
            ctx.close().catch(() => {});
          } catch {
            // ignore
          }
          originalStopFns[idx]?.();
        };
      });

      return stream;
    };
  }, options);
}
