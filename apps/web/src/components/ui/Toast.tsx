import { create } from 'zustand';
import { cn } from '../../lib/cn';

interface ToastItem {
  id: number;
  message: string;
}

interface ToastState {
  toasts: ToastItem[];
  show: (message: string, ms?: number) => number;
  dismiss: (id: number) => void;
}

let nextId = 0;
const TOAST_MS = 1800;

/** Small, self-dismissing confirmations (e.g. favorites toggled) — never blocking, never stacked deep. */
export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  show: (message, ms = TOAST_MS) => {
    const id = ++nextId;
    set((s) => ({ toasts: [...s.toasts, { id, message }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/** `ms`: how long it stays, for a message that takes longer to read than a short confirmation. Returns the id for `dismiss`. */
export const showToast = (message: string, ms?: number) => useToastStore.getState().show(message, ms);

/**
 * Mounted once at the app shell; renders whatever's currently queued, bottom-centred. The empty region stays mounted: screen
 * readers announce text put into a live region they know, not a region that appears together with its text.
 */
export function ToastViewport({ className }: { className?: string }) {
  const toasts = useToastStore((s) => s.toasts);
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 px-3 md:bottom-6', className)}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="animate-toast-in rounded-full bg-ink-950/90 px-4 py-2 text-center text-sm font-medium text-ink-50 shadow-lg"
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}
