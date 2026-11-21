import { dropOf, dropRange, geometricSize } from '@keyif/scene-engine';
import { type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { dropCm } from './dropHandle';

const shownCm = (room: RoomDocument, item: PlacedItem, product: EditorProduct) =>
  dropCm(dropOf(room, item, geometricSize(product)));

/**
 * Task 61-D: "Sarkma" in the selection toolbar of a chandelier/pendant — the accessible value of the orange drop
 * handle. Same commit rules as the wall items' height field: Enter/blur commits (one undo entry), Escape cancels,
 * arrow keys step through the native number input. The store clamps and snaps (`setItemDrop`).
 *
 * Review A-S4: the whole control is a `<label>` with a visible "Sarkma"; the range "0–N cm" is a described-by hint; when
 * the stored drop differs from what was typed (clamped to the maximum, or snapped flush) a polite live node says so.
 * Review N4: after a move onto a raised floor the current drop can exceed the new maximum; the native `max` then follows
 * the shown value, so the field never shows an invalid (`rangeOverflow`) value, and the next commit clamps it.
 */
export function DropInput({ item, product }: { item: PlacedItem; product: EditorProduct }) {
  const room = useEditorStore((s) => s.room);
  // A-S4: nothing to edit without a room (no ceiling to hang from).
  if (!room) return null;
  return <DropField room={room} item={item} product={product} />;
}

function DropField({ room, item, product }: { room: RoomDocument; item: PlacedItem; product: EditorProduct }) {
  const { t } = useTranslation();
  const setItemDrop = useEditorStore((s) => s.setItemDrop);
  const valueCm = shownCm(room, item, product);
  const value = String(valueCm);
  const [draft, setDraft] = useState(value);
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  const hintId = useId();
  const rangeMax = dropCm(dropRange(room, item, geometricSize(product)).max);
  // N4: never below the value on show (a drop kept across a move can exceed the new range until it is edited).
  const max = Math.max(rangeMax, valueCm);

  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(value);
  }, [value]);

  const current = () => useEditorStore.getState().scene?.items.find((i) => i.id === item.id);
  const settledCm = () => {
    const s = useEditorStore.getState();
    return s.room ? shownCm(s.room, current() ?? item, product) : valueCm;
  };
  const commit = () => {
    if (!current()) return;
    if (edited.current) {
      edited.current = false;
      const raw = draft.trim();
      const centimetres = raw ? Number(raw.replace(',', '.')) : NaN;
      if (Number.isFinite(centimetres)) {
        setItemDrop(item.id, centimetres / 100);
        const stored = settledCm();
        // A-S4: tell a screen reader when the store did not keep the typed value.
        setNotice(
          Math.round(centimetres) === stored
            ? ''
            : centimetres > stored && stored >= rangeMax
              ? t('editor.roomHeight.dropClamped', { max: stored })
              : t('editor.roomHeight.dropAdjusted', { cm: stored }),
        );
      }
    }
    setDraft(String(settledCm()));
  };

  return (
    <label
      className="flex h-8 cursor-text items-center gap-1 rounded-md border border-ink-200 px-2 text-ink-700 focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-500/40"
      data-testid="drop-field"
    >
      <span aria-hidden="true" className="text-[11px] font-medium text-ink-700">
        {t('editor.roomHeight.dropWord')}
      </span>
      <input
        ref={input}
        type="number"
        inputMode="numeric"
        step={1}
        min={0}
        max={max}
        aria-label={t('editor.roomHeight.dropLabel')}
        aria-describedby={hintId}
        data-testid="drop-input"
        value={draft}
        onChange={(event) => {
          edited.current = true;
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            edited.current = false;
            setDraft(String(settledCm()));
            event.currentTarget.blur();
          }
        }}
        className="w-10 pointer-coarse:w-16 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        cm
      </span>
      <span id={hintId} className="sr-only">
        {t('editor.roomHeight.dropHint', { min: 0, max: rangeMax })}
      </span>
      <span role="status" aria-live="polite" className="sr-only" data-testid="drop-notice">
        {notice}
      </span>
    </label>
  );
}
