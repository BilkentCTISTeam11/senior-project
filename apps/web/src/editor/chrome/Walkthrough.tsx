import { Hand, LogOut, Moon, MousePointerClick, Play, Sun } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { resolveExterior } from '@keyif/scene-engine';
import { cn } from '../../lib/cn';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import {
  requestWalkLock,
  type WalkLockState,
  walkExitsOnKey,
  walkLock,
} from '../three/walkLock';
import { FloatPill } from './Fab';

const HINT_SEEN_KEY = 'keyif.editor.walkthroughHintSeen';
const HINT_MS = 8000;

function useWalkLock(): WalkLockState {
  return useSyncExternalStore(walkLock.subscribe, walkLock.get, () => 'idle');
}

/**
 * Shown when the pointer lock is lost mid-tour (the first Esc): the cursor is back, and the card
 * offers the two ways on. A second Esc or Q leaves directly. Focus lands on "Resume"; Tab cycles
 * the two buttons so the card never leaks focus to the hidden tour behind it.
 */
export function WalkthroughPause() {
  const { t } = useTranslation();
  const exit = useEditorStore((s) => s.exitWalkthrough);
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => {
    card.current?.querySelector('button')?.focus(); // Resume comes first
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Tab') {
        const buttons = Array.from(card.current?.querySelectorAll('button') ?? []);
        if (buttons.length === 0) return;
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = (index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        // Also pulls focus back in when it has strayed (a click on the backdrop).
        if (index === -1 || (e.shiftKey ? index === 0 : index === buttons.length - 1)) {
          e.preventDefault();
          buttons[next]?.focus();
        }
        return;
      }
      if (e.repeat || !walkExitsOnKey('paused', e.code)) return;
      if (e.code === 'Escape' && walkLock.isEscEcho()) return;
      e.preventDefault();
      exit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exit]);

  return (
    <div className="pointer-events-auto absolute inset-0 z-40 grid place-items-center bg-ink-950/30 p-4">
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="walkthrough-pause-title"
        aria-describedby="walkthrough-pause-body"
        data-testid="walkthrough-pause"
        className="w-[min(92vw,360px)] rounded-2xl bg-ink-950/90 px-6 py-5 text-center text-ink-50 shadow-xl"
      >
        <p id="walkthrough-pause-title" className="text-base font-semibold">
          {t('editor.walkthrough.pauseTitle')}
        </p>
        <p id="walkthrough-pause-body" className="mt-1 text-sm leading-relaxed text-ink-200">
          {t('editor.walkthrough.pauseBody')}
        </p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <FloatPill tone="light" onClick={requestWalkLock} className="justify-center">
            <Play className="size-4" aria-hidden />
            {t('editor.walkthrough.resume')}
          </FloatPill>
          <FloatPill tone="dark" onClick={exit} className="justify-center ring-1 ring-ink-50/40">
            <LogOut className="size-4" aria-hidden />
            {t('editor.walkthrough.leave')}
          </FloatPill>
        </div>
      </div>
    </div>
  );
}

/**
 * Walkthrough overlay (full-screen layer): a one-time hint with all the keys, a persistent key hint
 * and "click to look" chip while the pointer is free, a crosshair while it is locked, and the
 * pause card once the lock is lost. Touch devices get the touch hint and no key hint.
 */
export function WalkthroughOverlay() {
  const { t } = useTranslation();
  const lock = useWalkLock();
  const [touch] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(hover: none), (pointer: coarse)').matches,
  );
  const [hint, setHint] = useState(() => {
    try {
      return localStorage.getItem(HINT_SEEN_KEY) !== 'true';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    if (!hint) return;
    try {
      localStorage.setItem(HINT_SEEN_KEY, 'true');
    } catch {
      /* private mode: hint simply shows again next time */
    }
    const dismiss = () => setHint(false);
    const timer = window.setTimeout(dismiss, HINT_MS);
    window.addEventListener('keydown', dismiss, { once: true });
    window.addEventListener('pointerdown', dismiss, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', dismiss);
      window.removeEventListener('pointerdown', dismiss);
    };
  }, [hint]);

  return (
    <>
      {hint && lock !== 'paused' && (
        <div
          role="status"
          className="pointer-events-none absolute left-1/2 top-1/2 z-10 w-[min(92vw,520px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-ink-950/85 px-6 py-4 text-center text-sm leading-relaxed text-ink-50"
        >
          <p className="font-semibold">{t('editor.walkthrough.hintTitle')}</p>
          <p className="mt-1 text-ink-200">
            {t(touch ? 'editor.walkthrough.touchHint' : 'editor.walkthrough.hint')}
          </p>
        </div>
      )}
      {!touch && lock !== 'paused' && (
        <div
          data-testid="walkthrough-chips"
          className="pointer-events-none absolute left-1/2 top-[120px] z-10 flex -translate-x-1/2 flex-col items-center gap-1.5 text-xs font-medium text-ink-50 md:top-36"
        >
          {!hint && lock === 'idle' && (
            <div className="flex items-center gap-1.5 rounded-full bg-ink-950/70 px-3 py-1.5">
              <MousePointerClick className="size-3.5" aria-hidden />
              {t('editor.walkthrough.clickToLook')}
            </div>
          )}
          {!hint && lock === 'dragLook' && (
            <div className="flex items-center gap-1.5 rounded-full bg-ink-950/70 px-3 py-1.5">
              <Hand className="size-3.5" aria-hidden />
              {t('editor.walkthrough.dragToLook')}
            </div>
          )}
          <div className="rounded-full bg-ink-950/60 px-3 py-1" data-testid="walkthrough-keys">
            {t(lock === 'locked' ? 'editor.walkthrough.keysLocked' : 'editor.walkthrough.keysFree')}
          </div>
        </div>
      )}
      {lock === 'locked' && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 z-10 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-50/90 ring-2 ring-ink-950/40"
        />
      )}
      {lock === 'paused' && <WalkthroughPause />}
    </>
  );
}

/** The always-available "exit tour" pill (the way out on touch, and a click away once the cursor is free). */
export function WalkthroughExit() {
  const { t } = useTranslation();
  const exit = useEditorStore((s) => s.exitWalkthrough);
  return (
    <FloatPill tone="dark" onClick={exit} className="pointer-events-auto h-12 md:h-14 md:px-6">
      <LogOut className="size-4" aria-hidden />
      {t('editor.walkthrough.exit')}
    </FloatPill>
  );
}

/**
 * S7-05 (Işık-5, Architect B4): Top-center Day / Night toggle pill for Walkthrough mode.
 * Instantaneously swaps between cached Day and Night lightmap sets without invalidating the bake,
 * and works in both editable and readOnly viewer modes on desktop and mobile.
 */
export function WalkthroughDayNightToggle() {
  const { t } = useTranslation();
  const readOnly = useEditorStore((s) => s.readOnly);
  const setExteriorLight = useEditorStore((s) => s.setExteriorLight);
  const exteriorMode = useEditorStore((s) => {
    const doc = s.aiPreview ?? s.scene;
    return doc ? resolveExterior(doc.lighting).mode : 'SUN';
  });
  const viewMode = useBakeStore((s) => s.viewMode);
  const setViewMode = useBakeStore((s) => s.setViewMode);

  const active: 'day' | 'night' = viewMode ?? (exteriorMode === 'MOON' ? 'night' : 'day');

  const pick = (mode: 'day' | 'night') => {
    if (readOnly) {
      setViewMode(mode);
    } else {
      setViewMode(null);
      setExteriorLight({ mode: mode === 'night' ? 'MOON' : 'SUN' });
    }
  };

  return (
    <div className="pointer-events-none absolute inset-x-3 top-16 z-20 flex justify-center md:top-8">
      <div
        role="group"
        aria-label={t('editor.walkthrough.dayNightLabel')}
        data-testid="walkthrough-day-night-toggle"
        className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-ink-950/85 p-1 text-xs font-medium text-ink-200 shadow-lg backdrop-blur"
      >
        <button
          type="button"
          data-testid="walkthrough-mode-day"
          aria-pressed={active === 'day'}
          onClick={() => pick('day')}
          className={cn(
            'inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 transition-colors',
            active === 'day' ? 'bg-amber-400 text-ink-950' : 'text-ink-200 hover:text-white',
          )}
        >
          <Sun className="size-3.5" aria-hidden />
          <span>{t('editor.exteriorModeSun')}</span>
        </button>
        <button
          type="button"
          data-testid="walkthrough-mode-night"
          aria-pressed={active === 'night'}
          onClick={() => pick('night')}
          className={cn(
            'inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 transition-colors',
            active === 'night' ? 'bg-indigo-400 text-ink-950' : 'text-ink-200 hover:text-white',
          )}
        >
          <Moon className="size-3.5" aria-hidden />
          <span>{t('editor.exteriorModeMoon')}</span>
        </button>
      </div>
    </div>
  );
}
