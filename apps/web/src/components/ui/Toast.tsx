import { create } from 'zustand';

interface ToastItem {
  id: number;
  message: string;
}

interface ToastState {
  toasts: ToastItem[];
  show: (message: string) => void;
  dismiss: (id: number) => void;
}

let nextId = 0;
const TOAST_MS = 1800;

/** Small, self-dismissing confirmations (e.g. favorites toggled) — never blocking, never stacked deep. */
export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  show: (message) => {
    const id = ++nextId;
    set((s) => ({ toasts: [...s.toasts, { id, message }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), TOAST_MS);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const showToast = (message: string) => useToastStore.getState().show(message);

/** Mounted once at the app shell; renders whatever's currently queued, bottom-centred. */
export function ToastViewport() {
  const toasts = useToastStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 md:bottom-6"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="animate-toast-in rounded-full bg-ink-950/90 px-4 py-2 text-sm font-medium text-ink-50 shadow-lg"
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}
