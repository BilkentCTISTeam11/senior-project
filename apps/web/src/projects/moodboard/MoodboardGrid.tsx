import { ImageOff } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { DisplayOnlyBadge } from '../../components/catalog/DisplayOnlyBadge';
import { IndicativeBadge } from '../../components/catalog/IndicativeBadge';
import { cn } from '../../lib/cn';
import type { Tile } from './moodboard.api';
import type { TileFacts } from './tileFacts';
import type { Remark } from './usePictures';

const SCOPE = 'projects.moodboard';

/** How a tile is called: by what is on it, otherwise by its kind. */
export function tileName(t: (key: string) => string, tile: Tile, facts: TileFacts): string {
  if (facts.name) return facts.name;
  if (tile.kind === 'COLOR') return tile.text ?? tile.colorHex!;
  if (tile.kind === 'PHOTO' && tile.text) return tile.text;
  return t(`${SCOPE}.kinds.${tile.kind}`);
}

/** The picture, colour or note of a tile. `small`: beside the title of its form. */
export function TileSurface({ tile, image, small }: { tile: Tile; image: string | null; small?: boolean }) {
  const box = cn('w-full bg-ink-100', small ? 'size-12 shrink-0 rounded-lg border border-ink-200' : 'aspect-[4/3] rounded-t-xl');
  if (tile.kind === 'COLOR') return <span className={cn('block', box)} style={{ background: tile.colorHex! }} />;
  if (tile.kind === 'NOTE')
    return <p className={cn(box, 'overflow-hidden whitespace-pre-line break-words p-3 text-sm', small && 'p-1 text-[6px] leading-tight')} aria-hidden={small}><span className={small ? '' : 'line-clamp-5'}>{tile.text}</span></p>;
  const url = tile.photo?.url ?? image;
  if (url) return <img src={url} alt="" loading="lazy" className={cn(box, 'object-cover')} />;
  return <span className={cn(box, 'flex items-center justify-center text-ink-300')}><ImageOff className="size-5" aria-hidden /></span>;
}

export interface BoardTile {
  tile: Tile;
  facts: TileFacts;
  /** What the designer should look at after a lost answer. */
  remark?: Remark;
}

/**
 * PRO-V1-24: the tiles of a moodboard as a list of equal cards. `actions` stand under a card and `below` follows its row over the full width; without
 * them (the client's page) nothing can be changed. What only the designer may see comes in `facts`.
 */
export function MoodboardGrid({ tiles, label, framed, actions, below }: {
  tiles: readonly BoardTile[];
  label: string;
  /** The card whose form is open. */
  framed?: string | null;
  actions?: (tile: BoardTile, place: number) => ReactNode;
  below?: (tile: BoardTile, place: number) => ReactNode;
}) {
  return (
    <ul aria-label={label} className="grid grid-flow-row-dense grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {tiles.map((item, at) => (
        <Fragment key={item.tile.id}>
          <li
            data-testid={`moodboard-tile-${item.tile.id}`}
            className={cn('flex min-w-0 flex-col rounded-xl border bg-white', framed === item.tile.id ? 'border-emerald-500 ring-2 ring-emerald-500' : 'border-ink-200')}
          >
            <TileBody {...item} />
            {actions && <div className="flex justify-between border-t border-ink-200">{actions(item, at)}</div>}
          </li>
          {below?.(item, at)}
        </Fragment>
      ))}
    </ul>
  );
}

function TileBody({ tile, facts, remark }: BoardTile) {
  const { t } = useTranslation();
  const name = tileName(t, tile, facts);
  return (
    <>
      {tile.photo ? (
        <a href={tile.photo.url} target="_blank" rel="noreferrer" aria-label={t(`${SCOPE}.openPhoto`, { name })}><TileSurface tile={tile} image={null} /></a>
      ) : (
        <TileSurface tile={tile} image={facts.image} />
      )}
      <div className="flex-1 space-y-0.5 p-3 text-sm">
        <p className="line-clamp-3 break-words font-semibold">
          {facts.slug ? <Link to={`/p/${facts.slug}`} className="hover:underline">{name}</Link> : name}
        </p>
        {tile.kind === 'COLOR' && tile.text && <p className="text-ink-500">{tile.colorHex}</p>}
        {tile.kind === 'EXTERNAL' && <p className="text-ink-500">{t(`${SCOPE}.kinds.EXTERNAL`)}</p>}
        {facts.vendor && <p className="break-words text-ink-500">{facts.vendor}</p>}
        {facts.variant && <p className="break-words text-ink-500">{facts.variant}</p>}
        {facts.price && (
          <p>
            {facts.price}
            {facts.mark === 'displayOnly' && <DisplayOnlyBadge />}
            {facts.mark === 'indicative' && <IndicativeBadge />}
          </p>
        )}
        {facts.notice && <p className="font-medium text-warning-600">{t(`${SCOPE}.notices.${facts.notice}`)}</p>}
        {remark && <p className="font-medium text-warning-600">{t(`${SCOPE}.remarks.${remark}`)}</p>}
        {!tile.clientVisible && <p className="text-xs font-medium text-ink-500">{t(`${SCOPE}.hidden`)}</p>}
      </div>
    </>
  );
}

/** The colours of the board once more, side by side. */
export function Palette({ tiles }: { tiles: readonly Tile[] }) {
  const { t } = useTranslation();
  const colors = tiles.filter((i) => i.kind === 'COLOR');
  if (colors.length === 0) return null;
  return (
    <ul aria-label={t(`${SCOPE}.palette`)} data-testid="moodboard-palette" className="flex flex-wrap gap-3">
      {colors.map((i) => (
        <li key={i.id} className="w-20 min-w-0 text-xs">
          <span className="block h-12 rounded-lg border border-ink-200" style={{ background: i.colorHex! }} />
          {i.text && <span className="mt-1 block truncate font-medium">{i.text}</span>}
          <span className="block text-ink-500">{i.colorHex}</span>
        </li>
      ))}
    </ul>
  );
}
