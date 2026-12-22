import { lazy, Suspense, type CSSProperties, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight } from 'lucide-react';
import { MascotAvatar } from './Mascot';
import { useMobileActionBarOffset, useScrollCollapse } from './launcherLayout';
import { AiPanelHero, aiPanelIconButton, aiPanelIconDisc } from './AiPanelHero';
import type { AssistantPanel } from './Assistant';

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
  const [origin, setOrigin] = useState<{ x: number; y: number }>();
  const [focused, setFocused] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const barOffset = useMobileActionBarOffset();
  const compact = useScrollCollapse(open || focused);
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
  // Lets the layout reserve room under the last row of content for the launcher.
  useEffect(() => {
    if (!enabled) return;
    document.documentElement.dataset.aiLauncher = '';
    return () => void delete document.documentElement.dataset.aiLauncher;
  }, [enabled]);
  if (!enabled) return null;
  return (
    <>
      <button
        ref={trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t('assistant.title')}
        data-compact={compact}
        style={barOffset === null ? undefined : ({ '--launcher-bottom': `${barOffset}px` } as CSSProperties)}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setOrigin({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
          setOpen(true);
        }}
        onFocus={(event) => {
          // Only keyboard focus pins the button; a mouse click must not keep it visible forever.
          try {
            setFocused(event.currentTarget.matches(':focus-visible'));
          } catch {
            setFocused(true);
          }
        }}
        onBlur={() => setFocused(false)}
        className="ai-launcher fixed cursor-pointer bottom-[var(--launcher-bottom,6rem)] right-4 z-30 inline-flex h-12 items-center rounded-full pl-1.5 pr-5 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 max-md:size-12 max-md:justify-center max-md:px-0 md:bottom-6 md:right-6"
      >
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/90"><MascotAvatar size={32} /></span>
        <span className="ai-launcher-label max-md:sr-only">{t('assistant.title')}</span>
      </button>
      {open && (
        <AssistantDialog
          origin={origin}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}
/** Chat-only use of the editor panel chrome: no home view, no design actions. */
const dialogPanel: AssistantPanel = { view: 'chat', home: () => null, onChat: () => undefined };
export function AssistantDialog({ onClose, designId, origin }: { onClose: () => void; designId?: string; origin?: { x: number; y: number } }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);
  const finished = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function finishClose() {
    if (finished.current) return;
    finished.current = true;
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
    onClose();
  }
  function requestClose() {
    if (closing.current || finished.current) return;
    closing.current = true;
    dialog.current?.setAttribute('data-state', 'closing');
    dialog.current?.setAttribute('inert', '');
    closeTimer.current = setTimeout(finishClose, 400);
  }
  const closeLabel = t('assistant.close');
  useEffect(() => {
    const target = dialog.current;
    closing.current = false;
    finished.current = false;
    target?.removeAttribute('data-state');
    target?.removeAttribute('inert');
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (target?.showModal) target.showModal();
    else target?.setAttribute('open', '');
    if (target && origin) {
      const box = target.getBoundingClientRect();
      target.style.setProperty('--ai-origin', `${origin.x - box.left}px ${origin.y - box.top}px`);
    }
    // Focus the panel itself, not a control: a focused close button draws a focus ring on every open (even a mouse
    // open). Screen readers still announce the dialog by its label, and the first Tab lands on the first control.
    target?.focus({ preventScroll: true });
    return () => {
      finished.current = true;
      if (closeTimer.current !== null) clearTimeout(closeTimer.current);
      closeTimer.current = null;
      target?.close?.();
      document.body.style.overflow = overflow;
      previous?.focus();
    };
    // Origin and close label belong to this mounted dialog; replay resets closing guards for StrictMode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="assistant-heading"
      aria-modal="true"
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClose={() => {
        // close() queues its event: ignore a StrictMode cleanup event if setup has already reopened the dialog.
        if (!dialog.current?.open) finishClose();
      }}
      onAnimationEnd={(event) => {
        if (closing.current && event.target === event.currentTarget && !(event.nativeEvent as AnimationEvent).pseudoElement) finishClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          requestClose();
        }
        if (event.key === 'Tab') {
          const elements = [
            ...(dialog.current?.querySelectorAll<HTMLElement>(
              'button:not([disabled]),a[href],select:not([disabled]),textarea:not([disabled]),summary,[tabindex="0"]',
            ) ?? []),
          ];
          const first = elements[0];
          const last = elements.at(-1);
          if (document.activeElement === dialog.current) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}
      className="fixed inset-0 m-0 h-dvh outline-none max-h-none w-full max-w-none overflow-hidden border-0 bg-ink-50 p-0 text-ink-950 backdrop:bg-ink-950/30 ai-dialog md:inset-y-3 md:left-auto md:right-3 md:h-[calc(100dvh-1.5rem)] md:w-[440px] md:rounded-2xl md:border md:border-ink-200 md:shadow-lg"
    >
      {/* Same copper -> sage surface and hero as the editor's Renoda AI panel; the hero renders before the lazy chat loads. */}
      <div className="ai-panel-shell flex h-full min-h-0 flex-col overflow-hidden font-sans text-ink-950">
        <AiPanelHero
          compact
          titleVisible
          heading="h1"
          headingId="assistant-heading"
          title={t('assistant.title')}
          close={{ label: closeLabel, onClick: requestClose }}
          endActions={
            <Link to="/assistant" aria-label={t('assistant.fullPage')} className={aiPanelIconButton}>
              <span className={aiPanelIconDisc}>
                <ArrowUpRight className="size-5" aria-hidden />
              </span>
            </Link>
          }
        />
        <div className="min-h-0 flex-1">
          <Suspense fallback={<p className="p-4">{t('assistant.loading')}</p>}>
            <Assistant designId={designId} onPlacementConfirmed={requestClose} panel={dialogPanel} />
          </Suspense>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
