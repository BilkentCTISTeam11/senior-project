import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type PlacedItem } from '@keyif/scene-schema';
import { backFaceMidpoint, geometricSize, nearestMountWall, wallsOf } from '@keyif/scene-engine';
import { cn } from '../../lib/cn';
import { type EditorProduct } from '../editor.api';
import { allowedAnchorsOf, useEditorStore } from '../editor.store';

type MountAnchor = 'FLOOR' | 'WALL';
type DisabledCause = 'editor.mount.carriesItems' | 'editor.mount.noWall';
const OPTIONS: readonly MountAnchor[] = ['FLOOR', 'WALL'];
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * CV2-07b D1: the switch is offered for a product whose effective anchors include both the floor
 * and a wall (a TV, a kitchen or vanity cabinet, an awning), while the item is on one of the two.
 */
export function offersMountSwitch(
  item: Pick<PlacedItem, 'anchor'>,
  product: Pick<EditorProduct, 'anchorType' | 'allowedAnchors'>,
): boolean {
  const allowed = allowedAnchorsOf(product);
  return (
    allowed.includes('FLOOR') &&
    allowed.includes('WALL') &&
    (item.anchor === 'FLOOR' || item.anchor === 'WALL')
  );
}

/**
 * "Zemin | Duvar" in the selection toolbar: a two-option radio group (arrow keys move between them,
 * as in any radio group). Short visible labels keep it narrow on a phone; each option's full phrase
 * ("Zemine koy", "Duvara monte et") is its accessible name. Choosing an option switches the item in
 * one undo step. The wall option is disabled when no wall of the room is long enough for the item,
 * both are while other items stand on it (D12) or a drag is in progress; tapping a disabled option
 * says why in a status line.
 */
export function MountSwitch({ item, product }: { item: PlacedItem; product: EditorProduct }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const dragging = useEditorStore((s) => s.dragging);
  const carriesItems = useEditorStore(
    (s) => s.scene?.items.some((candidate) => candidate.parentItemId === item.id) ?? false,
  );
  const setItemAnchor = useEditorStore((s) => s.setItemAnchor);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const reasonId = useId();
  const [notice, setNotice] = useState<{
    itemId: string;
    anchor: MountAnchor;
    cause: DisabledCause;
  } | null>(null);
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
  const cause: DisabledCause | null = carriesItems
    ? 'editor.mount.carriesItems'
    : wallFits
      ? null
      : 'editor.mount.noWall';
  const reason = cause ? t(cause) : null;
  const disabled = (anchor: MountAnchor) =>
    dragging || carriesItems || (anchor === 'WALL' && !wallFits);
  // Only a lasting cause has a reason to show; a drag ends by itself.
  const reasonFor = (anchor: MountAnchor) =>
    carriesItems || (anchor === 'WALL' && !wallFits) ? reason : null;
  const choose = (anchor: MountAnchor) => {
    if (anchor === item.anchor) return;
    if (disabled(anchor)) {
      setNotice(reasonFor(anchor) && cause ? { itemId: item.id, anchor, cause } : null);
      return;
    }
    setNotice(null);
    setItemAnchor(item.id, anchor);
  };
  const label = (anchor: MountAnchor) =>
    anchor === 'FLOOR' ? t('editor.mount.floor') : t('editor.mount.wall');
  const shortLabel = (anchor: MountAnchor) =>
    anchor === 'FLOOR' ? t('editor.mount.floorShort') : t('editor.mount.wallShort');

  return (
    <>
      <div
        role="radiogroup"
        aria-label={t('editor.mount.label')}
        className="flex h-8 items-center overflow-hidden rounded-md border border-ink-200 p-0"
      >
        {OPTIONS.map((anchor, index) => {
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
              aria-describedby={why ? reasonId : undefined}
              tabIndex={checked ? 0 : -1}
              title={why ?? undefined}
              onClick={() => choose(anchor)}
              onKeyDown={(event) => {
                // Only the arrows belong to the radio group; undo, save, delete, rotate and Escape
                // still reach the editor's shortcuts.
                if (!ARROWS.has(event.key)) return;
                event.stopPropagation();
                event.preventDefault();
                // Two options: every arrow key moves to the other one.
                const next = (index + 1) % OPTIONS.length;
                if (disabled(OPTIONS[next]!)) return;
                buttons.current[next]?.focus();
                choose(OPTIONS[next]!);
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
        {reason && (
          <span id={reasonId} className="sr-only">
            {reason}
          </span>
        )}
      </div>
      {notice &&
        notice.itemId === item.id &&
        notice.anchor !== item.anchor &&
        notice.cause === cause &&
        reasonFor(notice.anchor) &&
        !dragging && (
          <p role="status" className="w-full text-center text-[11px] text-warning-600">
            {t(notice.cause)}
          </p>
        )}
    </>
  );
}
