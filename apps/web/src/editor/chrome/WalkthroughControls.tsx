import { ChevronLeft, ChevronRight, PersonStanding } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  screenWalkInput,
  setScreenWalkInput,
  subscribeWalkInput,
  walkKeys,
} from '../three/walkInput';

const DEAD_ZONE = 0.1;
const KNOB_TRAVEL = 28;

/** Touch and mouse controls for the read-only walkthrough, mirrored from its keyboard input. */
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
        String(walkKeys.has('tl') || screenWalkInput.turn > 0),
      );
      turnRight.current?.setAttribute(
        'aria-pressed',
        String(walkKeys.has('tr') || screenWalkInput.turn < 0),
      );
      run.current?.setAttribute('aria-pressed', String(walkKeys.has('run') || screenWalkInput.run));
    };
    sync();
    return subscribeWalkInput(sync);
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

  const holdTurn = (turn: number, event: React.PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setScreenWalkInput({ turn });
  };
  const releaseTurn = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    setScreenWalkInput({ turn: 0 });
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-20" data-testid="walkthrough-controls">
      <div
        ref={joystick}
        role="group"
        aria-label={t('editor.walkthrough.joystick')}
        aria-describedby="walkthrough-keyboard-note"
        data-dir="idle"
        className="pointer-events-auto absolute bottom-[calc(max(1rem,env(safe-area-inset-bottom))+3.5rem)] left-[max(1rem,env(safe-area-inset-left))] sm:bottom-[max(1rem,env(safe-area-inset-bottom))] grid size-[88px] touch-none place-items-center rounded-full border-2 border-ink-50/75 bg-ink-950/55 shadow-lg"
        onPointerDown={(event) => {
          activePointer.current = event.pointerId;
          event.currentTarget.setPointerCapture(event.pointerId);
          setJoystick(event);
        }}
        onPointerMove={(event) => {
          if (activePointer.current === event.pointerId) setJoystick(event);
        }}
        onPointerUp={resetJoystick}
        onPointerCancel={resetJoystick}
      >
        <div
          ref={knob}
          className="size-10 rounded-full border border-ink-50 bg-ink-50/70 shadow transition-transform"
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
          className="grid size-12 touch-none place-items-center rounded-full border-2 border-ink-50/75 bg-ink-950/65 text-ink-50 shadow-lg active:bg-ink-700"
          onPointerDown={(event) => holdTurn(1, event)}
          onPointerUp={releaseTurn}
          onPointerCancel={releaseTurn}
        >
          <ChevronLeft aria-hidden />
        </button>
        <button
          ref={run}
          type="button"
          aria-label={t('editor.walkthrough.run')}
          aria-pressed={false}
          className="grid size-12 touch-none place-items-center rounded-full border-2 border-ink-50/75 bg-ink-950/65 text-ink-50 shadow-lg active:bg-ink-700"
          onClick={() => setScreenWalkInput({ run: !screenWalkInput.run })}
        >
          <PersonStanding className="size-5" aria-hidden />
        </button>
        <button
          ref={turnRight}
          type="button"
          aria-label={t('editor.walkthrough.turnRight')}
          aria-pressed={false}
          className="grid size-12 touch-none place-items-center rounded-full border-2 border-ink-50/75 bg-ink-950/65 text-ink-50 shadow-lg active:bg-ink-700"
          onPointerDown={(event) => holdTurn(-1, event)}
          onPointerUp={releaseTurn}
          onPointerCancel={releaseTurn}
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
