interface Point {
  pointerId: number;
  clientX: number;
  clientY: number;
  pointerType: string;
  button: number;
}
/** Picking owns a tap's click only; native orbit/pinch still sees all pointer events. */
export function surfacePointerHandlers(
  isPicking: () => boolean,
  preview: (point: Point, options: { hover: boolean }) => void,
  commit: () => void = () => {},
) {
  const down = new Map<number, { x: number; y: number; eligible: boolean }>();
  // The commit ends the pick before the browser sends this tap's click: that click is still ours.
  let tapped = false;
  return {
    start(event: Point) {
      tapped = false;
      if (!isPicking() || event.button !== 0) return;
      down.set(event.pointerId, { x: event.clientX, y: event.clientY, eligible: true });
      if (down.size > 1) for (const point of down.values()) point.eligible = false;
    },
    move(event: Point) {
      const start = down.get(event.pointerId);
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5)
        start.eligible = false;
      if (isPicking() && !down.size && event.pointerType !== 'touch')
        preview(event, { hover: true });
    },
    end(event: Point) {
      const start = down.get(event.pointerId);
      down.delete(event.pointerId);
      if (
        !isPicking() ||
        !start?.eligible ||
        down.size ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
      )
        return;
      preview(event, { hover: false }); // select/explain on pointerup
      tapped = true;
      commit(); // a tap on a valid spot puts the item there; the banner button and Enter stay for the arrow keys
    },
    cancel(event: Point) {
      down.delete(event.pointerId);
    },
    click(event: MouseEvent) {
      if (!isPicking() && !tapped) return;
      tapped = false;
      event.stopImmediatePropagation();
      event.preventDefault();
    },
  };
}
