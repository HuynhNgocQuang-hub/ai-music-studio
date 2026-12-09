import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Disc3,
  Download,
  ExternalLink,
  Flame,
  Headphones,
  Heart,
  Loader2,
  MessageSquare,
  Music,
  Pause,
  Play,
  Search,
  Send,
  Share2,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { usePlayback } from '@/components/providers/PlaybackProvider';
import { TrackArtwork } from '@/components/shared/TrackArtwork';
import { useProjectSession } from '@/components/providers/ProjectProvider';
import { cloneProjectAudioBlobs } from '@/lib/storage/indexeddb';
import {
  ApiError,
  deleteShareComment,
  getProject,
  getPublicShare,
  listCreators,
  listPublicReleases,
  postShareComment,
  toggleFollowCreator,
  toggleShareLike,
  triggerBlobDownload,
  unpublishProject,
} from '@/lib/api/client';
import { requestBlob } from '@/lib/api/http';
import { estimateReleaseDurationSec, getBeatsPerBar } from '@/lib/music/presets';
import type { CreatorProfile, PublishedRelease, ReleaseComment } from '@/types/project';

const SHARE_GENRES = ['', 'Pop', 'Ballad', 'Lo-fi', 'R&B', 'Hip-hop', 'EDM', 'Acoustic', 'Rock'];

function formatMmSs(sec: number, roundUpSubSecond = false): string {
  if (roundUpSubSecond && sec > 0 && sec < 1) {
    return '0:01';
  }
  const safe = Math.max(0, Math.floor(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export default function SharePage() {
  const { slug } = useParams<{ slug?: string }>();
  const navigate = useNavigate();
  const { authenticated, user } = useAuth();
  const { project, loadProjectIntoSession } = useProjectSession();
  const playback = usePlayback();

  const [release, setRelease] = useState<PublishedRelease | null>(null);
  const [comments, setComments] = useState<ReleaseComment[]>([]);
  const [gallery, setGallery] = useState<PublishedRelease[]>([]);
  const [topCreators, setTopCreators] = useState<CreatorProfile[]>([]);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [genre, setGenre] = useState('');
  const [sort, setSort] = useState<'recent' | 'trending' | 'likes' | 'plays'>('recent');
  const [feedScope, setFeedScope] = useState<'all' | 'following'>('all');
  const [page, setPage] = useState(1);
  const [totalReleases, setTotalReleases] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [pinnedTimestampSec, setPinnedTimestampSec] = useState<number | null>(null);
  const [likeBusy, setLikeBusy] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [commentBusy, setCommentBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [remixing, setRemixing] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);
  const reqSeqRef = useRef(0);
  const unmountedRef = useRef(false);
  const activeSlugRef = useRef<string | undefined>(slug);
  const copyTimerRef = useRef<number | null>(null);
  activeSlugRef.current = slug;

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      reqSeqRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [search, debouncedSearch]);

  const loadGallery = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [res, creatorsRes] = await Promise.all([
        listPublicReleases({ page, limit: 12, search: debouncedSearch, genre, sort, scope: feedScope }),
        listCreators(8).catch(() => ({ items: [], total: 0 })),
      ]);
      if (unmountedRef.current || seq !== reqSeqRef.current) return;
      setGallery(res.items || []);
      setTotalReleases(res.total || 0);
      setTotalPages(Math.max(1, res.total_pages || 1));
      setTopCreators(creatorsRes.items || []);
    } catch (err) {
      if (unmountedRef.current || seq !== reqSeqRef.current) return;
      setError(err instanceof ApiError ? err.detail : 'Không thể tải danh sách bản phát hành.');
    } finally {
      if (!unmountedRef.current && seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [page, debouncedSearch, genre, sort, feedScope]);

  useEffect(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopied(false);
    setPinnedTimestampSec(null);
    setActionError(null);

    if (slug) {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      getPublicShare(slug)
        .then((res) => {
          if (unmountedRef.current || seq !== reqSeqRef.current) return;
          setRelease(res);
          setComments(res.comments || []);
        })
        .catch((err) => {
          if (unmountedRef.current || seq !== reqSeqRef.current) return;
          setRelease(null);
          setComments([]);
          setError(err instanceof ApiError ? err.detail : 'Không tìm thấy bản nhạc được chia sẻ.');
        })
        .finally(() => {
          if (!unmountedRef.current && seq === reqSeqRef.current) {
            setLoading(false);
          }
        });
    } else {
      setRelease(null);
      setComments([]);
      void loadGallery();
    }

    return () => {
      reqSeqRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [slug, loadGallery, authenticated, user?.user_id]);

  const isCurrentRelease = Boolean(
    release && playback.activeRelease?.share_slug === release.share_slug
  );
  const isPlaying = isCurrentRelease && playback.isPlaying;
  const currentTimeSec = isCurrentRelease ? playback.currentTimeSec : 0;
  const metadataDurationSec = release ? estimateReleaseDurationSec(release) : 0;
  const durationSec =
    isCurrentRelease && Number.isFinite(playback.durationSec) && playback.durationSec > 0
      ? playback.durationSec
      : metadataDurationSec;

  const detailQueue = release
    ? gallery.some((item) => item.share_slug === release.share_slug)
      ? gallery
      : [release, ...gallery]
    : gallery;

  const togglePlay = () => {
    if (!release) return;
    playback.playRelease(release, detailQueue);
  };

  const seekAndPlayAt = (ts: number) => {
    if (!release) return;
    playback.seekReleaseAt(release, ts, detailQueue);
  };

  const handleToggleLike = async () => {
    if (!release || likeBusy) return;
    const targetSlug = release.share_slug;
    setActionError(null);
    setLikeBusy(true);
    try {
      const res = await toggleShareLike(targetSlug);
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      setRelease((prev) =>
        prev && prev.share_slug === targetSlug
          ? { ...prev, liked_by_me: res.liked, likes_count: res.likes_count }
          : prev
      );
    } catch (err) {
      if (!unmountedRef.current && activeSlugRef.current === targetSlug) {
        setActionError(err instanceof ApiError ? err.detail : 'Không thể cập nhật lượt thích.');
      }
    } finally {
      if (!unmountedRef.current) {
        setLikeBusy(false);
      }
    }
  };

  const handleToggleFollowCreator = async (targetCreatorId: string) => {
    if (!targetCreatorId || followBusy) return;
    const targetSlug = activeSlugRef.current;
    setActionError(null);
    setFollowBusy(true);
    try {
      const res = await toggleFollowCreator(targetCreatorId);
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      setRelease((prev) =>
        prev && prev.owner_id === targetCreatorId
          ? { ...prev, creator_followed: res.following }
          : prev
      );
      setTopCreators((prev) =>
        prev.map((c) =>
          c.user_id === targetCreatorId
            ? { ...c, followed_by_me: res.following, followers_count: res.followers_count }
            : c
        )
      );
    } catch (err) {
      if (!unmountedRef.current && activeSlugRef.current === targetSlug) {
        setActionError(err instanceof ApiError ? err.detail : 'Không thể cập nhật trạng thái theo dõi.');
      }
    } finally {
      if (!unmountedRef.current) {
        setFollowBusy(false);
      }
    }
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!release || !commentText.trim() || commentBusy) return;
    const targetSlug = release.share_slug;
    const stamp = pinnedTimestampSec ?? currentTimeSec;
    const beatsPerBar = getBeatsPerBar(release.time_signature);
    const estimatedBar =
      release.bpm > 0 ? Math.max(1, Math.floor((stamp * release.bpm) / (beatsPerBar * 60)) + 1) : undefined;
    setActionError(null);
    setCommentBusy(true);
    try {
      const created = await postShareComment(targetSlug, {
        timestamp_sec: Number(stamp.toFixed(2)),
        bar_number: estimatedBar,
        text: commentText.trim(),
      });
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      setComments((prev) =>
        [...prev, created].sort((a, b) => a.timestamp_sec - b.timestamp_sec)
      );
      setRelease((prev) =>
        prev && prev.share_slug === targetSlug
          ? {
              ...prev,
              comments_count: created.comments_count ?? (prev.comments_count ?? 0) + 1,
            }
          : prev
      );
      setCommentText('');
      setPinnedTimestampSec(null);
    } catch (err) {
      if (!unmountedRef.current && activeSlugRef.current === targetSlug) {
        setActionError(err instanceof ApiError ? err.detail : 'Không thể đăng bình luận.');
      }
    } finally {
      if (!unmountedRef.current) {
        setCommentBusy(false);
      }
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!release) return;
    const targetSlug = release.share_slug;
    setActionError(null);
    try {
      const res = await deleteShareComment(targetSlug, commentId);
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      setRelease((prev) =>
        prev && prev.share_slug === targetSlug ? { ...prev, comments_count: res.comments_count } : prev
      );
    } catch (err) {
      if (!unmountedRef.current && activeSlugRef.current === targetSlug) {
        setActionError(err instanceof ApiError ? err.detail : 'Không có quyền xóa bình luận này.');
      }
    }
  };

  const handleDownloadMaster = async () => {
    if (!release || downloading) return;
    const targetSlug = release.share_slug;
    const masterFmt = release.master_format;
    setActionError(null);
    setDownloading(true);
    try {
      const blob = await requestBlob(
        `/api/share/${encodeURIComponent(targetSlug)}/audio`,
        { method: 'GET' }
      );
      if (unmountedRef.current) return;
      triggerBlobDownload(blob, `${targetSlug}.${masterFmt}`);
    } catch (err) {
      if (!unmountedRef.current && activeSlugRef.current === targetSlug) {
        setActionError(err instanceof ApiError ? err.detail : 'Không thể tải xuống file Master.');
      }
    } finally {
      if (!unmountedRef.current) {
        setDownloading(false);
      }
    }
  };

  const handleCopyShareLink = async () => {
    if (typeof window === 'undefined' || !release) return;
    const targetSlug = release.share_slug;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/share/${targetSlug}`);
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (!unmountedRef.current) setCopied(false);
      }, 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRemixInStudio = async () => {
    if (!release || remixing) return;
    const targetSlug = release.share_slug;
    const snapshot = release;
    setActionError(null);
    setRemixing(true);
    try {
      const state = await getProject(snapshot.project_id);
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      const remixId = `remix_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const remixTitle = `${state.title || snapshot.title} (Remix)`;
      await cloneProjectAudioBlobs(snapshot.project_id, remixId).catch(() => {});
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      loadProjectIntoSession(
        {
          ...state,
          project_id: remixId,
          version: 1,
          title: remixTitle,
          owner_id: authenticated ? user.user_id : 'guest',
          visibility: 'private',
          share_slug: null,
          published_at: null,
          remixed_from: {
            project_id: snapshot.project_id,
            share_slug: snapshot.share_slug,
            title: snapshot.title,
            artist: snapshot.artist,
            ...(snapshot.owner_id ? { owner_id: snapshot.owner_id } : {}),
          },
          source: 'draft',
          config: { ...state.config, title: remixTitle },
        },
        { dirty: true }
      );
      navigate(`/studio/${encodeURIComponent(remixId)}`);
    } catch {
      if (!unmountedRef.current && activeSlugRef.current === targetSlug) {
        setActionError('Không thể tải project gốc để Remix. Vui lòng thử lại.');
      }
    } finally {
      if (!unmountedRef.current) {
        setRemixing(false);
      }
    }
  };

  const handleUnpublishFromShare = async () => {
    if (!release || unpublishing) return;
    const targetSlug = release.share_slug;
    const targetProjectId = release.project_id;
    setActionError(null);
    setUnpublishing(true);
    try {
      await unpublishProject(targetProjectId);
      if (unmountedRef.current || activeSlugRef.current !== targetSlug) return;
      navigate('/share', { replace: true });
    } catch (err) {
      if (!unmountedRef.current && activeSlugRef.current === targetSlug) {
        setActionError(err instanceof ApiError ? err.detail : 'Không thể thu hồi liên kết công khai.');
      }
    } finally {
      if (!unmountedRef.current) {
        setUnpublishing(false);
      }
    }
  };

  if (loading && !slug && gallery.length === 0) {
    return (
      <div className="flex min-h-[300px] items-center justify-center gap-2 text-sm text-slate-300">
        <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
        <span>Đang tải trang Demo Showcase...</span>
      </div>
    );
  }

  if (loading && slug) {
    return (
      <div className="flex min-h-[300px] items-center justify-center gap-2 text-sm text-slate-300">
        <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
        <span>Đang tải trang Demo Showcase...</span>
      </div>
    );
  }

  if (!slug) {
    return (
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-white">Cộng đồng Demo &amp; Xuất bản</h1>
            <p className="text-xs text-slate-400">
              {totalReleases} bản phối Master (MP3 / FLAC / WAV) được chia sẻ công khai.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/creators"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#1b1f27] px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
            >
              <Users className="h-3.5 w-3.5 text-amber-400" /> Bảng Producer
            </Link>
            <Link
              to={project.project_id ? `/studio/${encodeURIComponent(project.project_id)}` : '/studio'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400"
            >
              <Sparkles className="h-3.5 w-3.5" /> Mở Studio xuất bản bài
            </Link>
          </div>
        </div>

        {/* Feed Scope, Search, Genre & Sort Bar */}
        <div className="space-y-2.5 rounded-xl border border-white/10 bg-[#16191f] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setFeedScope('all');
                  setPage(1);
                }}
                data-testid="share-scope-all"
                className={`rounded-lg px-3 py-1 text-xs font-semibold transition ${
                  feedScope === 'all'
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-[#0d1015] text-slate-300 hover:bg-white/10'
                }`}
              >
                Khám phá tất cả
              </button>
              <button
                type="button"
                onClick={() => {
                  setFeedScope('following');
                  setPage(1);
                }}
                data-testid="share-scope-following"
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-semibold transition ${
                  feedScope === 'following'
                    ? 'bg-emerald-500 text-slate-950'
                    : 'bg-[#0d1015] text-slate-300 hover:bg-white/10'
                }`}
              >
                <Users className="h-3.5 w-3.5" /> Đang theo dõi
              </button>
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="share-sort-filter" className="text-[11px] font-medium text-slate-300">
                <span className="inline-flex items-center gap-1">
                  <Flame className="h-3.5 w-3.5 text-amber-400" /> Sắp xếp:
                </span>
              </label>
              <select
                id="share-sort-filter"
                name="shareSort"
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value as 'recent' | 'trending' | 'likes' | 'plays');
                  setPage(1);
                }}
                className="rounded-lg border border-white/10 bg-[#0d1015] px-2.5 py-1 text-xs text-white"
              >
                <option value="recent">Mới nhất</option>
                <option value="trending">Xu hướng (Trending)</option>
                <option value="likes">Nhiều Thích nhất</option>
                <option value="plays">Nghe nhiều nhất</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[200px] flex-1">
              <label htmlFor="share-search-input" className="sr-only">
                Tìm demo công khai
              </label>
              <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                id="share-search-input"
                name="shareSearch"
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                }}
                placeholder="Tìm theo tên bài hát hoặc nghệ sĩ..."
                className="w-full rounded-lg border border-white/10 bg-[#0d1015] py-1.5 pl-9 pr-3 text-xs text-white placeholder-slate-400 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <label htmlFor="share-genre-filter" className="sr-only">
              Lọc thể loại
            </label>
            <select
              id="share-genre-filter"
              name="shareGenre"
              value={genre}
              onChange={(e) => {
                setGenre(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-white/10 bg-[#0d1015] px-3 py-1.5 text-xs text-white"
            >
              {SHARE_GENRES.map((g) => (
                <option key={g || 'all'} value={g}>
                  {g ? `Genre: ${g}` : 'Tất cả thể loại'}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Top Producers Spotlight Strip */}
        {topCreators.length > 0 && feedScope === 'all' && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <span className="shrink-0 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Producer nổi bật:
            </span>
            {topCreators.map((c) => (
              <Link
                key={c.user_id}
                to={`/creators/${encodeURIComponent(c.user_id)}`}
                className="inline-flex shrink-0 items-center gap-2 rounded-full border border-white/10 bg-[#16191f] px-3 py-1 text-xs text-slate-200 transition hover:border-amber-400/50 hover:text-amber-300"
              >
                <span className="font-semibold">{c.display_name}</span>
                <span className="font-mono text-[10px] text-slate-400">
                  {c.followers_count} follow · {c.total_likes} thích
                </span>
              </Link>
            ))}
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        )}

        {gallery.length === 0 && !loading ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/10 bg-[#16191f] py-16 text-center">
            <Disc3 className="h-10 w-10 text-slate-500" />
            <p className="mt-3 text-sm font-semibold text-white">
              {feedScope === 'following'
                ? 'Chưa có bài mới từ Producer bạn theo dõi'
                : search || genre
                ? 'Không có bản demo phù hợp bộ lọc'
                : 'Chưa có bản demo công khai nào'}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {feedScope === 'following'
                ? 'Hãy bấm Theo dõi một Producer trên Showcase hoặc Bảng Producer để xem Feed tại đây.'
                : search || genre
                ? 'Hãy thử từ khóa khác hoặc đặt lại bộ lọc.'
                : 'Mở Studio và bấm nút Publish để tạo link chia sẻ đầu tiên!'}
            </p>
          </div>
        ) : (
          <>
            {loading && (
              <div className="flex items-center gap-2 text-xs text-amber-300">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Đang cập nhật danh sách...</span>
              </div>
            )}
            <div className={`grid gap-4 sm:grid-cols-2 lg:grid-cols-3 transition-opacity ${loading ? 'opacity-65' : 'opacity-100'}`}>
              {gallery.map((item) => {
                const isCardActive = playback.activeRelease?.share_slug === item.share_slug;
                const isCardPlaying = isCardActive && playback.isPlaying;
                return (
                <article
                  key={item.share_slug}
                  className={`group flex min-w-0 flex-col justify-between rounded-2xl border bg-[#16191f] p-4 transition ${
                    isCardPlaying
                      ? 'border-amber-400/75 shadow-[0_0_20px_rgba(245,158,11,0.12)]'
                      : 'border-white/10 hover:border-amber-400/50'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <Link
                      to={`/share/${encodeURIComponent(item.share_slug)}`}
                      aria-label={`Nghe ${item.title}`}
                      className="shrink-0"
                    >
                      <TrackArtwork
                        title={item.title}
                        genre={item.genre}
                        seed={item.share_slug}
                        size="md"
                        isPlaying={isCardPlaying}
                      />
                    </Link>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                            {item.master_format} • {item.lufs_target} LUFS
                          </span>
                          {authenticated && item.owner_id === user.user_id && (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              Của bạn
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-400">{item.plays_count} lượt nghe</span>
                      </div>
                      <h2 className="mt-0.5 text-sm font-bold text-white">
                        <Link
                          to={`/share/${encodeURIComponent(item.share_slug)}`}
                          className="inline-flex min-h-[24px] max-w-full items-center truncate hover:text-amber-300"
                        >
                          {item.title}
                        </Link>
                      </h2>
                      <div className="text-xs">
                        {item.owner_id ? (
                          <Link
                            to={`/creators/${encodeURIComponent(item.owner_id)}`}
                            className="inline-flex min-h-[24px] max-w-full items-center truncate text-slate-300 hover:text-amber-300 hover:underline"
                          >
                            {item.artist}
                          </Link>
                        ) : (
                          <span className="inline-flex min-h-[24px] items-center text-slate-400">{item.artist}</span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-400 tabular-nums">
                        <span className="truncate">
                          {item.genre} • {Math.round(item.bpm)} BPM • {item.key} {item.scale}
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="inline-flex items-center gap-0.5 text-rose-300">
                            <Heart className="h-3 w-3" /> {item.likes_count ?? 0}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-sky-300">
                            <MessageSquare className="h-3 w-3" /> {item.comments_count ?? 0}
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                    <button
                      type="button"
                      data-testid={`share-card-play-${item.share_slug}`}
                      onClick={() => playback.playRelease(item, gallery)}
                      className={`inline-flex min-h-[28px] items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-bold transition ${
                        isCardPlaying
                          ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                          : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                      }`}
                    >
                      {isCardPlaying ? (
                        <>
                          <Pause className="h-3.5 w-3.5 fill-current" />
                          <span>Tạm dừng</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5 fill-current" />
                          <span>{isCardActive ? 'Phát tiếp' : 'Phát ngay'}</span>
                        </>
                      )}
                    </button>
                    <Link
                      to={`/share/${encodeURIComponent(item.share_slug)}`}
                      className="inline-flex min-h-[28px] items-center gap-1 text-xs font-medium text-sky-300 hover:text-sky-200"
                    >
                      <span>Chi tiết &amp; Remix</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </article>
                );
              })}
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-1 text-xs text-slate-400">
                <span>
                  Trang {page} / {totalPages}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 rounded border border-white/15 px-3 py-1 text-slate-200 hover:bg-white/10 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" /> Trước
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex items-center gap-1 rounded border border-white/15 px-3 py-1 text-slate-200 hover:bg-white/10 disabled:opacity-40"
                  >
                    Sau <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (error || !release) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl border border-rose-500/40 bg-rose-500/10 p-6 text-center">
        <Music className="mx-auto h-8 w-8 text-rose-400" />
        <h2 className="mt-2 text-base font-bold text-white">Không tìm thấy bản Demo</h2>
        <p className="mt-1 text-xs text-rose-200">{error || 'Liên kết không tồn tại hoặc đã bị tác giả thu hồi.'}</p>
        <Link
          to="/share"
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/20"
        >
          Xem Showcase cộng đồng
        </Link>
      </div>
    );
  }

  const isOwner = authenticated && release.owner_id === user.user_id;
  const canFollowOwner = Boolean(release.owner_id) && !(authenticated && release.owner_id === user.user_id) && !( !authenticated && release.owner_id === 'guest' );

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {actionError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200" role="alert">
          {actionError}
        </div>
      )}
      <div className="rounded-2xl border border-white/15 bg-gradient-to-br from-[#191d26] to-[#12151b] p-6 shadow-xl">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <TrackArtwork
            title={release.title}
            genre={release.genre}
            seed={release.share_slug}
            size="lg"
            isPlaying={isPlaying}
          />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 font-bold text-emerald-300">
                MASTER RELEASE ({release.master_format.toUpperCase()} • {release.lufs_target} LUFS)
              </span>
              {isOwner && (
                <span className="rounded-full bg-sky-500/20 px-2.5 py-0.5 font-bold text-sky-300">
                  Bản phát hành của bạn
                </span>
              )}
              <span className="inline-flex items-center gap-1 text-slate-400">
                <Headphones className="h-3.5 w-3.5" /> {release.plays_count} lượt phát
              </span>
            </div>
            <h1 className="font-display text-2xl font-extrabold text-white">{release.title}</h1>
            <div className="flex flex-wrap items-center gap-2.5">
              {release.owner_id ? (
                <Link
                  to={`/creators/${encodeURIComponent(release.owner_id)}`}
                  data-testid="share-creator-link"
                  className="text-sm font-semibold text-amber-300 hover:text-amber-200 hover:underline"
                >
                  {release.artist}
                </Link>
              ) : (
                <p className="text-sm font-medium text-amber-300">{release.artist}</p>
              )}
              {canFollowOwner && release.owner_id && (
                <button
                  type="button"
                  disabled={followBusy}
                  onClick={() => void handleToggleFollowCreator(release.owner_id!)}
                  data-testid="share-follow-btn"
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                    release.creator_followed
                      ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                      : 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  }`}
                >
                  {release.creator_followed ? <Check className="h-3 w-3" /> : <UserPlus className="h-3 w-3" />}
                  <span>{release.creator_followed ? 'Đang theo dõi' : 'Theo dõi'}</span>
                </button>
              )}
            </div>
            <p className="text-xs text-slate-400 tabular-nums">
              {release.genre} • {Math.round(release.bpm)} BPM • {release.key} {release.scale} • {release.total_bars} bars
            </p>
            {release.remixed_from?.share_slug && (
              <div className="pt-0.5">
                <Link
                  to={`/share/${encodeURIComponent(release.remixed_from.share_slug)}`}
                  data-testid="share-remix-lineage"
                  className="inline-flex items-center gap-1 rounded-full border border-indigo-400/40 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/25"
                >
                  <Sparkles className="h-3 w-3 text-indigo-300" />
                  <span>
                    Remix từ &ldquo;{release.remixed_from.title}&rdquo;
                    {release.remixed_from.artist ? ` (${release.remixed_from.artist})` : ''}
                  </span>
                </Link>
              </div>
            )}
          </div>
        </div>

        {/* Persistent Master Audio Player + Timestamp Comment Markers */}
        <div className="mt-5 space-y-2.5 rounded-xl border border-white/10 bg-[#0d1015] p-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={togglePlay}
              data-testid="share-detail-play-btn"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-500 text-slate-950 transition hover:bg-amber-400"
              aria-label={isPlaying ? 'Tạm dừng' : 'Phát Master'}
            >
              {isPlaying ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 translate-x-0.5 fill-current" />}
            </button>
            <div className="flex min-w-[180px] flex-1 items-center gap-2 font-mono text-xs tabular-nums text-slate-300">
              <span className="w-10 text-right">{formatMmSs(currentTimeSec)}</span>
              <input
                id="share-detail-seek"
                name="shareDetailSeek"
                type="range"
                aria-label="Tua thời gian phát bài Master"
                min={0}
                max={Math.max(0.1, durationSec || 1)}
                step={0.1}
                value={Math.min(Math.max(0.1, durationSec || 1), currentTimeSec)}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (!isCurrentRelease && release) {
                    playback.seekReleaseAt(release, next, detailQueue);
                  } else {
                    playback.seekTo(next);
                  }
                }}
                className="min-h-[24px] flex-1 cursor-pointer accent-amber-400"
              />
              <span className="w-10">{durationSec > 0 ? formatMmSs(durationSec, true) : '--:--'}</span>
            </div>
            <span className="hidden text-[10px] text-slate-400 sm:inline">
              {isCurrentRelease ? 'Đang nối trình phát toàn cục' : 'Bấm Phát để nghe nền xuyên trang'}
            </span>
          </div>

          {comments.length > 0 && (
            <div className="relative h-6 rounded-md border border-white/[0.06] bg-[#141821] px-2">
              <span className="pointer-events-none text-[10px] leading-6 text-slate-400">
                Mốc bình luận ({comments.length}):
              </span>
              {comments.map((c) => {
                const denom = durationSec > 0 ? durationSec : Math.max(c.timestamp_sec + 1, 20);
                const pct = Math.max(4, Math.min(96, (c.timestamp_sec / denom) * 100));
                return (
                  <button
                    key={`pin-${c.id}`}
                    type="button"
                    onClick={() => seekAndPlayAt(c.timestamp_sec)}
                    title={`${formatMmSs(c.timestamp_sec)} — ${c.author_name}: ${c.text}`}
                    aria-label={`Nhảy tới bình luận tại ${formatMmSs(c.timestamp_sec)}`}
                    style={{ left: `${pct}%` }}
                    className="absolute top-1 -translate-x-1/2 rounded-full bg-amber-400 px-1.5 py-0.5 font-mono text-[9px] font-bold text-slate-950 shadow transition hover:scale-110 hover:bg-amber-300"
                  >
                    {formatMmSs(c.timestamp_sec)}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Share, Like & Remix Actions */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-4">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={likeBusy}
              onClick={() => void handleToggleLike()}
              data-testid="share-like-btn"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                release.liked_by_me
                  ? 'border-rose-400/60 bg-rose-500/20 text-rose-200'
                  : 'border-white/15 bg-[#20242e] text-slate-200 hover:border-rose-400/40 hover:text-rose-200'
              }`}
            >
              <Heart className={`h-3.5 w-3.5 ${release.liked_by_me ? 'fill-rose-400 text-rose-400' : 'text-rose-300'}`} />
              <span>{release.likes_count ?? 0} Thích</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#20242e] px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
            >
              <Share2 className="h-3.5 w-3.5 text-amber-400" />
              <span>{copied ? 'Đã copy link!' : 'Copy Share Link'}</span>
            </button>
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownloadMaster()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#20242e] px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-white/10 disabled:opacity-50"
            >
              {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              <span>{downloading ? 'Đang tải...' : `Tải Master (${release.master_format.toUpperCase()})`}</span>
            </button>
            {isOwner && (
              <button
                type="button"
                disabled={unpublishing}
                onClick={() => void handleUnpublishFromShare()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{unpublishing ? 'Đang thu hồi...' : 'Thu hồi Publish'}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={remixing}
            onClick={() => void handleRemixInStudio()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-indigo-400 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{remixing ? 'Đang nhân bản...' : 'Remix trong Studio'}</span>
          </button>
        </div>
      </div>

      {/* Sections / Chords / Lyrics Preview */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-white/10 bg-[#16191f] p-4">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">Hòa âm &amp; Cấu trúc</h2>
          {release.sections && release.sections.length > 0 ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {release.sections.map((sec, i) => (
                <span
                  key={`${sec.name}-${i}`}
                  className="rounded border border-white/10 bg-[#1d222c] px-2.5 py-1 text-[11px] text-slate-200"
                >
                  {sec.name} ({sec.bars}b)
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-400">Chưa có thông tin cấu trúc đoạn.</p>
          )}
          {release.chords && release.chords.length > 0 && (
            <p className="mt-3 text-xs text-amber-300">
              Vòng hợp âm: {release.chords.slice(0, 12).map((c) => c.symbol).join(' → ')}
            </p>
          )}
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#16191f] p-4">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">Lời bài hát</h2>
          {release.lyrics && release.lyrics.length > 0 ? (
            <div className="mt-2 space-y-1 text-xs text-slate-200">
              {release.lyrics.map((l, idx) => (
                <p key={idx}>
                  <span className="mr-1.5 text-[10px] font-bold text-slate-400">[{l.section}]</span>
                  {l.text}
                </p>
              ))}
            </div>
          ) : release.lyrics_summary ? (
            <p className="mt-2 whitespace-pre-line text-xs text-slate-300">{release.lyrics_summary}</p>
          ) : (
            <p className="mt-2 text-xs text-slate-400">Bản phối không lời / Instrumental.</p>
          )}
        </div>
      </div>

      {/* Phase 9: Community Timestamp Comments */}
      <section className="space-y-3 rounded-2xl border border-white/10 bg-[#16191f] p-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-300">
            <MessageSquare className="h-3.5 w-3.5 text-amber-400" />
            <span>Bình luận theo Thời gian ({comments.length})</span>
          </h2>
          <span className="text-[11px] text-slate-400">
            Bấm vào mốc thời gian để nghe đúng đoạn đó
          </span>
        </div>

        <form onSubmit={(e) => void handleSubmitComment(e)} className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPinnedTimestampSec(currentTimeSec)}
            title="Cố định mốc thời gian đang phát"
            className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2.5 py-2 font-mono text-xs font-bold text-amber-300 hover:bg-amber-500/20"
          >
            <Clock className="h-3.5 w-3.5" />
            <span>{formatMmSs(pinnedTimestampSec ?? currentTimeSec)}</span>
          </button>
          <div className="min-w-[200px] flex-1">
            <label htmlFor="share-comment-input" className="sr-only">
              Viết bình luận theo mốc thời gian
            </label>
            <input
              id="share-comment-input"
              name="shareComment"
              type="text"
              maxLength={500}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder={`Nhận xét tại ${formatMmSs(pinnedTimestampSec ?? currentTimeSec)}...`}
              className="w-full rounded-lg border border-white/15 bg-[#0d1015] px-3 py-2 text-xs text-white placeholder-slate-400 focus:border-amber-400 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={commentBusy || !commentText.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{commentBusy ? 'Đang gửi...' : 'Gửi bình luận'}</span>
          </button>
        </form>

        {comments.length === 0 ? (
          <p className="py-3 text-center text-xs text-slate-400">
            Chưa có bình luận nào. Hãy nghe và để lại nhận xét tại giây đầu tiên!
          </p>
        ) : (
          <div className="space-y-2">
            {comments.map((c) => {
              const canDelete =
                isOwner ||
                (authenticated
                  ? c.author_id === user?.user_id
                  : c.author_id === 'guest' || Boolean(c.author_id?.startsWith('guest:')));
              return (
                <div
                  key={c.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#11141a] px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => seekAndPlayAt(c.timestamp_sec)}
                        className="rounded bg-amber-500/20 px-2 py-0.5 font-mono font-bold text-amber-300 hover:bg-amber-500/35"
                      >
                        @ {formatMmSs(c.timestamp_sec)}
                      </button>
                      {c.bar_number && (
                        <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                          Bar {c.bar_number}
                        </span>
                      )}
                      <span className="font-semibold text-white">{c.author_name}</span>
                      <span className="text-slate-400">
                        {new Date(c.created_at).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-xs text-slate-200">{c.text}</p>
                  </div>
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteComment(c.id)}
                      aria-label={`Xóa bình luận của ${c.author_name}`}
                      className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
