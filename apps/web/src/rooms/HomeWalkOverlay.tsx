import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WalkthroughControls } from '../editor/chrome/WalkthroughControls';

/**
 * P3-7 S11d: the HTML over the canvas while walking, kept small so the view stays the view: ONE slim top row (Çık, Başa dön, where the walker is and
 * on which level, the level chip, "Odalar"), the room list collapsed behind "Odalar" into a sheet of 44 px buttons that closes after a pick (the
 * always-there way to jump: a room the scan gave no door to is reached through it, spec Rev 2 item 6; "Kata git" for a lift lives in the sheet), a
 * key / touch hint that shows for a few seconds on entry only, and the editor's touch controls (joystick, turn buttons, run), reused read-only.
 * Safe areas of a phone are respected. It carries `data-pose` / `data-yaw` (written by the frame loop).
 */
export interface WalkRoomEntry {
  id: string;
  name: string;
  levelName: string;
}
export interface WalkLiftEntry {
  connectionId: string;
  toSpaceId: string;
  toLevelName: string;
}

interface Props {
  rootRef: React.RefObject<HTMLDivElement | null>;
  rooms: readonly WalkRoomEntry[];
  /** More than one level: the strip names the level next to each room. */
  showLevels: boolean;
  currentId: string | null;
  currentName: string;
  levelName: string;
  onStair: boolean;
  lifts: readonly WalkLiftEntry[];
  onTeleport: (spaceId: string) => void;
  onExit: () => void;
  onReset: () => void;
}

/** How long the entry hint stays (ms). */
export const WALK_HINT_MS = 4000;

/** A device with no hover and a coarse pointer only (a phone or tablet): it gets the touch hint, never the key hint. */
export function isTouchOnly(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  } catch {
    return false;
  }
}

const bar = 'pointer-events-auto rounded-xl bg-white/90 p-1 shadow-sm ring-1 ring-ink-200 backdrop-blur-sm';
const button = 'inline-flex min-h-11 shrink-0 items-center rounded-lg border border-ink-200 bg-white px-2.5 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';

export function HomeWalkOverlay({ rootRef, rooms, showLevels, currentId, currentName, levelName, onStair, lifts, onTeleport, onExit, onReset }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState(true);
  const [touch] = useState(isTouchOnly);
  const sheetId = useId();

  // The hint is for the first seconds only (a new walk mounts a new overlay).
  useEffect(() => {
    const timer = setTimeout(() => setHint(false), WALK_HINT_MS);
    return () => clearTimeout(timer);
  }, []);
  // Escape closes the sheet first (the walk's own Escape = leave only runs when no sheet is open): captured before the walk's key handler.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const pick = (spaceId: string) => {
    setOpen(false);
    onTeleport(spaceId);
  };

  return (
    <div ref={rootRef} data-testid="walk-overlay" data-pose="" data-yaw="" role="group" aria-label={t('homes.overview.walkLabel')} className="pointer-events-none absolute inset-0 z-30">
      <div className="pointer-events-none flex flex-col items-start gap-1.5 pl-[max(0.5rem,env(safe-area-inset-left))] pr-[max(0.5rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))]">
        <div data-testid="walk-bar" className={`${bar} flex w-full items-center gap-1`}>
          <button type="button" data-testid="walk-exit" className={button} onClick={onExit}>{t('homes.overview.walkExit')}</button>
          <button type="button" data-testid="walk-reset" className={button} onClick={onReset}>{t('homes.overview.walkReset')}</button>
          <p data-testid="walk-status" role="status" aria-live="polite" className="min-w-0 flex-1 truncate px-1 text-sm font-semibold text-ink-950">
            {t(onStair ? 'homes.overview.walkOnStair' : 'homes.overview.walkHere', { room: currentName, level: levelName })}
          </p>
          <span data-testid="walk-level" className="hidden shrink-0 rounded-full bg-ink-950 px-2.5 py-1 text-xs font-semibold text-white sm:inline">{t('homes.overview.walkLevel', { name: levelName })}</span>
          <button type="button" data-testid="walk-rooms-toggle" aria-expanded={open} aria-controls={sheetId} className={`${button} ${open ? 'border-emerald-500 bg-emerald-50' : ''}`} onClick={() => setOpen((v) => !v)}>
            {t('homes.overview.walkRooms')}
          </button>
        </div>
        {open && (
          <div id={sheetId} data-testid="walk-rooms-sheet" role="group" aria-label={t('homes.overview.walkRooms')} className={`${bar} max-h-[min(60dvh,26rem)] w-[min(20rem,100%)] overflow-y-auto overscroll-contain p-1.5`}>
            {lifts.length > 0 && (
              <div className="mb-1.5 flex flex-col gap-1">
                {lifts.map((l) => (
                  <button key={l.connectionId} type="button" data-testid={`walk-lift-${l.connectionId}`} className={`${button} w-full justify-start`} onClick={() => pick(l.toSpaceId)}>
                    {t('homes.overview.walkLift', { name: l.toLevelName })}
                  </button>
                ))}
              </div>
            )}
            <ul data-testid="walk-rooms" className="flex flex-col gap-1">
              {rooms.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    data-testid={`walk-room-${r.id}`}
                    aria-current={r.id === currentId ? 'true' : undefined}
                    className={`${button} w-full justify-between gap-2 ${r.id === currentId ? 'border-emerald-500 bg-emerald-50' : ''}`}
                    onClick={() => pick(r.id)}
                  >
                    <span className="truncate">{r.name}</span>
                    {showLevels && <span className="shrink-0 text-xs font-normal text-ink-500">{r.levelName}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {hint && !open && (
          <p data-testid="walk-hint" className="w-fit max-w-full rounded bg-white/80 px-2 py-1 text-xs leading-snug text-ink-700">{t(touch ? 'homes.overview.walkHintTouch' : 'homes.overview.walkHint')}</p>
        )}
      </div>
      <WalkthroughControls />
    </div>
  );
}
