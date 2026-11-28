import React from 'react';
import { AlertTriangle, Home, RotateCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const msg = error instanceof Error ? error.message : 'Đã xảy ra lỗi hiển thị không mong muốn.';
    return { hasError: true, message: msg };
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#111317] p-6 text-[#e6e9ef]">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-rose-500/35 bg-[#16191f] p-6 text-center shadow-2xl">
          <AlertTriangle className="mx-auto h-10 w-10 text-rose-400" />
          <div className="space-y-1">
            <h1 className="font-display text-lg font-bold text-white">
              Không gian làm việc gặp sự cố tạm thời
            </h1>
            <p className="text-xs text-slate-300">
              Bản nháp âm thanh vẫn được tự động sao lưu an toàn trong IndexedDB trình duyệt.
            </p>
            {this.state.message && (
              <p className="mt-2 rounded bg-[#0d1015] px-3 py-1.5 font-mono text-[11px] text-rose-300">
                {this.state.message}
              </p>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.assign('/');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#20242e] px-4 py-2 text-xs font-semibold text-white hover:bg-white/10"
            >
              <Home className="h-3.5 w-3.5" /> Về Trang chủ
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-amber-400"
            >
              <RotateCw className="h-3.5 w-3.5" /> Tải lại trang
            </button>
          </div>
        </div>
      </div>
    );
  }
}
