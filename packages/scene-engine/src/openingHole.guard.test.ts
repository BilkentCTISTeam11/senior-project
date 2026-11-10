/**
 * CV2-16g1b-1a-ii (spec section 7 R1): a SURFACE (barn) leaf overhangs its hole, so a product's outer size must never be compared to an
 * opening's size directly: the comparison goes through `openingHoleOf` (slidingDoors.ts). This test fails on a new line in the
 * engine, the web editor or the API that subtracts a product's `width`/`height` from an opening's, or hands a product (rather than its hole)
 * to `productFitsOpening` / `openingFits` / `withinResizeCaps`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = join(__dirname, '../../..');
const ROOTS = ['packages/scene-engine/src', 'apps/web/src', 'apps/api/src'];
const PATTERNS = [
  /\b(?:fittedProduct|product|spec|row|p)\.(?:width|height)\s*-\s*(?:o|opening|resize\.to)\.(?:width|height)\b/,
  /\b(?:productFitsOpening|openingFits|withinResizeCaps)\(\s*(?:product|row|p|fittedProduct|spec)\s*[,)]/,
  /\b(?:productFitsOpening|openingFits|withinResizeCaps)\(\s*\{\s*width:\s*(?:p|row|product)\.width/,
];
/** [file, trimmed line, why it is not a product-to-opening size comparison]. */
const ALLOWED: [string, string, string][] = [
  ['packages/scene-engine/src/openingProducts.ts', 'Math.abs(product.width - opening.width) <= tolerance + 1e-9 &&', 'productFitsOpening itself: its callers pass the hole'],
  ['packages/scene-engine/src/openingProducts.ts', 'Math.abs(product.height - opening.height) <= tolerance + 1e-9', 'productFitsOpening itself: its callers pass the hole'],
  ['apps/api/src/ai/candidate-fit.ts', 'return Math.abs(product.width - opening.width) <= MAX_RESIZE_WIDTH_M + 1e-9 && Math.abs(product.height - opening.height) <= MAX_RESIZE_HEIGHT_M + 1e-9;', 'withinResizeCaps itself: its callers pass the hole'],
  ['apps/api/src/ai/candidate-fit.ts', 'return productFitsOpening(product, opening);', 'openingFits itself: its callers pass the hole'],
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'generated' ? [] : sources(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.e2e.ts') && !path.includes('__fixtures__') ? [path] : [];
  });
}

describe('no product size is compared to an opening size outside openingHoleOf', () => {
  it('finds no direct comparison', () => {
    const found: string[] = [];
    for (const root of ROOTS)
      for (const file of sources(join(REPO, root))) {
        const rel = relative(REPO, file);
        for (const line of readFileSync(file, 'utf8').split('\n')) {
          const text = line.trim();
          if (text.startsWith('//') || text.startsWith('*')) continue;
          if (PATTERNS.some((re) => re.test(text)) && !ALLOWED.some(([f, l]) => f === rel && l === text)) found.push(`${rel}: ${text}`);
        }
      }
    expect(found).toEqual([]);
  });
});
