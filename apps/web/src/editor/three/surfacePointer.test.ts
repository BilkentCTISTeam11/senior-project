import { describe, expect, it, vi } from 'vitest';
import { surfacePointerHandlers } from './surfacePointer';
const point = (pointerId = 1, x = 20, pointerType = 'touch') => ({
  pointerId,
  clientX: x,
  clientY: 20,
  pointerType,
  button: 0,
});
describe('surface pointer gestures', () => {
  it('decides a single tap on pointerup, with no pointerdown/move side effects', () => {
    const preview = vi.fn(),
      handlers = surfacePointerHandlers(() => true, preview);
    handlers.start(point());
    handlers.move(point(1, 21));
    expect(preview).not.toHaveBeenCalled();
    handlers.end(point(1, 21));
    expect(preview).toHaveBeenCalledWith(point(1, 21), { hover: false });
    handlers.end(point(1, 21));
    expect(preview).toHaveBeenCalledOnce(); // down reset
  });
  it('lets orbit drags and pinch through without selecting; later single taps still work', () => {
    const preview = vi.fn(),
      handlers = surfacePointerHandlers(() => true, preview);
    handlers.start(point());
    handlers.move(point(1, 40));
    handlers.end(point(1, 40));
    handlers.start(point());
    handlers.start(point(2));
    handlers.end(point());
    handlers.end(point(2));
    expect(preview).not.toHaveBeenCalled();
    handlers.start(point(3));
    handlers.cancel(point(3));
    handlers.end(point(3));
    expect(preview).not.toHaveBeenCalled();
    handlers.start(point(4));
    handlers.end(point(4));
    expect(preview).toHaveBeenCalledOnce();
  });
  it('previews mouse hover, suppresses only picker clicks and has no stale suppression after cancellation', () => {
    let picking = true;
    const preview = vi.fn(),
      handlers = surfacePointerHandlers(() => picking, preview);
    handlers.move(point(1, 20, 'mouse'));
    expect(preview).toHaveBeenCalledWith(point(1, 20, 'mouse'), { hover: true });
    const event = {
      stopImmediatePropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as MouseEvent;
    handlers.click(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    handlers.start(point());
    picking = false;
    handlers.end(point());
    handlers.click(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });
  it('commits on a tap, not on hover or drag, and keeps that tap\'s click from the scene', () => {
    let picking = true;
    const commit = vi.fn(() => {
      picking = false;
    });
    const handlers = surfacePointerHandlers(() => picking, vi.fn(), commit);
    handlers.move(point(1, 20, 'mouse'));
    handlers.start(point());
    handlers.move(point(1, 40));
    handlers.end(point(1, 40));
    expect(commit).not.toHaveBeenCalled();
    handlers.start(point());
    handlers.end(point());
    expect(commit).toHaveBeenCalledOnce();
    const event = { stopImmediatePropagation: vi.fn(), preventDefault: vi.fn() } as unknown as MouseEvent;
    handlers.click(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    handlers.click(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });
});
