import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type PlacedItem } from '@keyif/scene-schema';
import {
  backFaceMidpoint,
  geometricSize,
  nearestMountWall,
  WALL_VARIANT_CATEGORIES,
  wallMountRefusal,
  wallsOf,
} from '@keyif/scene-engine';
import { cn } from '../../lib/cn';
import { type EditorProduct } from '../editor.api';
import { allowedAnchorsOf, recessNoHostKey, surfaceRepickAvailable, useEditorStore } from '../editor.store';
import { lowestCeilingForWallMount } from '../lowestCeilingOverItem';

type MountAnchor = 'FLOOR' | 'WALL' | 'SURFACE';
type DisabledCause =
  | 'editor.mount.noWall'
  | 'editor.mount.tooDeep'
  | 'editor.mount.tooTall'
  | 'editor.recess.noHost'
  | 'editor.recess.noSpot';
const OPTIONS: readonly MountAnchor[] = ['FLOOR', 'WALL', 'SURFACE'];
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * The options the switch shows (CV2-12a). The allowed anchors, except a WALL the editor hides because the product
 * would hang with its stand visible (a TV without a stand-less variant); plus the item's CURRENT anchor even when it
 * is no longer allowed, so an item saved on a wall it may no longer use keeps a way back ("Zemine indir").
 */
export function mountOptionsOf(
  item: Pick<PlacedItem, 'anchor'>,
  product: Pick<EditorProduct, 'anchorType' | 'allowedAnchors' | 'categorySlug'>,
): { options: MountAnchor[]; stale: boolean } {
  const allowed = allowedAnchorsOf(product);
  const hideWall =
    product.anchorType !== 'WALL' && WALL_VARIANT_CATEGORIES.has(product.categorySlug ?? '');
  return {
    options: OPTIONS.filter(
      (anchor) =>
        (allowed.includes(anchor) && !(anchor === 'WALL' && hideWall)) || anchor === item.anchor,
    ),
    stale: OPTIONS.includes(item.anchor as MountAnchor) && !allowed.includes(item.anchor),
  };
}

/** Any two offered FLOOR/WALL/SURFACE anchors offer a switch (CV2-08b E8); a stale current anchor counts. */
export function offersMountSwitch(
  item: Pick<PlacedItem, 'anchor'>,
  product: Pick<EditorProduct, 'anchorType' | 'allowedAnchors' | 'categorySlug'>,
): boolean {
  return mountOptionsOf(item, product).options.length >= 2 && OPTIONS.includes(item.anchor as MountAnchor);
}

/** Accessible anchor radio group; SURFACE enters a deferred host pick. */
export function MountSwitch({ item, product }: { item: PlacedItem; product: EditorProduct }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const dragging = useEditorStore((s) => s.dragging);
  const items = useEditorStore((s) => s.scene?.items);
  const products = useEditorStore((s) => s.products);
  const setItemAnchor = useEditorStore((s) => s.setItemAnchor);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const reasonId = useId();
  const [notice, setNotice] = useState<{
    itemId: string;
    anchor: MountAnchor;
    cause: DisabledCause;
  } | null>(null);
  // A recessed product offers SURFACE only while some root has a placeable spot (ordinary products: always true).
  // Not asked mid-drag, and only recomputed when the scene, products or this item's pose change.
  const surfaceFits = useMemo(
    () =>
      dragging || !room || !items
        ? true
        : surfaceRepickAvailable({ room, scene: { items }, products }, item),
    [dragging, room, items, products, item],
  );
  if (!offersMountSwitch(item, product)) return null;

  const size = geometricSize(product);
  const wallFits =
    item.anchor === 'WALL' ||
    (room !== null &&
      nearestMountWall(
        wallsOf(room.floorPolygon),
        [item.position.x, item.position.z],
        backFaceMidpoint(item.position.x, item.position.z, item.rotationY, size.depth),
        size.width,
      ) !== null);
  const { options, stale } = mountOptionsOf(item, product);
  // CV2-12a wall guard: a rule-granted wall is refused for a deep or tall product (the TV is hidden above).
  const refusal =
    room && item.anchor !== 'WALL'
      ? wallMountRefusal(
          product,
          product.categorySlug,
          size,
          // CV2-23 C0d: the lowest ceiling over the item's footprint (its size is known here).
          lowestCeilingForWallMount(room, item, size),
        )
      : { ok: true as const };
  const causeFor = (anchor: MountAnchor): DisabledCause | null =>
    anchor === 'WALL' && !refusal.ok && (refusal.reason === 'tooDeep' || refusal.reason === 'tooTall')
      ? `editor.mount.${refusal.reason}`
      : anchor === 'WALL' && !wallFits
      ? 'editor.mount.noWall'
      : anchor === 'SURFACE' && !surfaceFits && item.anchor !== 'SURFACE'
        ? recessNoHostKey({ items: items ?? [] }, products, item)
        : null;
  const disabled = (anchor: MountAnchor) => dragging || causeFor(anchor) !== null;
  const reasonFor = (anchor: MountAnchor) => {
    const cause = causeFor(anchor);
    return cause ? t(cause) : null;
  };
  // A stale item already on the floor (a TV saved there) has nothing to lower: only the hint stays.
  const floorTarget =
    stale && item.anchor !== 'FLOOR' && options.includes('FLOOR') && !disabled('FLOOR');
  const reasons = options.flatMap((anchor) => {
    const cause = causeFor(anchor);
    return cause ? [{ anchor, cause, text: t(cause) }] : [];
  });
  const choose = (anchor: MountAnchor) => {
    if (anchor === item.anchor) return;
    if (disabled(anchor)) {
      const cause = causeFor(anchor);
      setNotice(!dragging && cause ? { itemId: item.id, anchor, cause } : null);
      return;
    }
    setNotice(null);
    setItemAnchor(item.id, anchor);
  };
  const label = (anchor: MountAnchor) =>
    anchor === 'SURFACE'
      ? t('editor.surface.mount')
      : anchor === 'FLOOR'
        ? t('editor.mount.floor')
        : t('editor.mount.wall');
  const shortLabel = (anchor: MountAnchor) =>
    anchor === 'SURFACE'
      ? t('editor.surface.short')
      : anchor === 'FLOOR'
        ? t('editor.mount.floorShort')
        : t('editor.mount.wallShort');

  return (
    <>
      <div
        role="radiogroup"
        aria-label={t('editor.mount.label')}
        className="flex h-8 items-center overflow-hidden rounded-md border border-ink-200 p-0"
      >
        {options.map((anchor, index) => {
          const checked = item.anchor === anchor;
          const off = disabled(anchor);
          const why = off ? reasonFor(anchor) : null;
          const staleHint = stale && checked ? t('editor.mount.notOffered') : undefined;
          return (
            <button
              key={anchor}
              ref={(element) => {
                buttons.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={label(anchor)}
              // aria-disabled, not disabled: the option stays tappable so it can say why.
              aria-disabled={off || undefined}
              aria-describedby={why ? `${reasonId}-${anchor}` : undefined}
              data-stale={stale && checked ? 'true' : undefined}
              tabIndex={checked ? 0 : -1}
              title={why ?? staleHint}
              onClick={() => choose(anchor)}
              onKeyDown={(event) => {
                // Only the arrows belong to the radio group; undo, save, delete, rotate and Escape
                // still reach the editor's shortcuts.
                if (!ARROWS.has(event.key)) return;
                event.stopPropagation();
                event.preventDefault();
                // Arrow direction follows the currently offered options.
                const next =
                  (index +
                    (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) +
                    options.length) %
                  options.length;
                if (disabled(options[next]!)) return;
                buttons.current[next]?.focus();
                choose(options[next]!);
              }}
              className={cn(
                'h-full min-w-8 whitespace-nowrap px-2 text-xs font-medium transition-colors',
                checked ? 'bg-emerald-500 text-white' : 'text-ink-700 hover:bg-ink-100',
                off && 'cursor-not-allowed opacity-50 hover:bg-transparent',
              )}
            >
              {shortLabel(anchor)}
            </button>
          );
        })}
        {reasons.map((entry) => (
          <span key={entry.anchor} id={`${reasonId}-${entry.anchor}`} className="sr-only">
            {entry.text}
          </span>
        ))}
      </div>
      {stale && (
        <div className="flex w-full flex-wrap items-center justify-center gap-2 text-[11px] text-warning-600">
          <p role="status" data-testid="mount-not-offered">
            {t('editor.mount.notOffered')}
          </p>
          {floorTarget && (
            <button
              type="button"
              data-testid="mount-lower-to-floor"
              className="min-h-9 rounded-md border border-ink-200 px-2 text-xs font-medium text-ink-700 hover:bg-ink-100"
              onClick={() => setItemAnchor(item.id, 'FLOOR')}
            >
              {t('editor.mount.lowerToFloor')}
            </button>
          )}
        </div>
      )}
      {notice &&
        notice.itemId === item.id &&
        notice.anchor !== item.anchor &&
        notice.cause === causeFor(notice.anchor) &&
        !dragging && (
          <p role="status" className="w-full text-center text-[11px] text-warning-600">
            {t(notice.cause)}
          </p>
        )}
    </>
  );
}
