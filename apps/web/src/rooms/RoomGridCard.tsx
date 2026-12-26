import { ChevronDown } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { RoomDetails, type RoomActions } from './RoomDetails';
import { RoomPicture } from './RoomPicture';
import type { DesignView, RoomView } from './rooms.api';

/**
 * One room in the grid view: a square picture that opens it, and a disclosure for everything else. The panel is a
 * full-width grid item next to its card; the grid's dense flow keeps the card's row filled above it.
 */
export function RoomGridCard({ room, roomDesigns, meta, actions, openReady, onOpen }: {
  room: RoomView;
  roomDesigns: DesignView[];
  meta: string;
  actions: RoomActions;
  openReady: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const [chosen, setExpanded] = useState<boolean | null>(null);
  // While placing a product, a room with several designs shows them at once, as the list view does.
  const expanded = chosen ?? (Boolean(actions.place) && roomDesigns.length > 1);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const openLabel = t(actions.place ? 'placement.here' : 'rooms.list.open');
  return (
    <>
      <div
        data-testid={`room-card-${room.id}`}
        className={cn('flex min-w-0 flex-col rounded-xl border bg-ink-50 p-2', expanded ? 'border-ink-950' : 'border-ink-200')}
      >
        <button
          type="button"
          aria-label={`${openLabel}: ${room.name}`}
          aria-disabled={!openReady || undefined}
          onClick={onOpen}
          className="group relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg bg-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
        >
          <RoomPicture room={room} designs={roomDesigns} planWidth={200} planHeight={200} planClassName="size-full" />
          <span className="absolute bottom-2 right-2 max-w-[calc(100%-1rem)] truncate rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white group-hover:bg-emerald-600">
            {openLabel}
          </span>
        </button>
        <h2 id={`${id}-name`} title={room.name} className="mt-2 truncate text-sm font-semibold">{room.name}</h2>
        <p className="mt-0.5 text-xs text-ink-500">{meta}</p>
        <button
          ref={toggle}
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? `${id}-panel` : undefined}
          aria-describedby={`${id}-name`}
          onClick={() => setExpanded(!expanded)}
          className="mt-auto flex min-h-11 items-center justify-center gap-1 rounded-lg text-xs font-semibold text-ink-700 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-500 md:min-h-9"
        >
          {t('rooms.list.manage')}
          <ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', expanded && 'rotate-180')} aria-hidden />
        </button>
      </div>
      {expanded && (
        <div
          id={`${id}-panel`}
          role="region"
          aria-label={room.name}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            setExpanded(false);
            toggle.current?.focus();
          }}
          className="col-span-full min-w-0 rounded-xl border border-ink-950 bg-ink-50 p-3"
        >
          <p className="mb-2 truncate text-sm font-semibold">{room.name}</p>
          <RoomDetails room={room} roomDesigns={roomDesigns} actions={actions} />
        </div>
      )}
    </>
  );
}
