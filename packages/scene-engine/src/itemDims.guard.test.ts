/**
 * CV3-01a Part C guard: a configured module's size lives on the item, so a size read keyed by `productId` (or a
 * `geometricSize` of a product picked for an item) silently uses the template's default size. Every such read must go
 * through `itemDims` / `effectiveProduct` / `itemRootGeometry` (itemDims.ts). This test fails on a NEW product-keyed
 * lookup or `geometricSize` call in the engine or the web editor; the counts below are the reviewed remaining uses. When
 * it fails, route the new read through itemDims.ts, or, for a non-size fact or a catalogue product with no item yet,
 * raise the count here with the reason.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = join(__dirname, '../../..');
const ROOTS = ['packages/scene-engine/src', 'apps/web/src/editor'];
/** `products[x.productId]` / `dims.get(x.productId)`; a lookup wrapped in `effectiveProduct(...)` on its line is sized. */
const KEYED = [/\[[^\][]*\.productId!?\]/g, /\.get\([^()]*\.productId\)/g];
const GEOMETRIC = /\bgeometricSize\(/g;

/** Reviewed product-keyed lookups that read no size. */
const KEYED_ALLOWED: Record<string, { count: number; why: string }> = {
  'packages/scene-engine/src/itemDims.ts': { count: 1, why: 'the resolver itself' },
  'packages/scene-engine/src/cost.ts': { count: 5, why: 'prices and vendors; configured items are skipped' },
  'packages/scene-engine/src/recessPlacement.ts': { count: 1, why: 'withRootGeometry; items reach it through itemRootGeometry' },
  'packages/scene-engine/src/surfaces.ts': { count: 1, why: 'surface material product ids' },
  'apps/web/src/editor/SurfacePlacementUI.tsx': { count: 1, why: 'host name' },
  'apps/web/src/editor/capturedAccessibility.tsx': { count: 1, why: 'item name' },
  'apps/web/src/editor/editor.store.ts': { count: 6, why: 'hostEligible capabilities (3), family swap identity, fixtureType (2)' },
  'apps/web/src/editor/openings.ts': { count: 1, why: 'door/window finish product' },
  'apps/web/src/editor/sheets/CostSheet.tsx': { count: 1, why: 'cost line product' },
  'apps/web/src/editor/sheets/FamilyOptionsSection.tsx': { count: 1, why: 'fetch ids' },
  'apps/web/src/editor/sheets/StyleSheets.tsx': { count: 5, why: 'fixtureType, names, variants' },
  'apps/web/src/editor/surfaceProducts.ts': { count: 2, why: 'surface material products' },
  'apps/web/src/editor/three/SurfacePicker.tsx': { count: 1, why: 'raw store selection, sized with effectiveProduct on the next line' },
};

/** Reviewed `geometricSize` calls: on an already effective product, or on a catalogue product with no item yet. */
const GEOMETRIC_ALLOWED: Record<string, { count: number; why: string }> = {
  'packages/scene-engine/src/geometricSize.ts': { count: 1, why: 'definition' },
  'packages/scene-engine/src/productDims.ts': { count: 2, why: 'catalogue mappers; items read them through itemDims/itemRootGeometry' },
  'packages/scene-engine/src/mountRules.ts': { count: 3, why: 'products passed in are effective (pinFixedItems, callers)' },
  'apps/web/src/editor/FloorPlanView.tsx': { count: 1, why: 'effective product' },
  'apps/web/src/editor/buildPlacedItem.ts': { count: 1, why: 'a new placement from a catalogue product' },
  'apps/web/src/editor/editor.store.ts': {
    count: 14,
    why: 'effective products (curtains, settle, mount, release, move, anchor, height); new placements (add, bundle, replace, family and captured swaps)',
  },
  'apps/web/src/editor/sheets/FamilyOptionsSection.tsx': { count: 1, why: 'a sibling product before the swap' },
  'apps/web/src/editor/three/MeasurementOverlay.tsx': { count: 2, why: 'effective products' },
  'apps/web/src/editor/three/MountSwitch.tsx': { count: 1, why: 'effective product from the selection toolbar' },
  'apps/web/src/editor/three/PlacedItemMesh.tsx': { count: 8, why: 'the effective product Viewport/SurfacePicker pass in' },
  'apps/web/src/editor/three/fixtureLights.ts': { count: 1, why: 'catalogue map; resolveFixtureLights reads it through itemDims' },
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')
      ? [path]
      : [];
  });
}

function counts() {
  const keyed: Record<string, number> = {};
  const geometric: Record<string, number> = {};
  for (const root of ROOTS)
    for (const path of sources(join(REPO, root))) {
      const file = relative(REPO, path).split('\\').join('/');
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        if (!line.includes('effectiveProduct('))
          for (const pattern of KEYED) keyed[file] = (keyed[file] ?? 0) + (line.match(pattern)?.length ?? 0);
        geometric[file] = (geometric[file] ?? 0) + (line.match(GEOMETRIC)?.length ?? 0);
      }
    }
  const nonZero = (record: Record<string, number>) => Object.fromEntries(Object.entries(record).filter(([, n]) => n > 0));
  return { keyed: nonZero(keyed), geometric: nonZero(geometric) };
}

const allowed = (record: Record<string, { count: number }>) =>
  Object.fromEntries(Object.entries(record).map(([file, { count }]) => [file, count]));

describe('CV3-01a item size guard', () => {
  const found = counts();

  it('has no new product-keyed lookup outside the reviewed non-size uses', () => {
    expect(found.keyed).toEqual(allowed(KEYED_ALLOWED));
  });

  it('has no new geometricSize call outside the reviewed effective or catalogue uses', () => {
    expect(found.geometric).toEqual(allowed(GEOMETRIC_ALLOWED));
  });
});
