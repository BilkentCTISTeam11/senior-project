import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/**
 * AI-19 F (rev 2 item 11): the limits of `AI_CAPTURE_LAYOUT_DIR` (see `ai/propose/layout-capture-observer.ts`).
 * Whether `dir` (resolved) lies inside a git checkout: one of it or its ancestors holds a `.git` entry. */
export function insideGitCheckout(dir: string): boolean {
  let current = resolve(dir);
  for (;;) {
    if (existsSync(join(current, '.git'))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** Why `AI_CAPTURE_LAYOUT_DIR` is refused, or null when it is usable (or empty, i.e. off). */
export function layoutCaptureDirError(dir: string, nodeEnv: string): string | null {
  if (dir.trim() === '') return null;
  if (nodeEnv === 'production') return 'AI_CAPTURE_LAYOUT_DIR is a development aid and is refused in production';
  if (!isAbsolute(dir)) return 'AI_CAPTURE_LAYOUT_DIR must be an absolute path';
  if (insideGitCheckout(dir)) return 'AI_CAPTURE_LAYOUT_DIR must be outside any git checkout';
  return null;
}
