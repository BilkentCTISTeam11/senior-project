import { Footprints, LogOut, MousePointerClick } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { Fab, FloatPill } from './Fab';

const HINT_SEEN_KEY = 'keyif.editor.walkthroughHintSeen';
const HINT_MS = 8000;

/** Pointer lock has no touch story: hide the entry point on touch-first devices (mobile is out of scope). */
function isTouchFirst(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(hover: none), (pointer: coarse)').matches
  );
}

/** Whether the document currently holds the pointer lock (mouse-look active). */
function usePointerLocked(): boolean {
  const [locked, setLocked] = useState(() => Boolean(document.pointerLockElement));
  useEffect(() => {
    const sync = () => setLocked(Boolean(document.pointerLockElement));
    document.addEventListener('pointerlockchange', sync);
    return () => document.removeEventListener('pointerlockchange', sync);
  }, []);
  return locked;
}

/**
 * Entry button for the first-person walkthrough. Temporary home next to the view toggles;
 * moves to another surface later.
 */
export function WalkthroughButton() {
  const { t } = useTranslation();
  const enter = useEditorStore((s) => s.enterWalkthrough);
  const [touch] = useState(isTouchFirst);
  if (touch) return null;
  return (
    <Fab label={t('editor.walkthrough.enter')} onClick={enter} data-testid="walkthrough-enter">
      <Footprints className="size-5" aria-hidden />
    </Fab>
  );
}

/**
 * Walkthrough overlay: "exit tour" pill, a one-time hint with all the keys, a persistent
 * "click to look" chip while the pointer is free, and a crosshair while it is locked.
 */
export function WalkthroughExit() {
  const { t } = useTranslation();
  const exit = useEditorStore((s) => s.exitWalkthrough);
  const locked = usePointerLocked();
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
      {hint && (
        <div
          role="status"
          className="pointer-events-none absolute left-1/2 top-1/2 z-10 w-[min(92vw,520px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-ink-950/85 px-6 py-4 text-center text-sm leading-relaxed text-ink-50"
        >
          <p className="font-semibold">{t('editor.walkthrough.hintTitle')}</p>
          <p className="mt-1 text-ink-200">{t('editor.walkthrough.hint')}</p>
        </div>
      )}
      {!hint && !locked && (
        <div className="pointer-events-none absolute left-1/2 top-[120px] z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-ink-950/70 px-3 py-1.5 text-xs font-medium text-ink-50 md:top-36">
          <MousePointerClick className="size-3.5" aria-hidden />
          {t('editor.walkthrough.clickToLook')}
        </div>
      )}
      {locked && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 z-10 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-50/90 ring-2 ring-ink-950/40"
        />
      )}
      <FloatPill tone="dark" onClick={exit} className="pointer-events-auto h-12 md:h-14 md:px-6">
        <LogOut className="size-4" aria-hidden />
        {t('editor.walkthrough.exit')}
      </FloatPill>
    </>
  );
}
