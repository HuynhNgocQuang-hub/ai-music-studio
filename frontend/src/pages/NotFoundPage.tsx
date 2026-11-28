import { Link } from 'react-router-dom';
import { Disc3, Home, Radio, SlidersHorizontal, Sparkles } from 'lucide-react';
import { useProjectSession } from '@/components/providers/ProjectProvider';

export default function NotFoundPage() {
  const { project } = useProjectSession();

  return (
    <div className="mx-auto flex min-h-[calc(100vh-12rem)] max-w-lg flex-col items-center justify-center text-center">
      <div className="w-full space-y-5 rounded-2xl border border-white/10 bg-[#16191f] p-8 shadow-xl">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
          <Disc3 className="h-8 w-8" />
        </div>
        <div className="space-y-1.5">
          <p className="font-mono text-xs font-bold uppercase tracking-widest text-amber-400">
            HTTP 404 · Route Not Found
          </p>
          <h1 className="font-display text-2xl font-extrabold text-white">
            Không tìm thấy trang này
          </h1>
          <p className="text-xs text-slate-400">
            Liên kết có thể đã thay đổi hoặc nhập sai địa chỉ. Hãy quay về Hub hoặc mở Phòng thu DAW.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-2 text-xs font-semibold">
          <Link
            to="/"
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 font-bold text-slate-950 hover:bg-amber-400"
          >
            <Home className="h-3.5 w-3.5" /> Trang chủ
          </Link>
          <Link
            to={`/studio/${encodeURIComponent(project.project_id)}`}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-[#20242e] px-3.5 py-2 text-white hover:border-amber-400/50"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" /> Mở Studio
          </Link>
          <Link
            to="/create"
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-[#20242e] px-3.5 py-2 text-sky-200 hover:border-sky-400/50"
          >
            <Sparkles className="h-3.5 w-3.5 text-sky-400" /> AI Wizard
          </Link>
          <Link
            to="/share"
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-[#20242e] px-3.5 py-2 text-emerald-200 hover:border-emerald-400/50"
          >
            <Radio className="h-3.5 w-3.5 text-emerald-400" /> Demo Showcase
          </Link>
        </div>
      </div>
    </div>
  );
}
