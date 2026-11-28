import { Keyboard, X } from 'lucide-react';

interface StudioShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: Array<{
  group: string;
  items: Array<{ keys: string; desc: string }>;
}> = [
  {
    group: 'Transport & Lưu trữ',
    items: [
      { keys: 'Space', desc: 'Phát / Tạm dừng Transport' },
      { keys: 'M', desc: 'Bật / Tắt Metronome CLICK' },
      { keys: 'Ctrl / Cmd + S', desc: 'Lưu & đồng bộ Project lên Cloud/Redis' },
      { keys: 'Ctrl / Cmd + Z', desc: 'Hoàn tác (Undo tối đa 50 bước)' },
      { keys: 'Ctrl / Cmd + Y', desc: 'Làm lại (Redo)' },
    ],
  },
  {
    group: 'Timeline & Chỉnh sửa',
    items: [
      { keys: 'V', desc: 'Công cụ Select / Di chuyển & Trim clip' },
      { keys: 'C', desc: 'Công cụ Split (cắt Audio Clip tại vị trí trỏ)' },
      { keys: 'Delete / Backspace', desc: 'Xóa nốt MIDI hoặc Audio Clip đang chọn' },
      { keys: 'Double-click', desc: 'Mở Piano Roll / Sequencer hoặc phóng to Dock' },
      { keys: '?', desc: 'Bật / Tắt bảng phím tắt Studio' },
    ],
  },
];

export default function StudioShortcutsModal({ open, onClose }: StudioShortcutsModalProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Phím tắt Phòng thu DAW"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#16191f] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/10 pb-3">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4.5 w-4.5 text-amber-400" />
            <h2 className="font-display text-sm font-bold text-white">
              Phím tắt Phòng thu Pro DAW
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng bảng phím tắt"
            className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.group} className="space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                {group.group}
              </h3>
              <div className="divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#101318]">
                {group.items.map((item) => (
                  <div
                    key={item.keys}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <span className="text-slate-200">{item.desc}</span>
                    <kbd className="shrink-0 rounded border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-200">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
          >
            Đóng (Esc / ?)
          </button>
        </div>
      </div>
    </div>
  );
}
