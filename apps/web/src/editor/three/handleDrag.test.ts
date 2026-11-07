// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { trackPointer } from './handleDrag';

const pointer = (type: string, pointerId: number, clientY = 0) => {
  const event = new Event(type) as Event & { pointerId: number; clientY: number };
  Object.assign(event, { pointerId, clientY });
  return event;
};

describe('trackPointer (task 61-I)', () => {
  it('follows only its own pointer, wherever the event lands, and ends once on release', () => {
    const target = new EventTarget() as unknown as Window;
    const onMove = vi.fn();
    const onEnd = vi.fn();
    trackPointer(7, { onMove, onEnd }, target);
    target.dispatchEvent(pointer('pointermove', 7, 10));
    target.dispatchEvent(pointer('pointermove', 8, 20)); // another finger
    target.dispatchEvent(pointer('pointerup', 8));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
    target.dispatchEvent(pointer('pointerup', 7));
    target.dispatchEvent(pointer('pointermove', 7, 30));
    target.dispatchEvent(pointer('pointerup', 7));
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it('ends on pointercancel (R3F never forwards it to object handlers)', () => {
    const target = new EventTarget() as unknown as Window;
    const onEnd = vi.fn();
    trackPointer(3, { onMove: vi.fn(), onEnd }, target);
    target.dispatchEvent(pointer('pointercancel', 3));
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('detach stops listening without calling onEnd', () => {
    const target = new EventTarget() as unknown as Window;
    const onMove = vi.fn();
    const onEnd = vi.fn();
    const detach = trackPointer(1, { onMove, onEnd }, target);
    detach();
    target.dispatchEvent(pointer('pointermove', 1));
    target.dispatchEvent(pointer('pointerup', 1));
    expect(onMove).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
  });
});
