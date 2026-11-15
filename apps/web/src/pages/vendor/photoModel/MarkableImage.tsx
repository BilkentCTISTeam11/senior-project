import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cn } from '../../../lib/cn';
import type { MarkRect } from '../../../vendor/photoModel.api';
import { clientToShare, contentBox, dragLongEnough, nudgeRect, type Point, presetRect, rectBetween, rectOnElement, rotationOf, type Size } from './markGeometry';
import { usePhotoModelText } from './photoModelText';

/** The box every compared picture is shown in: square, the picture letterboxed in it (`object-fit: contain`). */
const UNIT: Size = { width: 1, height: 1 };
const same = (a: MarkRect | null, b: MarkRect | null) => a !== null && b !== null && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/**
 * OC-10a part 12: one picture of the compare view (a photo or a render) that can carry one rectangle.
 *
 *   - With a pointer (mouse, touch, pen): turn on "mark a region" (review major 4: until then a finger scrolls the page
 *     over the picture as over any picture), then drag; while it is on the layer captures the pointer and takes no touch
 *     scrolling (`touch-action: none`). A drag shorter than 24 CSS px on a side is no mark; a drawn mark turns it off.
 *   - Without one: a 3 × 3 grid of regions puts a mark, the arrow keys move the focused mark and Shift with the arrow
 *     keys resizes it, Delete removes it; "remove the mark" does the same with a button.
 *   - The rectangle is in shares of the picture as it is shown: `markGeometry.ts` accounts for the letterbox, a rotation
 *     and the scroll; the device pixel ratio never enters.
 * While `enabled` is false the picture shows the mark (if any) and takes no input.
 */
export function MarkableImage({
  src,
  alt,
  target,
  mark,
  enabled,
  onChange,
  placeholder,
  testId,
}: {
  /** An object URL of the picture; null shows `placeholder` instead (a photo this page cannot show), never a mark. */
  src: string | null;
  alt: string;
  /** What the picture is, in words ("Fotoğraf", "Model görüntüsü"), for the controls' names. */
  target: string;
  mark: MarkRect | null;
  enabled: boolean;
  onChange: (rect: MarkRect | null) => void;
  placeholder?: ReactNode;
  testId?: string;
}) {
  const text = usePhotoModelText();
  const hintId = useId();
  const image = useRef<HTMLImageElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [drag, setDrag] = useState<{ pointerId: number; start: Point; current: Point; startClient: Point } | null>(null);
  // Review major 4: the picture scrolls like any picture until the vendor turns drawing on; a drawn mark turns it off.
  const [drawing, setDrawing] = useState(false);
  // A region chosen with a key: its mark takes the focus once it is drawn, so the arrow keys move it next.
  const focusMark = useRef(false);
  useEffect(() => {
    if (focusMark.current && mark) {
      focusMark.current = false;
      box.current?.focus();
    }
  }, [mark]);

  const shareAt = (event: PointerEvent<HTMLDivElement>): Point => {
    const element = event.currentTarget;
    const img = image.current;
    const size = img && img.naturalWidth > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : natural ?? UNIT;
    // A turned ancestor turns the layer too: the turns add up along the way to the document.
    let rotation = 0;
    for (let node: Element | null = element; node && typeof getComputedStyle === 'function'; node = node.parentElement) rotation += rotationOf(getComputedStyle(node).transform);
    return clientToShare(
      { x: event.clientX, y: event.clientY },
      { rect: element.getBoundingClientRect(), layout: { width: element.offsetWidth || element.getBoundingClientRect().width, height: element.offsetHeight || element.getBoundingClientRect().height }, rotationDeg: rotation },
      size,
      'contain',
    );
  };

  // While a drag is still a tap the mark before stays on screen.
  const drawn = (drag ? rectBetween(drag.start, drag.current) : null) ?? mark;
  const picture = contentBox(UNIT, natural ?? UNIT, 'contain');
  const position = drawn ? rectOnElement(drawn, picture, UNIT) : null;
  const markable = enabled && src !== null;
  const drawable = markable && drawing;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!mark || !enabled) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      onChange(null);
      return;
    }
    const next = nudgeRect(mark, event.key, { resize: event.shiftKey });
    if (!next) return;
    event.preventDefault();
    onChange(next);
  };

  return (
    <div className="space-y-2" data-testid={testId} data-marked={mark ? 'true' : undefined}>
      <div className="relative aspect-square w-full max-w-[512px] overflow-hidden rounded-[10px] bg-ink-100">
        {src ? (
          <img
            ref={image}
            src={src}
            alt={alt}
            draggable={false}
            decoding="async"
            onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            className="absolute inset-0 size-full select-none object-contain"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-ink-700">{placeholder}</div>
        )}
        <div
          data-mark-layer
          data-drawing={drawable || undefined}
          className={cn('absolute inset-0', drawable && 'cursor-crosshair touch-none')}
          onPointerDown={(event) => {
            if (!drawable || (event.pointerType === 'mouse' && event.button !== 0)) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const at = shareAt(event);
            setDrag({ pointerId: event.pointerId, start: at, current: at, startClient: { x: event.clientX, y: event.clientY } });
          }}
          onPointerMove={(event) => {
            if (!drag || drag.pointerId !== event.pointerId) return;
            const at = shareAt(event);
            setDrag((current) => (current ? { ...current, current: at } : current));
          }}
          onPointerUp={(event) => {
            if (!drag || drag.pointerId !== event.pointerId) return;
            const rect = dragLongEnough(drag.startClient, { x: event.clientX, y: event.clientY }) ? rectBetween(drag.start, shareAt(event)) : null;
            setDrag(null);
            // A tap, a line or a short swipe is no mark: the one before stays.
            if (rect) {
              onChange(rect);
              setDrawing(false);
            }
          }}
          onPointerCancel={() => setDrag(null)}
        >
          {position && (
            <div
              ref={box}
              role={mark && enabled ? 'group' : undefined}
              aria-label={mark && enabled ? text('mark.box', { target }) ?? undefined : undefined}
              aria-describedby={mark && enabled ? hintId : undefined}
              tabIndex={mark && enabled ? 0 : undefined}
              onKeyDown={onKeyDown}
              data-mark-rect={drawn ? `${drawn.x},${drawn.y},${drawn.w},${drawn.h}` : undefined}
              style={position}
              className="absolute rounded-[4px] border-2 border-emerald-500 bg-emerald-500/15 outline-offset-2 focus-visible:outline-2 focus-visible:outline-emerald-700"
            />
          )}
        </div>
      </div>
      {markable && (
        <div className="flex flex-wrap items-start gap-3">
          <div role="group" aria-label={text('mark.gridFor', { target }) ?? undefined} className="grid grid-cols-3 gap-1">
            {Array.from({ length: 9 }, (_, cell) => {
              const label = text(`mark.cell.${cell}`);
              return (
                <button
                  key={cell}
                  type="button"
                  aria-label={label ? `${target}: ${label}` : undefined}
                  aria-pressed={same(mark, presetRect(cell))}
                  disabled={!label}
                  onClick={() => {
                    focusMark.current = true;
                    onChange(presetRect(cell));
                    // The same cell again: the mark does not change, so focus it now.
                    if (same(mark, presetRect(cell))) box.current?.focus();
                  }}
                  className={cn(
                    'size-11 rounded-[6px] border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
                    same(mark, presetRect(cell)) ? 'border-emerald-600 bg-emerald-500/30' : 'border-ink-200 bg-white hover:bg-ink-100',
                  )}
                />
              );
            })}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <button
              type="button"
              aria-pressed={drawing}
              aria-label={text('mark.drawFor', { target }) ?? undefined}
              data-mark-draw
              onClick={() => setDrawing((on) => !on)}
              className={cn(
                'min-h-11 rounded-[9px] border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500',
                drawing ? 'border-emerald-600 bg-emerald-500/20 text-ink-950' : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100',
              )}
            >
              {text('mark.draw')}
            </button>
            {drawing && <p role="status" className="text-xs text-ink-700">{text('mark.drawing')}</p>}
            <p id={hintId} className="text-xs text-ink-500">{text('mark.keys')}</p>
            <button
              type="button"
              disabled={!mark}
              onClick={() => onChange(null)}
              aria-label={text('mark.clearFor', { target }) ?? undefined}
              className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100 disabled:cursor-not-allowed disabled:text-ink-300"
            >
              {text('mark.clearFor', { target })}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
