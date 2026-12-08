import React, { useEffect } from 'react';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import {
  Bot,
  Cloud,
  Disc3,
  FolderKanban,
  FolderOpen,
  LogIn,
  LogOut,
  Plus,
  Radio,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import AuthModal from '@/components/auth/AuthModal';
import GlobalMiniPlayer from '@/components/layout/GlobalMiniPlayer';
import { useAuth } from '@/components/providers/AuthProvider';
import { usePlayback } from '@/components/providers/PlaybackProvider';
import AiCoachChatDrawer from '@/components/studio/AiCoachChatDrawer';
import { useProjectSession } from '@/components/providers/ProjectProvider';
import { DAW_TEMPLATES, buildProjectFromTemplate } from '@/lib/music/presets';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const { authenticated, user, quota, setAuthModalOpen, logout } = useAuth();
  const { pause: pauseMiniPlayer, isPlaying: miniPlayerPlaying } = usePlayback();
  const {
    project,
    loadProjectIntoSession,
    restorableDraft,
    dismissRestorePrompt,
    acceptRestoreDraft,
    copilotOpen,
    setCopilotOpen,
  } = useProjectSession();

  const isRoute = (pattern: string) => Boolean(matchPath(pattern, pathname));
  const isStudioRoute = isRoute('/studio') || isRoute('/studio/:id');
  const isCreateRoute = isRoute('/create');
  const isLibraryRoute = isRoute('/library');
  const isShareRoute = isRoute('/share') || isRoute('/share/:slug');
  const isCreatorsRoute = isRoute('/creators') || isRoute('/creators/:creatorId');
  const isSettingsRoute = isRoute('/settings');
  const isAuthRoute = isRoute('/login') || isRoute('/register');
  const loginRedirectTo = isAuthRoute
    ? `/login${search}`
    : `/login?redirect=${encodeURIComponent(`${pathname}${search}${hash}`)}`;

  useEffect(() => {
    if (isStudioRoute && miniPlayerPlaying) {
      pauseMiniPlayer();
    }
  }, [isStudioRoute, miniPlayerPlaying, pauseMiniPlayer]);

  useEffect(() => {
    const pageTitle =
      pathname === '/'
        ? 'Project Hub & Templates'
        : isCreateRoute
          ? 'AI Hum & Beat Generator'
          : isStudioRoute
            ? `${project.title || 'Untitled Session'} — Phòng thu DAW`
            : isLibraryRoute
              ? 'Kho Session (.aimusic)'
              : isShareRoute
                ? 'Cộng đồng Demo Showcase'
                : isCreatorsRoute
                  ? 'Bảng Producer & Theo dõi'
                  : isAuthRoute
                    ? 'Tài khoản Cloud & Quota'
                    : isSettingsRoute
                      ? 'Cài đặt Audio Engine & API'
                      : 'Không tìm thấy trang';
    document.title = `${pageTitle} | AI Music Studio`;
  }, [pathname, project.title, isCreateRoute, isStudioRoute, isLibraryRoute, isShareRoute, isCreatorsRoute, isAuthRoute, isSettingsRoute]);

  const navItems = [
    {
      label: 'Phòng thu DAW',
      href: `/studio/${encodeURIComponent(project.project_id)}`,
      active: isStudioRoute,
      icon: SlidersHorizontal,
    },
    {
      label: 'Dự án & Mẫu (Templates)',
      href: '/',
      active: pathname === '/',
      icon: FolderKanban,
    },
    {
      label: 'AI Hum-to-Music Wizard',
      href: '/create',
      active: isCreateRoute,
      icon: Sparkles,
    },
    {
      label: 'Kho Session (.aimusic)',
      href: '/library',
      active: isLibraryRoute,
      icon: FolderOpen,
    },
    {
      label: 'Cộng đồng Demo Showcase',
      href: '/share',
      active: isShareRoute,
      icon: Radio,
    },
    {
      label: 'Bảng Producer & Theo dõi',
      href: '/creators',
      active: isCreatorsRoute,
      icon: Users,
    },
    {
      label: 'Audio Engine & API',
      href: '/settings',
      active: isSettingsRoute,
      icon: Settings,
    },
  ];

  const handleRestoreDraft = () => {
    if (!restorableDraft) return;
    const id = restorableDraft.project_id;
    acceptRestoreDraft(restorableDraft);
    navigate(`/studio/${encodeURIComponent(id)}`);
  };

  const handleCreateBlankProject = () => {
    const blankTpl = DAW_TEMPLATES[DAW_TEMPLATES.length - 1];
    const next = buildProjectFromTemplate(blankTpl);
    loadProjectIntoSession(next, { dirty: false });
    navigate(`/studio/${encodeURIComponent(next.project_id)}`);
  };

  return (
    <div className="flex h-dvh overflow-hidden bg-[#111317] text-[#e6e9ef]">
      {/* Slim Pro DAW Hardware Activity Rail (Desktop & Tablet sm+) */}
      <aside className="hidden w-13 shrink-0 flex-col items-center justify-between border-r border-white/10 bg-[#16191f] py-2.5 sm:flex">
        <div className="flex w-full flex-col items-center gap-2">
          <Link
            to="/"
            title="AI Music DAW Workstation"
            className="flex h-9 w-9 items-center justify-center rounded-md bg-gradient-to-br from-amber-500 to-orange-600 text-slate-950 shadow-sm"
          >
            <Disc3 className="h-5 w-5" />
          </Link>

          <div className="my-1 h-px w-7 bg-white/10" />

          <nav aria-label="Điều hướng DAW" className="flex w-full flex-col items-center gap-1.5 px-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  to={item.href}
                  title={item.label}
                  aria-label={item.label}
                  aria-current={item.active ? 'page' : undefined}
                  className={`flex h-9 w-9 items-center justify-center rounded-md border transition ${item.active
                    ? 'border-amber-400/50 bg-amber-500/20 text-amber-300'
                    : 'border-transparent text-slate-400 hover:bg-white/[0.07] hover:text-slate-100'
                    }`}
                >
                  <Icon className="h-4.5 w-4.5" />
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex flex-col items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            title={
              authenticated
                ? `${user.display_name} (${quota ? `${quota.generate_used}/${quota.generate_limit} jobs` : 'Cloud'})`
                : 'Đăng nhập Cloud SaaS / Xem Quota'
            }
            aria-label="Tài khoản Cloud & Quota"
            className={`flex h-9 w-9 items-center justify-center rounded-md border transition ${authenticated
              ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-300'
              : 'border-white/10 bg-[#1d212a] text-slate-300 hover:border-amber-400/40 hover:text-amber-200'
              }`}
          >
            {authenticated ? <UserCheck className="h-4.5 w-4.5" /> : <Cloud className="h-4.5 w-4.5" />}
          </button>

          {authenticated ? (
            <button
              type="button"
              onClick={() => void logout()}
              title="Đăng xuất tài khoản Cloud"
              aria-label="Đăng xuất tài khoản Cloud"
              className="flex h-9 w-9 items-center justify-center rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-300 transition hover:border-rose-400/60 hover:bg-rose-500/20 hover:text-rose-200"
            >
              <LogOut className="h-4.5 w-4.5" />
            </button>
          ) : (
            <Link
              to={loginRedirectTo}
              title="Đăng nhập / Đăng ký Cloud"
              aria-label="Đăng nhập / Đăng ký Cloud"
              className={`flex h-9 w-9 items-center justify-center rounded-md border transition ${isAuthRoute
                ? 'border-amber-400/60 bg-amber-500/20 text-amber-300'
                : 'border-white/10 bg-[#1d212a] text-slate-300 hover:border-amber-400/40 hover:text-amber-200'
                }`}
            >
              <LogIn className="h-4.5 w-4.5" />
            </Link>
          )}

          <button
            type="button"
            onClick={() => setCopilotOpen((o) => !o)}
            title="Bật/Tắt AI Music Copilot"
            aria-label="Bật/Tắt AI Music Copilot"
            className={`flex h-9 w-9 items-center justify-center rounded-md border transition ${copilotOpen
              ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
              : 'border-white/10 bg-[#1d212a] text-slate-300 hover:border-sky-400/40 hover:text-sky-200'
              }`}
          >
            <Bot className="h-4.5 w-4.5" />
          </button>

          <button
            type="button"
            onClick={handleCreateBlankProject}
            title="Tạo Project DAW mới ngay"
            aria-label="Tạo Project DAW mới ngay"
            className="flex h-9 w-9 items-center justify-center rounded-md border border-white/15 bg-[#232730] text-slate-200 transition hover:border-amber-400/60 hover:text-amber-300"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </aside>

      {/* Main DAW / Launcher Container */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#111317]">
        {/* Minimal Launcher Top Bar (Hidden inside /studio so DAW owns 100% of screen height) */}
        {!isStudioRoute && (
          <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#16191f] px-3 sm:px-5">
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <Link
                to="/"
                aria-label="AI Music Studio Home"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-gradient-to-br from-amber-500 to-orange-600 text-slate-950 sm:hidden"
              >
                <Disc3 className="h-4 w-4" />
              </Link>
              <span className="hidden shrink-0 font-display text-xs font-bold uppercase tracking-wider text-slate-200 sm:inline">
                AI Music Workstation
              </span>
              <span className="hidden shrink-0 text-slate-600 sm:inline">/</span>
              <span className="truncate text-xs font-medium text-slate-300">
                {pathname === '/'
                  ? 'Project Hub'
                  : pathname.startsWith('/create')
                    ? 'AI Generator'
                    : pathname.startsWith('/library')
                      ? 'Session Vault'
                      : pathname.startsWith('/share')
                        ? 'Demo Showcase'
                        : pathname.startsWith('/creators')
                          ? 'Producer Profiles'
                          : pathname.startsWith('/login') || pathname.startsWith('/register')
                            ? 'Cloud Account'
                            : pathname.startsWith('/settings')
                              ? 'Settings & Engine'
                              : 'Trang 404'}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {authenticated && (
                <Link
                  to={`/creators/${encodeURIComponent(user.user_id)}`}
                  data-testid="topbar-creator-profile-link"
                  className="hidden items-center gap-1 rounded border border-white/15 bg-[#232730] px-2.5 py-1 text-xs font-semibold text-amber-200 transition hover:border-amber-400/50 hover:text-amber-100 md:inline-flex"
                >
                  <Users className="h-3.5 w-3.5" />
                  <span>Hồ sơ</span>
                </Link>
              )}
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                aria-label={authenticated ? `Tài khoản ${user.display_name}` : 'Cloud Quota'}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 text-xs font-semibold transition sm:px-2.5 ${authenticated
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  : 'border-white/15 bg-[#232730] text-slate-200 hover:border-amber-400/50 hover:text-amber-200'
                  }`}
              >
                {authenticated ? <UserCheck className="h-3.5 w-3.5" /> : <Cloud className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">
                  {authenticated
                    ? `${user.display_name}${quota ? ` (${quota.generate_used}/${quota.generate_limit})` : ''}`
                    : 'Cloud Quota'}
                </span>
              </button>
              {authenticated ? (
                <button
                  type="button"
                  onClick={() => void logout()}
                  data-testid="topbar-logout-btn"
                  aria-label="Đăng xuất"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 sm:px-2.5"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Đăng xuất</span>
                </button>
              ) : (
                <Link
                  to={loginRedirectTo}
                  data-testid="topbar-login-link"
                  aria-label="Đăng nhập"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded border border-amber-400/40 bg-amber-500/10 px-2 py-1 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 sm:px-2.5"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Đăng nhập</span>
                </Link>
              )}
              <button
                type="button"
                onClick={() => setCopilotOpen((o) => !o)}
                aria-label="AI Copilot"
                className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 text-xs font-semibold transition sm:px-3 ${copilotOpen
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                  : 'border-white/15 bg-[#232730] text-slate-200 hover:border-sky-400/50 hover:text-sky-200'
                  }`}
              >
                <Bot className="h-3.5 w-3.5" />
                <span className="sm:hidden">AI</span>
                <span className="hidden sm:inline">AI Copilot</span>
              </button>
              <button
                type="button"
                onClick={handleCreateBlankProject}
                className="hidden items-center gap-1.5 rounded border border-white/15 bg-[#232730] px-3 py-1 text-xs font-semibold text-slate-100 transition hover:border-amber-400/50 hover:text-amber-300 md:inline-flex"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Blank DAW</span>
              </button>
              <Link
                to={`/studio/${encodeURIComponent(project.project_id)}`}
                className="hidden items-center gap-1.5 rounded bg-amber-500 px-3 py-1 text-xs font-bold text-slate-950 transition hover:bg-amber-400 sm:inline-flex"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>Mở Studio</span>
              </Link>
              <Link
                to="/settings"
                aria-label="Cài đặt Audio Engine & API"
                className="inline-flex items-center justify-center rounded border border-white/15 bg-[#232730] p-1.5 text-slate-300 transition hover:border-amber-400/50 hover:text-amber-200 sm:hidden"
              >
                <Settings className="h-3.5 w-3.5" />
              </Link>
            </div>
          </header>
        )}

        {/* Crash Recovery Notice on Non-Studio Launcher */}
        {restorableDraft && !isStudioRoute && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-5 py-1.5 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
              <span>
                Bản nháp chưa đồng bộ:{' '}
                <strong className="text-white">
                  {restorableDraft.state.title || restorableDraft.project_id}
                </strong>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRestoreDraft}
                className="rounded bg-amber-500 px-2.5 py-0.5 text-[11px] font-bold text-slate-950 hover:bg-amber-400"
              >
                Khôi phục vào DAW
              </button>
              <button
                type="button"
                onClick={dismissRestorePrompt}
                aria-label="Đóng thông báo"
                className="rounded p-0.5 text-amber-300 hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <main
            className={`min-w-0 min-h-0 flex-1 ${isStudioRoute ? 'overflow-hidden p-1.5' : 'overflow-y-auto p-4 sm:p-5 md:p-6'
              }`}
          >
            {children}
          </main>
          <AiCoachChatDrawer />
        </div>
        {!isStudioRoute && <GlobalMiniPlayer />}
        {!isStudioRoute && (
          <nav
            aria-label="Điều hướng di động"
            className="grid shrink-0 grid-cols-5 border-t border-white/10 bg-[#16191f] py-1 sm:hidden"
          >
            {[
              { label: 'Hub', href: '/', active: pathname === '/', icon: FolderKanban },
              { label: 'Tạo AI', href: '/create', active: pathname.startsWith('/create'), icon: Sparkles },
              {
                label: 'Studio',
                href: `/studio/${encodeURIComponent(project.project_id)}`,
                active: isStudioRoute,
                icon: SlidersHorizontal,
              },
              { label: 'Showcase', href: '/share', active: pathname.startsWith('/share'), icon: Radio },
              { label: 'Kho', href: '/library', active: pathname.startsWith('/library'), icon: FolderOpen },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={`mobile-${item.href}`}
                  to={item.href}
                  aria-current={item.active ? 'page' : undefined}
                  className={`flex flex-col items-center justify-center gap-0.5 py-1 text-[10px] font-semibold ${item.active ? 'text-amber-300' : 'text-slate-400 hover:text-slate-200'
                    }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        )}
      </div>
      <AuthModal />
    </div>
  );
}
