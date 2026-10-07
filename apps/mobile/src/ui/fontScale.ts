import { createElement, type ComponentType } from 'react';

/**
 * The largest accessibility text sizes (up to ~3x) break fixed-width rows. Cap scaling at 1.6x on every Text that does not set its own limit, so large text still helps without wrecking the layout.
 *
 * React 19 ignores `defaultProps` and RN's Text is a plain function component, so the cap is applied by replacing the
 * module's default export; `react-native` reads it lazily when `Text` is accessed. Import this before any screen.
 */
export const MAX_FONT_SCALE = 1.6;

type Patchable = { default: ComponentType<Record<string, unknown>> };

function cap(module: Patchable, name: string, max: number) {
  const Original = module.default;
  if (typeof Original !== 'function' && typeof Original !== 'object') return;
  const Capped = (props: Record<string, unknown>) => createElement(Original, { maxFontSizeMultiplier: max, ...props });
  Capped.displayName = name;
  try { module.default = Capped as unknown as Patchable['default']; } catch { /* read-only export: keep the original */ }
}

export function capFontScale(max = MAX_FONT_SCALE) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  cap(require('react-native/Libraries/Text/Text') as Patchable, 'Text', max);
}

capFontScale();
