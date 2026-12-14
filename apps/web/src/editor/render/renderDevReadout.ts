import type { ExposureInfo } from './exposure';

/**
 * S7-07c (owner-approved dev aid, 2026-12-14): the night exposure of the Render view, readable in the browser console of
 * any build, the deployed production site included, without any user-visible change. While the Render view is open,
 * `window.__renodaRender.exposureInfo()` returns the current picture's `ExposureInfo` (null before the first picture or
 * when no session runs); the global is removed when the view closes. Each FINAL picture (a session that ends `done`) logs one
 * `console.info` line with mode, source, share, E_key, L̄_shell and the sample count; previews log nothing.
 *
 * Console: `__renodaRender.exposureInfo()`
 */
export const RENDER_DEV_GLOBAL = '__renodaRender';
export const RENDER_DEV_LOG_PREFIX = '[renoda render] exposure (dev aid)';

export interface RenderDevReadout {
  exposureInfo(): ExposureInfo | null;
}

type DevWindow = Window & { [RENDER_DEV_GLOBAL]?: RenderDevReadout };

/** Installs the console readout; returns its removal (which leaves a newer readout of another view alone). */
export function installRenderDevReadout(read: () => ExposureInfo | null): () => void {
  if (typeof window === 'undefined') return () => {};
  const target = window as DevWindow;
  const readout: RenderDevReadout = { exposureInfo: () => read() };
  target[RENDER_DEV_GLOBAL] = readout;
  return () => {
    if (target[RENDER_DEV_GLOBAL] === readout) delete target[RENDER_DEV_GLOBAL];
  };
}

/** One console line for a final picture; nothing without an exposure. */
export function logFinalExposure(info: ExposureInfo | null): void {
  if (!info) return;
  console.info(RENDER_DEV_LOG_PREFIX, {
    mode: info.mode,
    source: info.source,
    share: info.share,
    keyLux: info.keyLux,
    shellLuminance: info.shellLuminance,
    samples: info.samples,
    exposure: info.exposure,
  });
}
