import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Sparkles, X, ArrowUpRight } from 'lucide-react';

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
        className="ai-launcher fixed cursor-pointer bottom-24 right-4 z-30 inline-flex h-12 items-center gap-2.5 rounded-full pl-1.5 pr-5 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 max-sm:size-12 max-sm:justify-center max-sm:px-0 md:bottom-6 md:right-6"
      >
        <span aria-hidden className="flex size-9 items-center justify-center rounded-full bg-white/20 ring-1 ring-white/30 max-sm:size-auto max-sm:bg-transparent max-sm:ring-0">
          <Sparkles className="size-[18px] max-sm:size-5" />
        </span>
        <span className="max-sm:sr-only">{t('assistant.title')}</span>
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
  const closeLabel = t('assistant.close');
  useEffect(() => {
    const target = dialog.current;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (target?.showModal) target.showModal();
    else target?.setAttribute('open', '');
    target?.querySelector<HTMLButtonElement>(`button[aria-label="${closeLabel}"]`)?.focus();
    return () => {
      target?.close?.();
      document.body.style.overflow = overflow;
      previous?.focus();
    };
    // The close label is fixed for the dialog's lifetime; the effect must run once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-white p-0 text-ink-950 backdrop:bg-ink-950/30 motion-safe:animate-toast-in md:inset-y-3 md:left-auto md:right-3 md:h-[calc(100dvh-1.5rem)] md:w-[440px] md:rounded-2xl md:border md:border-ink-200 md:shadow-lg"
    >
      <Suspense fallback={<p className="p-4">{t('assistant.loading')}</p>}>
        <Assistant
          designId={designId}
          onPlacementConfirmed={onClose}
          header={{
            titleId: 'assistant-heading',
            actions: (
              <>
                <Link
                  to="/assistant"
                  aria-label={t('assistant.fullPage')}
                  className="inline-flex size-10 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-500"
                >
                  <ArrowUpRight className="size-5" aria-hidden />
                </Link>
                <button
                  aria-label={t('assistant.close')}
                  onClick={onClose}
                  // The panel loads lazily: the close button may mount after the effect above ran.
                  autoFocus
                  className="inline-flex size-10 items-center justify-center rounded-full text-ink-700 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-500"
                >
                  <X className="size-5" aria-hidden />
                </button>
              </>
            ),
          }}
        />
      </Suspense>
    </dialog>,
    document.body,
  );
}
