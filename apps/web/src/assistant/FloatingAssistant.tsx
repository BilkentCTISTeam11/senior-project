import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { MessageCircle, X, ArrowUpRight } from 'lucide-react';

const Assistant = lazy(async () => ({ default: (await import('./Assistant')).Assistant }));
export function FloatingAssistant() {
  const { pathname, key } = useLocation();
  return pathname === '/' || pathname === '/search' || /^\/p\/[^/]+\/?$/.test(pathname) ? (
    <Launcher key={key} />
  ) : null;
}
function Launcher() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/v1/chat/config', { signal: controller.signal, credentials: 'include' })
      .then(async (response) => {
        if (response.ok) {
          const data = (await response.json()) as { enabled?: boolean };
          if (!controller.signal.aborted) setEnabled(data.enabled === true);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  if (!enabled) return null;
  return (
    <>
      <button
        ref={trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="fixed bottom-24 right-4 z-30 flex items-center gap-2 rounded-full bg-emerald-600 px-5 py-3 font-semibold text-white shadow-lg hover:bg-emerald-700 md:bottom-6 md:right-6"
      >
        <MessageCircle aria-hidden className="size-5" />
        {t('assistant.title')}
      </button>
      {open && (
        <AssistantDialog
          onClose={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}
export function AssistantDialog({ onClose, designId }: { onClose: () => void; designId?: string }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const target = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (target?.showModal) target.showModal();
    else target?.setAttribute('open', '');
    target?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => {
      target?.close?.();
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="assistant-heading"
      aria-modal="true"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
        if (event.key === 'Tab') {
          const elements = [
            ...(dialog.current?.querySelectorAll<HTMLElement>(
              'button:not([disabled]),a[href],select:not([disabled]),textarea:not([disabled]),summary,[tabindex="0"]',
            ) ?? []),
          ];
          const first = elements[0];
          const last = elements.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none border-0 bg-ink-50 p-0 text-ink-950 shadow-2xl backdrop:bg-ink-950/30 md:inset-y-0 md:left-auto md:right-0 md:w-[460px]"
    >
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex items-center justify-between border-b border-ink-200 px-4 py-3">
          <h1 id="assistant-heading" className="font-semibold">
            {t('assistant.title')}
          </h1>
          <div className="flex items-center gap-2">
            <button
              aria-label={t('assistant.close')}
              onClick={onClose}
              className="rounded-lg p-2 hover:bg-ink-100"
            >
              <X className="size-5" aria-hidden />
            </button>
            <Link
              to="/assistant"
              aria-label={t('assistant.fullPage')}
              className="rounded-lg p-2 hover:bg-ink-100"
            >
              <ArrowUpRight className="size-5" aria-hidden />
            </Link>
          </div>
        </header>
        <div className="min-h-0 flex-1">
          <Suspense fallback={<p className="p-4">{t('assistant.loading')}</p>}>
            <Assistant designId={designId} onPlacementConfirmed={onClose} />
          </Suspense>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
