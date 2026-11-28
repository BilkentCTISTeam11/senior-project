import { carcassLayout, storageMotion } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { configuredModulePlan } from './ConfiguredItemMesh';
import { StorageFill } from './storageFillState';
import { storageCatalog, storageItem, storageProductId } from './storageTestKit';

function bookcaseFill() {
  const item = storageItem('kitaplik', 'k1');
  const plan = configuredModulePlan(storageCatalog().get(storageProductId('kitaplik')), item.productId, item.config!)!;
  const layout = carcassLayout(plan.input);
  return new StorageFill({ parts: layout.parts, interior: plan.input.interior!, groups: storageMotion(layout, plan.input.interior), seed: item.id, decor: 'auto', behindPanels: false, glassTint: undefined });
}

describe('StorageFill', () => {
  it('shows the open shelves books from the first frame', () => {
    const fill = bookcaseFill();
    expect(fill.meshes.length).toBeGreaterThan(0);
    expect(fill.wanted).toBeGreaterThan(0);
  });

  // test feedback 1: the dev root (StrictMode) runs the mesh's effect cleanup, `dispose`, on the fill it keeps using, then the effect again.
  // The fill must still hold its draws afterwards (the GPU buffers are re-uploaded by the renderer), or the books are missing until the next rebuild.
  it('keeps its draws after dispose, which only releases the GPU resources', () => {
    const fill = bookcaseFill();
    const count = fill.group.children.length;
    expect(count).toBeGreaterThan(0);
    fill.dispose();
    expect(fill.group.children.length).toBe(count);
  });
});
