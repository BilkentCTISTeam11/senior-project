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
) {
  const down = new Map<number, { x: number; y: number; eligible: boolean }>();
  return {
    start(event: Point) {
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
      preview(event, { hover: false }); // select/explain on pointerup, then explicit banner/Enter confirmation
    },
    cancel(event: Point) {
      down.delete(event.pointerId);
    },
    click(event: MouseEvent) {
      if (!isPicking()) return;
      event.stopImmediatePropagation();
      event.preventDefault();
    },
  };
}
