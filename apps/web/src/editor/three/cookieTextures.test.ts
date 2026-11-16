import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoColorSpace } from 'three';
import { ovalCookie, padCookie, washCookie } from './cookieTextures';

describe('cookie textures', () => {
  it('are shared, linear data textures (NoColorSpace), 64 x 64 and a 1 x 1 pad', () => {
    expect(padCookie()).toBe(padCookie());
    expect(ovalCookie()).toBe(ovalCookie());
    expect(padCookie().image.width).toBe(1);
    expect(ovalCookie().image.width).toBe(64);
    for (const t of [padCookie(), ovalCookie(), washCookie(0.5, 2.6, 0.78)]) {
      expect(t.colorSpace).toBe(NoColorSpace);
      expect(t.generateMipmaps).toBe(false);
    }
    expect(washCookie(0.5, 2.6, 0.78)).toBe(washCookie(0.51, 2.6, 0.78));
  });
});

describe('wash texture eviction (review L2)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('frees an evicted texture a moment later (two frames in a browser, 50 ms without requestAnimationFrame), not at once, and keeps the newer ones', () => {
    const first = washCookie(0.3, 2.0, 0.6);
    const dispose = vi.spyOn(first, 'dispose');
    const others = Array.from({ length: 16 }, (_, i) => washCookie(0.4 + i * 0.1, 2.0, 0.6));
    expect(dispose).not.toHaveBeenCalled(); // still bound to a light this frame, possibly
    vi.advanceTimersByTime(40);
    expect(dispose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20);
    expect(dispose).toHaveBeenCalledTimes(1);
    const keep = vi.spyOn(others[15]!, 'dispose');
    vi.advanceTimersByTime(100);
    expect(keep).not.toHaveBeenCalled();
    expect(washCookie(2.0, 2.0, 0.6)).toBeDefined();
  });
});
