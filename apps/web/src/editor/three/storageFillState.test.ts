import { FILL_GARMENT_TINTS, FILL_HANGER_TINTS, FILL_PALETTE_SIZE, FILL_SPINE_TINTS, carcassLayout, storageMotion } from '@keyif/scene-engine';
import { Color, Texture, type MeshStandardMaterial } from 'three';
import { setCabinetEnvIntensity } from './cabinetMaterials';
import { FILL_PALETTE } from './instancedBoxes';
import { describe, expect, it } from 'vitest';
import { configuredModulePlan } from './ConfiguredItemMesh';
import { StorageFill } from './storageFillState';
import { storageCatalog, storageItem, storageProductId } from './storageTestKit';

function bookcaseFill(environment: Texture | null = null) {
  const item = storageItem('kitaplik', 'k1');
  const plan = configuredModulePlan(storageCatalog().get(storageProductId('kitaplik')), item.productId, item.config!)!;
  const layout = carcassLayout(plan.input);
  return new StorageFill({ parts: layout.parts, interior: plan.input.interior!, groups: storageMotion(layout, plan.input.interior), seed: item.id, decor: 'auto', behindPanels: false, glassTint: undefined, environment });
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

describe('fill environment (CV3-09r review)', () => {
  it('without the room environment the fill materials are unchanged (no env map)', () => {
    const fill = bookcaseFill();
    for (const m of Object.values(fill.materialRecord())) expect(m.envMap).toBeNull();
  });

  it('with it, every fill material shares the one env map, is lit like a matte cabinet surface and follows day and night', () => {
    const env = new Texture();
    const fill = bookcaseFill(env);
    const materials = Object.values(fill.materialRecord());
    expect(materials.length).toBeGreaterThan(0);
    for (const m of materials) {
      expect(m.envMap).toBe(env);
      expect(m.envMapIntensity).toBeGreaterThan(0);
      expect(m.userData.renderOriginal).toEqual({ metalness: 0, envMapIntensity: 1 });
    }
    const day = materials[0]!.envMapIntensity;
    setCabinetEnvIntensity(materials as MeshStandardMaterial[], 'MOON');
    expect(materials[0]!.envMapIntensity).toBeLessThan(day);
    // dispose releases the materials, never the shared environment.
    let disposed = false;
    env.addEventListener('dispose', () => (disposed = true));
    fill.dispose();
    expect(disposed).toBe(false);
  });
});

describe('fill palette (CV3-09r-8)', () => {
  it('has one colour per engine tint, spines, hangers and garments included', () => {
    expect(FILL_PALETTE).toHaveLength(FILL_PALETTE_SIZE);
    for (const t of [...FILL_SPINE_TINTS, ...FILL_HANGER_TINTS, ...FILL_GARMENT_TINTS]) expect(FILL_PALETTE[t], `tint ${t}`).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('the ten spine tints are distinct and more saturated on average than the muted general tints', () => {
    const sat = (hex: string) => new Color(hex).getHSL({ h: 0, s: 0, l: 0 }).s;
    const spines = FILL_SPINE_TINTS.map((t) => FILL_PALETTE[t]!);
    expect(new Set(spines).size).toBe(10);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(spines.map(sat))).toBeGreaterThan(mean(FILL_PALETTE.slice(0, 16).map(sat)));
  });

  it('the bookcase fill draws spine-tinted books in at most two draws', () => {
    const fill = bookcaseFill();
    expect(fill.meshes.length).toBeLessThanOrEqual(2);
    const box = fill.meshes.find((m) => m.name === 'storage-fill-box')!;
    const colours = Array.from({ length: box.count }, (_, n) => `#${new Color().fromArray(box.instanceColor!.array, n * 3).getHexString()}`);
    const spineColours = new Set(FILL_SPINE_TINTS.map((t) => `#${new Color(FILL_PALETTE[t]!).getHexString()}`));
    expect(colours.filter((c) => spineColours.has(c)).length).toBeGreaterThan(box.count / 2);
  });
});
