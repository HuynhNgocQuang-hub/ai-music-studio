import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  CheckCircle2,
  Cloud,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Lock,
  LogIn,
  LogOut,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useProjectSession } from '@/components/providers/ProjectProvider';
import {
  ApiError,
  changeAccountPassword,
  checkHealth,
  clearBackendCache,
  DEFAULT_LLM_SETTINGS,
  exportAccountData,
  loadStudioSettings,
  saveStudioSettings,
  testLlmConnection,
  triggerBlobDownload,
  uploadSoundFont,
} from '@/lib/api/client';
import { getStorageUsageBytes } from '@/lib/storage/indexeddb';
import type { HealthResponse, LLMProvider, LlmTestResponse, StudioLLMSettings } from '@/types/project';

export default function SettingsPage() {
  const { authenticated, user, quota, cloud, setAuthModalOpen, logout, refreshAuth } = useAuth();
  const { clearLocalDrafts } = useProjectSession();
  const [settings, setSettings] = useState<StudioLLMSettings>(DEFAULT_LLM_SETTINGS);
  const [showGemini, setShowGemini] = useState(false);
  const [showOpenai, setShowOpenai] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [sf2Busy, setSf2Busy] = useState(false);
  const sf2InputRef = useRef<HTMLInputElement | null>(null);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [testingLlm, setTestingLlm] = useState(false);
  const [llmTestResult, setLlmTestResult] = useState<LlmTestResponse | null>(null);
  const [storageInfo, setStorageInfo] = useState({ draftsCount: 0, totalBytes: 0 });

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const unmountedRef = useRef(false);
  const healthSeqRef = useRef(0);
  const storageSeqRef = useRef(0);
  const savedToastTimerRef = useRef<number | null>(null);
  const cacheNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      healthSeqRef.current += 1;
      storageSeqRef.current += 1;
      if (savedToastTimerRef.current !== null) {
        window.clearTimeout(savedToastTimerRef.current);
        savedToastTimerRef.current = null;
      }
      if (cacheNoticeTimerRef.current !== null) {
        window.clearTimeout(cacheNoticeTimerRef.current);
        cacheNoticeTimerRef.current = null;
      }
    };
  }, []);

  const refreshHealth = useCallback(async () => {
    const seq = ++healthSeqRef.current;
    setCheckingHealth(true);
    setHealthError(null);
    try {
      const res = await checkHealth();
      if (unmountedRef.current || seq !== healthSeqRef.current) return;
      setHealth(res);
    } catch {
      if (unmountedRef.current || seq !== healthSeqRef.current) return;
      setHealth(null);
      setHealthError('Không thể kết nối Backend Spring Boot tại URL đã cấu hình.');
    } finally {
      if (!unmountedRef.current && seq === healthSeqRef.current) {
        setCheckingHealth(false);
      }
    }
  }, []);

  const refreshStorage = useCallback(async () => {
    const seq = ++storageSeqRef.current;
    try {
      const usage = await getStorageUsageBytes();
      if (unmountedRef.current || seq !== storageSeqRef.current) return;
      setStorageInfo(usage);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    setSettings(loadStudioSettings());
    void refreshHealth();
    void refreshStorage();
  }, [refreshHealth, refreshStorage]);

  const isOauthUser = Boolean(authenticated && user.role?.toLowerCase().startsWith('oauth'));
  const cloudInfo = { ...cloud, ...health?.cloud };
  const oauthProviders = cloudInfo.oauth_providers_configured;

  useEffect(() => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPwFeedback(null);
    setExportFeedback(null);
  }, [authenticated, user.user_id]);

  const showCacheNotice = useCallback((msg: string) => {
    if (unmountedRef.current) return;
    setCacheNotice(msg);
    if (cacheNoticeTimerRef.current !== null) {
      window.clearTimeout(cacheNoticeTimerRef.current);
    }
    cacheNoticeTimerRef.current = window.setTimeout(() => {
      cacheNoticeTimerRef.current = null;
      if (!unmountedRef.current) setCacheNotice(null);
    }, 3000);
  }, []);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    saveStudioSettings(settings);
    setSavedToast(true);
    if (savedToastTimerRef.current !== null) {
      window.clearTimeout(savedToastTimerRef.current);
    }
    savedToastTimerRef.current = window.setTimeout(() => {
      savedToastTimerRef.current = null;
      if (!unmountedRef.current) setSavedToast(false);
    }, 2500);
    void refreshHealth();
    void refreshAuth();
  };

  const handleClearCache = async () => {
    setCacheNotice(null);
    try {
      await clearLocalDrafts();
    } catch {
      showCacheNotice('Không thể xóa toàn bộ cache IndexedDB.');
      return;
    }
    if (unmountedRef.current) return;
    let backendCleared = false;
    try {
      await clearBackendCache();
      backendCleared = true;
    } catch {
      // Backend may be offline; IndexedDB drafts are cleared
    }
    if (unmountedRef.current) return;
    await refreshStorage().catch(() => {});
    showCacheNotice(
      backendCleared
        ? 'Đã dọn cache IndexedDB và Backend Spring Boot.'
        : 'Đã dọn cache IndexedDB (Backend offline).'
    );
  };

  const handleTestLlm = async () => {
    if (testingLlm) return;
    saveStudioSettings(settings);
    setTestingLlm(true);
    setLlmTestResult(null);
    try {
      const res = await testLlmConnection();
      if (unmountedRef.current) return;
      setLlmTestResult(res);
      void refreshHealth();
    } catch (err) {
      if (!unmountedRef.current) {
        setLlmTestResult({
          ok: false,
          provider: settings.defaultProvider,
          message: err instanceof Error ? err.message : 'Không thể kết nối Backend để kiểm tra API Key.',
        });
      }
    } finally {
      if (!unmountedRef.current) {
        setTestingLlm(false);
      }
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwFeedback(null);

    if (!authenticated) {
      setPwFeedback({
        type: 'error',
        text: 'Bạn đang ở chế độ Guest. Vui lòng đăng nhập tài khoản Cloud để đổi mật khẩu.',
      });
      return;
    }
    if (!isOauthUser && !currentPassword) {
      setPwFeedback({ type: 'error', text: 'Vui lòng nhập mật khẩu hiện tại.' });
      return;
    }
    if (newPassword.length < 6) {
      setPwFeedback({ type: 'error', text: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwFeedback({ type: 'error', text: 'Mật khẩu mới và xác nhận mật khẩu không khớp.' });
      return;
    }

    setPwBusy(true);
    try {
      const res = await changeAccountPassword(isOauthUser ? '' : currentPassword, newPassword);
      if (unmountedRef.current) return;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwFeedback({
        type: 'success',
        text: res.ok
          ? 'Đã đổi mật khẩu tài khoản Cloud thành công.'
          : `Trạng thái: ${res.status}`,
      });
    } catch (err) {
      if (!unmountedRef.current) {
        setPwFeedback({
          type: 'error',
          text:
            err instanceof ApiError
              ? err.detail
              : err instanceof Error
              ? err.message
              : 'Không thể đổi mật khẩu tài khoản Cloud.',
        });
      }
    } finally {
      if (!unmountedRef.current) {
        setPwBusy(false);
      }
    }
  };

  const handleExportAccountData = async () => {
    setExportFeedback(null);
    if (!authenticated) {
      setExportFeedback({
        type: 'error',
        text: 'Bạn đang ở chế độ Guest. Vui lòng đăng nhập tài khoản Cloud để xuất dữ liệu cá nhân.',
      });
      return;
    }

    setExportBusy(true);
    try {
      const data = await exportAccountData();
      if (unmountedRef.current) return;
      triggerBlobDownload(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
        'aimusic-account-data.json'
      );
      setExportFeedback({
        type: 'success',
        text: 'Đã xuất và tải xuống tệp aimusic-account-data.json.',
      });
    } catch (err) {
      if (!unmountedRef.current) {
        setExportFeedback({
          type: 'error',
          text:
            err instanceof ApiError
              ? err.detail
              : err instanceof Error
              ? err.message
              : 'Không thể xuất dữ liệu cá nhân.',
        });
      }
    } finally {
      if (!unmountedRef.current) {
        setExportBusy(false);
      }
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-white">Cài đặt &amp; Hệ thống</h1>
        <p className="text-xs text-slate-400">
          Cấu hình Gemini / OpenAI API Key, phân vai Multi-Agent và kiểm tra trạng thái Spring Boot,
          Redis, FluidSynth Audio Worker.
        </p>
      </div>

      {/* Infrastructure Health Card */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#16191f] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-white">
            <Activity className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="min-w-0">Trạng thái Hạ tầng Local (Docker + Spring Boot)</span>
          </h2>
          <button
            type="button"
            disabled={checkingHealth}
            onClick={() => void refreshHealth()}
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-white/10"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingHealth ? 'animate-spin' : ''}`} />
            <span>Kiểm tra lại</span>
          </button>
        </div>

        {healthError && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
            <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{healthError}</span>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-white/[0.08] bg-[#1b1e25] p-3.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="flex items-center gap-1.5">
                <Server className="h-3.5 w-3.5" /> Backend Spring Boot
              </span>
              {health?.status === 'ok' || health?.status === 'degraded' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400" />
              )}
            </div>
            <p className="mt-1.5 text-sm font-semibold text-white">
              {health ? `Online (${health.status})` : 'Offline'}
            </p>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#1b1e25] p-3.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="flex items-center gap-1.5">
                <Database className="h-3.5 w-3.5" /> Redis State
              </span>
              {health?.redis?.connected ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <Activity className="h-4 w-4 text-amber-400" />
              )}
            </div>
            <p className="mt-1.5 text-sm font-semibold text-white">
              {health?.redis?.connected
                ? `Connected (${health.redis.used_memory_human || health.redis.backend || 'OK'})`
                : health
                ? `Fallback (${health.redis?.backend || 'In-Memory'})`
                : 'Unknown'}
            </p>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#1b1e25] p-3.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5" /> FluidSynth / DSP
              </span>
              {health?.engines?.fluidsynth_available ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <Activity className="h-4 w-4 text-amber-400" />
              )}
            </div>
            <p className="mt-1.5 text-sm font-semibold text-white">
              {health?.engines?.custom_soundfont_active
                ? 'Custom .sf2 Active'
                : health?.engines?.fluidsynth_available
                ? health.engines.soundfont_available
                  ? 'FluidSynth + SoundFont Ready'
                  : 'FluidSynth (No SoundFont)'
                : health
                ? `Synth Fallback (${health.engines?.ffmpeg_available ? 'FFmpeg OK' : 'Pure DSP'})`
                : 'Unknown'}
            </p>
            <input
              ref={sf2InputRef}
              id="settings-sf2-upload"
              type="file"
              accept=".sf2"
              aria-label="Tải file SoundFont (.sf2)"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setSf2Busy(true);
                void uploadSoundFont(file)
                  .then((res) => {
                    if (unmountedRef.current) return;
                    showCacheNotice(`Đã nạp SoundFont ${res.filename} (${Math.round(res.size_bytes / 1024)} KB).`);
                    void refreshHealth();
                  })
                  .catch((err) => {
                    if (unmountedRef.current) return;
                    showCacheNotice(err instanceof Error ? err.message : 'Lỗi tải file .sf2.');
                  })
                  .finally(() => {
                    if (!unmountedRef.current) setSf2Busy(false);
                  });
              }}
            />
            <button
              type="button"
              disabled={sf2Busy}
              onClick={() => sf2InputRef.current?.click()}
              className="mt-2 inline-flex items-center gap-1 rounded border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
            >
              <Upload className="h-2.5 w-2.5" />
              <span>{sf2Busy ? 'Đang nạp...' : 'Nạp SoundFont (.sf2)'}</span>
            </button>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#1b1e25] p-3.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="flex items-center gap-1.5">
                <KeyRound className="h-3.5 w-3.5" /> LLM AI Provider
              </span>
              {health?.llm_providers?.gemini_configured || health?.llm_providers?.openai_configured ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <Activity className="h-4 w-4 text-amber-400" />
              )}
            </div>
            <p className="mt-1.5 text-sm font-semibold text-white">
              {health?.llm_providers?.gemini_configured
                ? 'Gemini Key Ready'
                : health?.llm_providers?.openai_configured
                ? 'OpenAI Key Ready'
                : 'Mock Fallback Mode'}
            </p>
          </div>
        </div>

        {/* Phase 8 Cloud, Account & Quota Panel */}
        <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#1b1e25] p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <UserCheck className={`h-3.5 w-3.5 ${authenticated ? 'text-emerald-400' : 'text-slate-400'}`} />
                Tài khoản:{' '}
                <strong className="text-white">
                  {authenticated ? `${user.display_name} (${user.email})` : 'Guest Mode (Dùng ngay)'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Cloud className="h-3.5 w-3.5 text-amber-400" />
                Cloud DB:{' '}
                <strong className="text-white">
                  {cloudInfo.postgres_connected
                    ? 'PostgreSQL Online'
                    : cloudInfo.database_backend || 'H2 Local Fallback'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
                Object Storage:{' '}
                <strong className="text-white">
                  {cloudInfo.object_storage_connected
                    ? `MinIO S3 (${cloudInfo.bucket || 'aimusic-cloud'})`
                    : cloudInfo.object_storage_backend || 'Local S3 Fallback'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                Presigned URLs:{' '}
                <strong className={cloudInfo.presigned_urls_supported ? 'text-emerald-300' : 'text-slate-300'}>
                  {cloudInfo.presigned_urls_supported ? 'Supported' : 'Fallback'}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1.5">
                OAuth2:{' '}
                <strong className="text-white">
                  Google {oauthProviders?.google ? 'Env' : 'Sandbox'} / GitHub{' '}
                  {oauthProviders?.github ? 'Env' : 'Sandbox'}
                </strong>
              </span>
              {cloudInfo.phase && (
                <span className="inline-flex items-center rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                  Phase {cloudInfo.phase}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {authenticated ? (
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20"
                >
                  <LogOut className="h-3 w-3" /> Đăng xuất
                </button>
              ) : (
                <Link
                  to="/login?redirect=%2Fsettings"
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20"
                >
                  <LogIn className="h-3 w-3" /> Trang Đăng nhập
                </Link>
              )}
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-bold text-slate-100 transition hover:bg-white/10"
              >
                Quản lý Tài khoản Cloud &amp; Quota
              </button>
            </div>
          </div>

          {quota && (
            <div className="grid gap-3 border-t border-white/[0.06] pt-3 sm:grid-cols-3">
              {(
                [
                  {
                    label: 'AI Jobs hôm nay',
                    valueText: `${quota.generate_used} / ${quota.generate_limit}`,
                    textClass: 'text-emerald-300',
                    barClass: 'bg-emerald-400',
                    pct: Math.min(100, Math.max(0, (quota.generate_used / Math.max(1, quota.generate_limit)) * 100)),
                  },
                  {
                    label: 'Export & Publish',
                    valueText: `${quota.export_used} / ${quota.export_limit}`,
                    textClass: 'text-sky-300',
                    barClass: 'bg-sky-400',
                    pct: Math.min(100, Math.max(0, (quota.export_used / Math.max(1, quota.export_limit)) * 100)),
                  },
                  {
                    label: 'Cloud Object Storage',
                    valueText: `${(quota.storage_used_bytes / (1024 * 1024)).toFixed(2)} / ${Math.round(
                      quota.storage_limit_bytes / (1024 * 1024)
                    )} MB`,
                    textClass: 'text-amber-300',
                    barClass: 'bg-amber-400',
                    pct: Math.min(
                      100,
                      Math.max(0, (quota.storage_used_bytes / Math.max(1, quota.storage_limit_bytes)) * 100)
                    ),
                  },
                ] as const
              ).map((item) => (
                <div key={item.label}>
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span>{item.label}</span>
                    <span className={`font-mono font-bold ${item.textClass}`}>{item.valueText}</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={item.label}
                    aria-valuenow={Math.round(item.pct)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 overflow-hidden rounded-full bg-white/10"
                  >
                    <div className={`h-full transition-all ${item.barClass}`} style={{ width: `${item.pct}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Account Security & Privacy (Phase 11D) */}
      <section className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#16191f] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Account Security &amp; Privacy</span>
          </h2>
          <span
            className={`max-w-full truncate rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
              authenticated
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
            }`}
          >
            {authenticated ? `Cloud Account (${user.email})` : 'Guest Mode — Chưa đăng nhập'}
          </span>
        </div>

        {!authenticated && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
            <span>
              Chức năng đổi mật khẩu Cloud và xuất dữ liệu cá nhân chỉ khả dụng sau khi đăng nhập tài khoản Cloud.
            </span>
            <Link
              to="/login?redirect=%2Fsettings"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
            >
              <LogIn className="h-3 w-3" /> Đăng nhập ngay
            </Link>
          </div>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <form
            onSubmit={(e) => void handleChangePassword(e)}
            className="space-y-3 rounded-xl border border-white/[0.08] bg-[#1b1e25] p-4"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Lock className="h-3.5 w-3.5 text-amber-400" />
              <span>{isOauthUser ? 'Đặt mật khẩu tài khoản Cloud (OAuth)' : 'Đổi mật khẩu tài khoản Cloud'}</span>
            </div>

            {isOauthUser ? (
              <p className="rounded-lg border border-sky-400/25 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                Tài khoản OAuth không yêu cầu mật khẩu hiện tại khi đặt mật khẩu mới.
              </p>
            ) : (
              <div>
                <label htmlFor="settings-current-password" className="mb-1 block text-[11px] text-slate-300">
                  Mật khẩu hiện tại
                </label>
                <input
                  id="settings-current-password"
                  name="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  disabled={!authenticated || pwBusy}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Nhập mật khẩu hiện tại"
                  className="w-full rounded-lg border border-white/10 bg-[#0b0d11] px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
            )}

            <div>
              <label htmlFor="settings-new-password" className="mb-1 block text-[11px] text-slate-300">
                Mật khẩu mới (&ge; 6 ký tự)
              </label>
              <input
                id="settings-new-password"
                name="newPassword"
                type="password"
                minLength={6}
                autoComplete="new-password"
                disabled={!authenticated || pwBusy}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Ít nhất 6 ký tự"
                className="w-full rounded-lg border border-white/10 bg-[#0b0d11] px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>

            <div>
              <label htmlFor="settings-confirm-password" className="mb-1 block text-[11px] text-slate-300">
                Xác nhận mật khẩu mới
              </label>
              <input
                id="settings-confirm-password"
                name="confirmPassword"
                type="password"
                minLength={6}
                autoComplete="new-password"
                disabled={!authenticated || pwBusy}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Nhập lại mật khẩu mới"
                className="w-full rounded-lg border border-white/10 bg-[#0b0d11] px-3 py-2 text-xs text-white focus:border-amber-400 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              />
            </div>

            {pwFeedback && (
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px] ${
                  pwFeedback.type === 'success'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {pwFeedback.type === 'success' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                )}
                <span>{pwFeedback.text}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!authenticated || pwBusy}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>{pwBusy ? 'Đang cập nhật...' : 'Cập nhật mật khẩu'}</span>
            </button>
          </form>

          <div className="flex flex-col justify-between space-y-3 rounded-xl border border-white/[0.08] bg-[#1b1e25] p-4">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Download className="h-3.5 w-3.5 text-sky-400" />
                <span>Xuất dữ liệu cá nhân (JSON Export)</span>
              </div>
              <p className="text-xs leading-relaxed text-slate-400">
                Tải xuống bản sao toàn bộ dữ liệu tài khoản Cloud của bạn (hồ sơ producer, danh sách project,
                bản phát hành và thống kê sử dụng) dưới định dạng JSON chuẩn (<code className="text-slate-300">aimusic-account-data.json</code>).
              </p>
              {!authenticated && (
                <p className="text-[11px] text-amber-300/90">
                  Cần đăng nhập tài khoản Cloud để kích hoạt xuất dữ liệu.
                </p>
              )}
            </div>

            <div className="space-y-2.5">
              {exportFeedback && (
                <div
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px] ${
                    exportFeedback.type === 'success'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  }`}
                >
                  {exportFeedback.type === 'success' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  )}
                  <span>{exportFeedback.text}</span>
                </div>
              )}

              <button
                type="button"
                disabled={!authenticated || exportBusy}
                onClick={() => void handleExportAccountData()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{exportBusy ? 'Đang xuất dữ liệu...' : 'Xuất dữ liệu cá nhân (JSON Export)'}</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Dual LLM API Key Form */}
      <form
        onSubmit={handleSave}
        autoComplete="off"
        className="space-y-5 rounded-2xl border border-white/[0.08] bg-[#16191f] p-5"
      >
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <KeyRound className="h-4 w-4 text-amber-400" />
          <span>Dual LLM API Keys &amp; Phân vai Multi-Agent</span>
        </h2>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="settings-backend-url"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Backend Spring Boot URL
            </label>
            <input
              id="settings-backend-url"
              name="backendUrl"
              type="url"
              autoComplete="url"
              value={settings.backendUrl}
              onChange={(e) => setSettings((s) => ({ ...s, backendUrl: e.target.value }))}
              placeholder="http://localhost:8000"
              className="w-full rounded-xl border border-white/10 bg-[#0b0d11] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="settings-default-provider"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Provider Mặc định (khi không truyền Key dùng Mock)
            </label>
            <select
              id="settings-default-provider"
              name="defaultProvider"
              value={settings.defaultProvider}
              onChange={(e) =>
                setSettings((s) => ({ ...s, defaultProvider: e.target.value as LLMProvider }))
              }
              className="w-full rounded-xl border border-white/10 bg-[#0b0d11] px-3 py-2 text-sm text-white focus:border-amber-400 focus:outline-none"
            >
              <option value="gemini">Google Gemini API</option>
              <option value="openai">OpenAI API</option>
              <option value="mock">Mock Provider (Offline / Test)</option>
            </select>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="settings-gemini-key"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              Gemini API Key (Google AI Studio)
            </label>
            <div className="relative">
              <input
                id="settings-gemini-key"
                name="geminiApiKey"
                type={showGemini ? 'text' : 'password'}
                autoComplete="off"
                value={settings.geminiApiKey}
                onChange={(e) => setSettings((s) => ({ ...s, geminiApiKey: e.target.value }))}
                placeholder="AQ... hoặc AIza..."
                className="w-full rounded-xl border border-white/10 bg-[#0b0d11] py-2 pl-3 pr-10 text-sm text-white focus:border-amber-400 focus:outline-none"
              />
              <button
                type="button"
                aria-label={showGemini ? 'Ẩn Gemini API Key' : 'Hiện Gemini API Key'}
                onClick={() => setShowGemini((v) => !v)}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-white"
              >
                {showGemini ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="settings-openai-key"
              className="mb-1.5 block text-xs font-medium text-slate-300"
            >
              OpenAI API Key (OpenAI Platform)
            </label>
            <div className="relative">
              <input
                id="settings-openai-key"
                name="openaiApiKey"
                type={showOpenai ? 'text' : 'password'}
                autoComplete="off"
                value={settings.openaiApiKey}
                onChange={(e) => setSettings((s) => ({ ...s, openaiApiKey: e.target.value }))}
                placeholder="sk-..."
                className="w-full rounded-xl border border-white/10 bg-[#0b0d11] py-2 pl-3 pr-10 text-sm text-white focus:border-amber-400 focus:outline-none"
              />
              <button
                type="button"
                aria-label={showOpenai ? 'Ẩn OpenAI API Key' : 'Hiện OpenAI API Key'}
                onClick={() => setShowOpenai((v) => !v)}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-white"
              >
                {showOpenai ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>

        {/* Agent Role Assignment */}
        <div>
          <p className="mb-2 text-xs font-semibold text-slate-400">Phân vai cho từng Agent</p>
          <div className="grid gap-3 sm:grid-cols-5">
            {(
              [
                ['composer', 'Composer'],
                ['arranger', 'Arranger'],
                ['lyricist', 'Lyricist'],
                ['coach', 'AI Coach'],
                ['qa', 'QA Reviewer'],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="rounded-xl border border-white/[0.08] bg-[#1b1e25] p-2.5">
                <label
                  htmlFor={`agent-provider-${key}`}
                  className="mb-1 block text-[11px] font-medium text-slate-300"
                >
                  {label}
                </label>
                <select
                  id={`agent-provider-${key}`}
                  name={`agentProvider_${key}`}
                  value={settings.agentProviders[key]}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      agentProviders: {
                        ...s.agentProviders,
                        [key]: e.target.value as LLMProvider,
                      },
                    }))
                  }
                  className="w-full rounded-lg border border-white/10 bg-[#0b0d11] px-2 py-1 text-xs text-white"
                >
                  <option value="gemini">Gemini</option>
                  <option value="openai">OpenAI</option>
                  <option value="mock">Mock</option>
                </select>
              </div>
            ))}
          </div>
        </div>

        {llmTestResult && (
          <div
            className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
              llmTestResult.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                : llmTestResult.is_mock
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {llmTestResult.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
              )}
              <span>
                <strong>[{llmTestResult.provider.toUpperCase()}]</strong> {llmTestResult.message}
              </span>
            </div>
            {typeof llmTestResult.latency_ms === 'number' && llmTestResult.latency_ms > 0 && (
              <span className="shrink-0 font-mono text-[11px] opacity-85">
                {llmTestResult.latency_ms}ms
              </span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <HardDrive className="h-4 w-4 text-amber-400" />
            <span>
              Cache IndexedDB: {storageInfo.draftsCount} nháp (
              {(storageInfo.totalBytes / 1024).toFixed(1)} KB)
            </span>
            <button
              type="button"
              onClick={() => void handleClearCache()}
              className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-rose-300 transition hover:bg-rose-500/20"
            >
              <Trash2 className="h-3 w-3" /> Dọn Cache
            </button>
            {cacheNotice && (
              <span className={cacheNotice.startsWith('Không') || cacheNotice.startsWith('Lỗi') ? 'text-rose-400' : 'text-emerald-400'}>
                {cacheNotice}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {savedToast && (
              <span className="text-xs font-medium text-emerald-400">Đã lưu cài đặt!</span>
            )}
            <button
              type="button"
              disabled={testingLlm}
              onClick={() => void handleTestLlm()}
              className="flex items-center gap-1.5 rounded-lg border border-sky-400/40 bg-sky-500/15 px-4 py-2 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${testingLlm ? 'animate-spin' : ''}`} />
              <span>{testingLlm ? 'Đang kiểm tra...' : 'Test API Key'}</span>
            </button>
            <button
              type="submit"
              className="flex items-center gap-2 rounded-lg bg-amber-500 px-5 py-2 text-sm font-bold text-slate-950 transition hover:bg-amber-400"
            >
              <Save className="h-4 w-4" />
              <span>Lưu cấu hình</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
