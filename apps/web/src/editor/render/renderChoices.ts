import { renderSize } from './exposure';
import { DENOISE_TIMEOUT_MS, RENDER_TIME_CAP_S } from './renderSession';

/**
 * S1-04 (R1): the render view's size and time-budget choices, as pure functions (no GPU, no three.js at runtime).
 *
 * Sizes: "standard" and "large" are by the long side (1280 / 1920, as before); "shot" (Çekim) is by WIDTH, 2400 px, the height from
 * the aspect, rounded to even pixels like every render size. Every size is capped at 7.5 MP: the tracer keeps one RGBA32F buffer of
 * w·h·16 bytes, which must fit the 128 MiB storage-buffer floor (renderTracer.ts readback, gpuCapability.ts limits); 2400×3000 fits,
 * a taller frame is refused with a message.
 *
 * Time budget (owner 2026-12-08): the user's choice, because the speed depends on their computer. "fast" is today's 60 s cap and 60 s
 * denoise timeout at every size. "quality" scales the cap with the pixel count from the reference frame (1280×720 = 60 s, the budget the
 * 60 s default was set for), clamped to 60..240 s, and gives the denoiser 120 s. The sample target (400 spp) stays: a small frame that
 * reaches it ends early either way.
 */
export const RENDER_SIZES = { standard: { longSide: 1280 }, large: { longSide: 1920 }, shot: { width: 2400 } } as const;
export type RenderSizeChoice = keyof typeof RENDER_SIZES;
export const RENDER_SIZE_CHOICES = Object.keys(RENDER_SIZES) as RenderSizeChoice[];
/** A render size: by the long side (standard, large) or by the width (the shot size). */
export type RenderSizeRequest = { longSide: number } | { width: number };
export const RENDER_MAX_PIXELS = 7_500_000;

export type RenderSizeResult = { ok: true; width: number; height: number } | { ok: false; reason: 'TOO_LARGE'; width: number; height: number };

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** The output size for a request and an aspect (width / height); refused above `RENDER_MAX_PIXELS`. */
export function renderSizeFor(request: RenderSizeRequest, aspect: number): RenderSizeResult {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const size = 'width' in request ? { width: even(request.width), height: even(request.width / a) } : renderSize(request.longSide, a);
  return size.width * size.height > RENDER_MAX_PIXELS ? { ok: false, reason: 'TOO_LARGE', ...size } : { ok: true, ...size };
}

export const RENDER_BUDGET_CHOICES = ['fast', 'quality'] as const;
export type RenderBudgetChoice = (typeof RENDER_BUDGET_CHOICES)[number];
export interface RenderBudget {
  timeCapSeconds: number;
  denoiseTimeoutMs: number;
}
export const QUALITY_TIME_CAP_MAX_S = 240;
export const QUALITY_DENOISE_TIMEOUT_MS = 120_000;
/** The frame the 60 s default was set for (1280 on the long side at 16:9). */
export const BUDGET_REFERENCE_PIXELS = 1280 * 720;

export function renderBudget(choice: RenderBudgetChoice, width: number, height: number): RenderBudget {
  if (choice === 'fast') return { timeCapSeconds: RENDER_TIME_CAP_S, denoiseTimeoutMs: DENOISE_TIMEOUT_MS };
  const scaled = Math.round((RENDER_TIME_CAP_S * width * height) / BUDGET_REFERENCE_PIXELS);
  return { timeCapSeconds: Math.min(QUALITY_TIME_CAP_MAX_S, Math.max(RENDER_TIME_CAP_S, scaled)), denoiseTimeoutMs: QUALITY_DENOISE_TIMEOUT_MS };
}

/** The remembered choice, per browser. Storage may be missing or throw (private mode, blocked site data): then "fast". */
export const RENDER_BUDGET_STORAGE_KEY = 'keyif.render.budget';

export function readBudgetChoice(): RenderBudgetChoice {
  try {
    const stored = window.localStorage.getItem(RENDER_BUDGET_STORAGE_KEY);
    return stored === 'quality' ? 'quality' : 'fast';
  } catch {
    return 'fast';
  }
}

export function writeBudgetChoice(choice: RenderBudgetChoice): void {
  try {
    window.localStorage.setItem(RENDER_BUDGET_STORAGE_KEY, choice);
  } catch {
    /* not remembered; the choice still applies to this view */
  }
}
