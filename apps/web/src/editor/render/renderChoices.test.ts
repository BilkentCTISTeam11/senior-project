// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QUALITY_DENOISE_TIMEOUT_MS,
  readBudgetChoice,
  RENDER_BUDGET_STORAGE_KEY,
  RENDER_MAX_PIXELS,
  RENDER_SIZES,
  renderBudget,
  renderSizeFor,
  writeBudgetChoice,
} from './renderChoices';
import { DENOISE_TIMEOUT_MS, RENDER_TIME_CAP_S } from './renderSession';

/** S1-04 R1: the shot size (2400 wide, even height, 7.5 MP cap) and the user's time budget. */
describe('render sizes', () => {
  it('the shot size is 2400 wide with an even height from the aspect', () => {
    expect(renderSizeFor(RENDER_SIZES.shot, 16 / 9)).toEqual({ ok: true, width: 2400, height: 1350 });
    expect(renderSizeFor(RENDER_SIZES.shot, 4 / 3)).toEqual({ ok: true, width: 2400, height: 1800 });
    expect(renderSizeFor(RENDER_SIZES.shot, 4 / 5)).toEqual({ ok: true, width: 2400, height: 3000 });
    // The H1 frame (2400×1275 framed) rounds to even pixels, as every render size does.
    expect(renderSizeFor(RENDER_SIZES.shot, 2400 / 1275)).toEqual({ ok: true, width: 2400, height: 1276 });
  });

  it('refuses a frame above 7.5 MP (2400×3000 fits, a taller portrait does not)', () => {
    expect(2400 * 3000).toBeLessThanOrEqual(RENDER_MAX_PIXELS);
    expect(renderSizeFor(RENDER_SIZES.shot, 9 / 16)).toEqual({ ok: false, reason: 'TOO_LARGE', width: 2400, height: 4266 });
    expect(renderSizeFor(RENDER_SIZES.shot, 2400 / 3126)).toMatchObject({ ok: false, reason: 'TOO_LARGE' });
    expect(renderSizeFor(RENDER_SIZES.shot, 2400 / 3124)).toMatchObject({ ok: true, height: 3124 });
  });

  it('the long-side sizes are unchanged (1280 / 1920 on the long side) and never hit the cap', () => {
    expect(renderSizeFor(RENDER_SIZES.standard, 16 / 9)).toEqual({ ok: true, width: 1280, height: 720 });
    expect(renderSizeFor(RENDER_SIZES.large, 0.5)).toEqual({ ok: true, width: 960, height: 1920 });
    expect(renderSizeFor(RENDER_SIZES.large, 1)).toEqual({ ok: true, width: 1920, height: 1920 });
  });

  it('a broken aspect falls back to 16:9', () => {
    expect(renderSizeFor(RENDER_SIZES.shot, Number.NaN)).toEqual({ ok: true, width: 2400, height: 1350 });
    expect(renderSizeFor(RENDER_SIZES.shot, 0)).toEqual({ ok: true, width: 2400, height: 1350 });
  });
});

describe('time budget', () => {
  it('"fast" is today\'s 60 s and 60 s denoise at every size', () => {
    for (const [w, h] of [[1280, 720], [1920, 1080], [2400, 3000]]) {
      expect(renderBudget('fast', w!, h!)).toEqual({ timeCapSeconds: RENDER_TIME_CAP_S, denoiseTimeoutMs: DENOISE_TIMEOUT_MS });
    }
  });

  it('"quality" scales the cap with the pixel count from 1280×720 = 60 s, at most 240 s, and gives the denoiser 120 s', () => {
    expect(renderBudget('quality', 1280, 720)).toEqual({ timeCapSeconds: 60, denoiseTimeoutMs: QUALITY_DENOISE_TIMEOUT_MS });
    expect(renderBudget('quality', 1920, 1080).timeCapSeconds).toBe(135);
    expect(renderBudget('quality', 2400, 1276).timeCapSeconds).toBe(199);
    expect(renderBudget('quality', 2400, 1350).timeCapSeconds).toBe(211);
    expect(renderBudget('quality', 2400, 1800).timeCapSeconds).toBe(240);
    expect(renderBudget('quality', 2400, 3000).timeCapSeconds).toBe(240);
    // never below the fast budget
    expect(renderBudget('quality', 640, 360).timeCapSeconds).toBe(60);
    expect(QUALITY_DENOISE_TIMEOUT_MS).toBe(120_000);
  });

  it('is remembered per browser, and a throwing storage falls back to "fast" without breaking', () => {
    localStorage.removeItem(RENDER_BUDGET_STORAGE_KEY);
    expect(readBudgetChoice()).toBe('fast');
    writeBudgetChoice('quality');
    expect(localStorage.getItem(RENDER_BUDGET_STORAGE_KEY)).toBe('quality');
    expect(readBudgetChoice()).toBe('quality');
    localStorage.setItem(RENDER_BUDGET_STORAGE_KEY, 'garbage');
    expect(readBudgetChoice()).toBe('fast');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(readBudgetChoice()).toBe('fast');
    expect(() => writeBudgetChoice('quality')).not.toThrow();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(RENDER_BUDGET_STORAGE_KEY);
});
