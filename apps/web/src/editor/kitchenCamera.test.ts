import { describe, expect, it } from 'vitest';
import { frameCamera, frameDistance, registerCameraFramer } from './kitchenCamera';

describe('frameCamera (CV3-09i)', () => {
  it('goes to the registered rig and is false without one', () => {
    expect(frameCamera({ target: [0, 1, 0], normal: [0, 1], span: 1 })).toBe(false);
    const seen: unknown[] = [];
    const off = registerCameraFramer((r) => (seen.push(r), true));
    expect(frameCamera({ target: [0, 1, 0], normal: [0, 1], span: 1 })).toBe(true);
    expect(seen).toHaveLength(1);
    off();
    expect(frameCamera({ target: [0, 1, 0], normal: [0, 1], span: 1 })).toBe(false);
  });

  it('the distance grows with the span, shrinks with the aspect, and stays in a room-sized range', () => {
    expect(frameDistance(1, 50, 1.6)).toBeLessThan(frameDistance(2, 50, 1.6));
    expect(frameDistance(1.5, 50, 0.45)).toBeGreaterThan(frameDistance(1.5, 50, 1.6));
    expect(frameDistance(0.1, 50, 2)).toBe(1.2);
    expect(frameDistance(50, 50, 1)).toBe(5);
  });
});
