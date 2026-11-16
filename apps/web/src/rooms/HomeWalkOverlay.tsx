import { useTranslation } from 'react-i18next';
import { WalkthroughControls } from '../editor/chrome/WalkthroughControls';

/**
 * P3-7 S11d: the HTML over the canvas while walking: a top bar (Çık, Başa dön, "Kata git" for a lift, where the walker is and on which level), a
 * horizontal strip of 44 px room buttons (the always-there way to jump: a room the scan gave no door to is reached through it, spec Rev 2 item 6) and
 * the editor's touch controls (joystick, turn buttons, run), reused read-only. It carries `data-pose` / `data-yaw` (written by the frame loop).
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

const bar = 'pointer-events-auto rounded-xl bg-white/90 p-1.5 shadow-sm ring-1 ring-ink-200 backdrop-blur-sm';
const button = 'inline-flex min-h-11 items-center rounded-lg border border-ink-200 bg-white px-3 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';

export function HomeWalkOverlay({ rootRef, rooms, showLevels, currentId, currentName, levelName, onStair, lifts, onTeleport, onExit, onReset }: Props) {
  const { t } = useTranslation();
  return (
    <div ref={rootRef} data-testid="walk-overlay" data-pose="" data-yaw="" role="group" aria-label={t('homes.overview.walkLabel')} className="pointer-events-none absolute inset-0 z-30">
      <div className="pointer-events-none flex flex-col gap-1.5 p-2">
        <div className={`${bar} flex flex-wrap items-center gap-1.5`}>
          <button type="button" data-testid="walk-exit" className={button} onClick={onExit}>{t('homes.overview.walkExit')}</button>
          <button type="button" data-testid="walk-reset" className={button} onClick={onReset}>{t('homes.overview.walkReset')}</button>
          {lifts.map((l) => (
            <button key={l.connectionId} type="button" data-testid={`walk-lift-${l.connectionId}`} className={button} onClick={() => onTeleport(l.toSpaceId)}>
              {t('homes.overview.walkLift', { name: l.toLevelName })}
            </button>
          ))}
          <p data-testid="walk-status" role="status" aria-live="polite" className="min-w-0 flex-1 truncate px-1 text-sm font-semibold text-ink-950">
            {t(onStair ? 'homes.overview.walkOnStair' : 'homes.overview.walkHere', { room: currentName, level: levelName })}
          </p>
          <span data-testid="walk-level" className="rounded-full bg-ink-950 px-2.5 py-1 text-xs font-semibold text-white">{t('homes.overview.walkLevel', { name: levelName })}</span>
        </div>
        <div className={bar}>
          <h2 className="px-1 text-xs font-semibold text-ink-700">{t('homes.overview.walkRooms')}</h2>
          <ul data-testid="walk-rooms" className="flex gap-1.5 overflow-x-auto pb-0.5">
            {rooms.map((r) => (
              <li key={r.id} className="shrink-0">
                <button
                  type="button"
                  data-testid={`walk-room-${r.id}`}
                  aria-current={r.id === currentId ? 'true' : undefined}
                  className={`${button} ${r.id === currentId ? 'border-emerald-500 bg-emerald-50' : ''}`}
                  onClick={() => onTeleport(r.id)}
                >
                  {r.name}{showLevels && <span className="ml-1 text-xs font-normal text-ink-500">{r.levelName}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <p className="w-fit max-w-full rounded bg-white/75 px-1.5 py-0.5 text-[11px] leading-snug text-ink-700">{t('homes.overview.walkHint')}</p>
      </div>
      <WalkthroughControls />
    </div>
  );
}
