import { useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type PlacedItem } from '@keyif/scene-schema';
import { backFaceMidpoint, geometricSize, nearestMountWall, wallsOf } from '@keyif/scene-engine';
import { cn } from '../../lib/cn';
import { type EditorProduct } from '../editor.api';
import { allowedAnchorsOf, recessNoHostKey, surfaceRepickAvailable, useEditorStore } from '../editor.store';

type MountAnchor = 'FLOOR' | 'WALL' | 'SURFACE';
type DisabledCause = 'editor.mount.noWall' | 'editor.recess.noHost' | 'editor.recess.noSpot';
const OPTIONS: readonly MountAnchor[] = ['FLOOR', 'WALL', 'SURFACE'];
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/** Any two allowed FLOOR/WALL/SURFACE anchors offer a switch (CV2-08b E8). */
export function offersMountSwitch(
  item: Pick<PlacedItem, 'anchor'>,
  product: Pick<EditorProduct, 'anchorType' | 'allowedAnchors'>,
): boolean {
  const allowed = allowedAnchorsOf(product);
  return (
    OPTIONS.filter((anchor) => allowed.includes(anchor)).length >= 2 &&
    OPTIONS.includes(item.anchor as MountAnchor)
  );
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
  const options = OPTIONS.filter((anchor) => allowedAnchorsOf(product).includes(anchor));
  const causeFor = (anchor: MountAnchor): DisabledCause | null =>
    anchor === 'WALL' && !wallFits
      ? 'editor.mount.noWall'
      : anchor === 'SURFACE' && !surfaceFits && item.anchor !== 'SURFACE'
        ? recessNoHostKey({ items: items ?? [] }, products, item)
        : null;
  const disabled = (anchor: MountAnchor) => dragging || causeFor(anchor) !== null;
  const reasonFor = (anchor: MountAnchor) => {
    const cause = causeFor(anchor);
    return cause ? t(cause) : null;
  };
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
              tabIndex={checked ? 0 : -1}
              title={why ?? undefined}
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
