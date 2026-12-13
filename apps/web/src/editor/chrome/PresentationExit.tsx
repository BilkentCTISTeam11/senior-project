import { X } from 'lucide-react';
import { type FocusEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { FLOAT_SHADOW } from './Fab';

/** S1-02 (P2): how long the exit button stays visible after entering (or after a reveal) before it fades out. */
export const PRESENTATION_EXIT_FADE_MS = 2000;

const focusVisible = (element: HTMLElement): boolean => {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
};

/**
 * S1-02 (P2): "Sunumdan çık", a 44 px round button in the bottom-left safe area, the one control of presentation mode. It fades
 * to fully transparent 2 s after entering but stays hit-testable: a tap while it is transparent only reveals it (for another 2 s),
 * a tap while it is visible leaves. Keyboard focus (`:focus-visible`) reveals it, and a keyboard press leaves at once. Nothing
 * listens on the canvas (a canvas tap selects or deselects). Mounted only while presenting, so each entry starts visible.
 */
export function PresentationExit() {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(true);
  const timer = useRef<number | null>(null);
  const focused = useRef(false);

  const scheduleFade = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      if (!focused.current) setRevealed(false);
    }, PRESENTATION_EXIT_FADE_MS);
  }, []);

  useEffect(() => {
    scheduleFade();
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [scheduleFade]);

  const reveal = () => {
    setRevealed(true);
    scheduleFade();
  };

  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    // A pointer tap on the transparent button only shows it; Enter / Space (detail 0) leaves at once.
    if (!revealed && event.detail !== 0) {
      reveal();
      // A clicked button keeps focus; a later key press could make that `:focus-visible` and pin the button on screen.
      event.currentTarget.blur();
      return;
    }
    useEditorStore.getState().exitPresentation();
  };

  const onFocus = (event: FocusEvent<HTMLButtonElement>) => {
    if (!focusVisible(event.currentTarget)) return;
    focused.current = true;
    setRevealed(true);
  };

  const onBlur = () => {
    if (!focused.current) return;
    focused.current = false;
    scheduleFade();
  };

  return (
    <button
      type="button"
      aria-label={t('editor.presentation.exit')}
      data-testid="presentation-exit"
      data-revealed={revealed ? 'true' : 'false'}
      onClick={onClick}
      onFocus={onFocus}
      onBlur={onBlur}
      className={cn(
        'absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-10 flex size-11 items-center justify-center rounded-full bg-ink-50 text-ink-950 transition-opacity duration-300 motion-reduce:transition-none md:bottom-[max(2rem,env(safe-area-inset-bottom))] md:left-[max(2rem,env(safe-area-inset-left))]',
        FLOAT_SHADOW,
        'focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-950',
        revealed ? 'opacity-100' : 'opacity-0',
      )}
    >
      <X className="size-5" aria-hidden />
    </button>
  );
}
