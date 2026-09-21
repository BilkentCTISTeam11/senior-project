import { ChevronLeft, ChevronRight, PersonStanding } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  clearWalkInput,
  lookTurn,
  screenWalkInput,
  setScreenTurn,
  setScreenWalkInput,
  subscribeWalkInput,
  walkKeys,
} from '../three/walkInput';

const DEAD_ZONE = 0.1;
const KNOB_TRAVEL = 28;
/** The buttons are dark discs; a pressed one (touch, key or mirrored keyboard) fills light. */
const DISC =
  'grid size-12 touch-none place-items-center rounded-full border-2 border-ink-50/75 bg-ink-950/80 text-ink-50 shadow-lg ring-2 ring-ink-950/30 motion-reduce:transition-none aria-pressed:bg-ink-50 aria-pressed:text-ink-950';

type TurnSide = 'left' | 'right';

function capture(element: Element, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    /* the pointer is already gone: the up / cancel event will not follow */
  }
}

function releaseCapture(element: Element, pointerId: number): void {
  try {
    element.releasePointerCapture?.(pointerId);
  } catch {
    /* not captured any more */
  }
}

/** Touch and mouse controls for the read-only walkthrough, mirrored from its keyboard and mouse-look input. */
export function WalkthroughControls() {
  const { t } = useTranslation();
  const joystick = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  const turnLeft = useRef<HTMLButtonElement>(null);
  const turnRight = useRef<HTMLButtonElement>(null);
  const run = useRef<HTMLButtonElement>(null);
  const activePointer = useRef<number | null>(null);

  useEffect(() => {
    const sync = () => {
      const keyX = (walkKeys.has('r') ? 1 : 0) - (walkKeys.has('l') ? 1 : 0);
      const keyZ = (walkKeys.has('f') ? 1 : 0) - (walkKeys.has('b') ? 1 : 0);
      const x = screenWalkInput.move[0] || keyX;
      const z = screenWalkInput.move[1] || keyZ;
      const length = Math.hypot(x, z);
      const scale = length > 1 ? 1 / length : 1;
      const shownX = x * scale;
      const shownZ = z * scale;
      if (knob.current)
        knob.current.style.transform = `translate(${shownX * KNOB_TRAVEL}px, ${-shownZ * KNOB_TRAVEL}px)`;
      if (joystick.current) joystick.current.dataset.dir = directionName(shownX, shownZ);
      turnLeft.current?.setAttribute(
        'aria-pressed',
        String(walkKeys.has('tl') || screenWalkInput.turn > 0 || lookTurn.dir > 0),
      );
      turnRight.current?.setAttribute(
        'aria-pressed',
        String(walkKeys.has('tr') || screenWalkInput.turn < 0 || lookTurn.dir < 0),
      );
      run.current?.setAttribute('aria-pressed', String(walkKeys.has('run') || screenWalkInput.run));
    };
    sync();
    const unsubscribe = subscribeWalkInput(sync);
    return () => {
      unsubscribe();
      clearWalkInput(); // a held joystick or button must not outlive the controls
    };
  }, []);

  const setJoystick = (event: React.PointerEvent<HTMLDivElement>) => {
    const base = joystick.current;
    if (!base) return;
    const rect = base.getBoundingClientRect();
    const radius = Math.max(1, Math.min(rect.width, rect.height) / 2);
    let x = (event.clientX - (rect.left + rect.width / 2)) / radius;
    let z = -((event.clientY - (rect.top + rect.height / 2)) / radius);
    const length = Math.hypot(x, z);
    if (length > 1) {
      x /= length;
      z /= length;
    }
    if (Math.hypot(x, z) < DEAD_ZONE) x = z = 0;
    setScreenWalkInput({ move: [x, z] });
  };

  const resetJoystick = (event?: React.PointerEvent<HTMLDivElement>) => {
    if (event && activePointer.current !== event.pointerId) return;
    activePointer.current = null;
    setScreenWalkInput({ move: [0, 0] });
  };

  const holdTurn = (side: TurnSide, event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    capture(event.currentTarget, event.pointerId);
    setScreenTurn(side, true);
  };
  const releaseTurn = (side: TurnSide, event: React.PointerEvent<HTMLButtonElement>) => {
    releaseCapture(event.currentTarget, event.pointerId);
    setScreenTurn(side, false);
  };
  /** Space / Enter hold the turn for as long as they are down (keyboard and switch users). */
  const turnKeys = (side: TurnSide) => ({
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      if (!event.repeat) setScreenTurn(side, true);
    },
    onKeyUp: (event: React.KeyboardEvent) => {
      if (event.key === ' ' || event.key === 'Enter') setScreenTurn(side, false);
    },
    onBlur: () => setScreenTurn(side, false),
  });

  return (
    <div className="pointer-events-none absolute inset-0 z-20" data-testid="walkthrough-controls">
      <div
        ref={joystick}
        role="group"
        aria-label={t('editor.walkthrough.joystick')}
        aria-describedby="walkthrough-keyboard-note"
        data-dir="idle"
        className="pointer-events-auto absolute bottom-[calc(max(1rem,env(safe-area-inset-bottom))+3.5rem)] left-[max(1rem,env(safe-area-inset-left))] sm:bottom-[max(1rem,env(safe-area-inset-bottom))] grid size-[88px] touch-none place-items-center rounded-full border-2 border-ink-50/75 bg-ink-950/65 shadow-lg ring-2 ring-ink-950/30"
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          activePointer.current = event.pointerId;
          capture(event.currentTarget, event.pointerId);
          setJoystick(event);
        }}
        onPointerMove={(event) => {
          if (activePointer.current === event.pointerId) setJoystick(event);
        }}
        onPointerUp={resetJoystick}
        onPointerCancel={resetJoystick}
        onLostPointerCapture={resetJoystick}
      >
        <div
          ref={knob}
          className="size-10 rounded-full border border-ink-50 bg-ink-50/70 shadow transition-transform duration-75 motion-reduce:transition-none"
        />
        <span id="walkthrough-keyboard-note" className="sr-only">
          {t('editor.walkthrough.keyboardNote')}
        </span>
      </div>
      <div className="pointer-events-auto absolute bottom-[calc(max(1rem,env(safe-area-inset-bottom))+3.5rem)] right-[max(1rem,env(safe-area-inset-right))] sm:bottom-[max(1rem,env(safe-area-inset-bottom))] flex items-end gap-2">
        <button
          ref={turnLeft}
          type="button"
          aria-label={t('editor.walkthrough.turnLeft')}
          aria-pressed={false}
          className={DISC}
          onPointerDown={(event) => holdTurn('left', event)}
          onPointerUp={(event) => releaseTurn('left', event)}
          onPointerCancel={(event) => releaseTurn('left', event)}
          onLostPointerCapture={(event) => releaseTurn('left', event)}
          {...turnKeys('left')}
        >
          <ChevronLeft aria-hidden />
        </button>
        <button
          ref={run}
          type="button"
          aria-label={t('editor.walkthrough.run')}
          aria-pressed={false}
          className={DISC}
          onClick={() => setScreenWalkInput({ run: !screenWalkInput.run })}
        >
          <PersonStanding className="size-5" aria-hidden />
        </button>
        <button
          ref={turnRight}
          type="button"
          aria-label={t('editor.walkthrough.turnRight')}
          aria-pressed={false}
          className={DISC}
          onPointerDown={(event) => holdTurn('right', event)}
          onPointerUp={(event) => releaseTurn('right', event)}
          onPointerCancel={(event) => releaseTurn('right', event)}
          onLostPointerCapture={(event) => releaseTurn('right', event)}
          {...turnKeys('right')}
        >
          <ChevronRight aria-hidden />
        </button>
      </div>
    </div>
  );
}

function directionName(x: number, z: number): string {
  if (Math.abs(x) < DEAD_ZONE && Math.abs(z) < DEAD_ZONE) return 'idle';
  if (Math.abs(z) >= Math.abs(x)) return z > 0 ? 'forward' : 'backward';
  return x > 0 ? 'right' : 'left';
}
