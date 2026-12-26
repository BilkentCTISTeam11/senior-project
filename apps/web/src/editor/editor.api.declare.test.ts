import { describe, expect, it } from 'vitest';
import { beddingDrapeDeclared } from './beddingDrapeGate';
import { declaredSceneCapabilities, missingSceneCapabilities, SUPPORTED_SCENE_CAPABILITIES } from './editor.api';
import { designWallOpeningsDeclared } from './designWallOpenings/designWallOpeningsGate';
import { emptyScene, requiredSceneCapabilities, type SceneDocument } from '@keyif/scene-schema';

const withWall = (): SceneDocument => ({ ...emptyScene('r'), designZones: [{ id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1 }] } as SceneDocument);
const BASE = ['custom-furniture-v1', 'custom-furniture-v2', 'custom-furniture-v3', 'modular-v1', 'modular-v2', 'recess-ceiling-v1', 'curtain-layers-v1', 'skirting-v1', 'material-color-v1', 'design-zones-v1'];

describe('LV-8f-3: design-walls-v1 declaration (spec section 6)', () => {
  it('is declared by default now: the build renders every kind of the family, so a wall zone design opens editable', () => {
    expect(declaredSceneCapabilities(true)).toEqual([...BASE, 'design-walls-v1']);
    // vitest runs without VITE_DECLARE_DESIGN_WALLS: unset = declared (the ship default).
    // M9-4 P1c: the matcher's origin key follows the LV list.
    // LV-8f-4: design-wall-openings-v1 is declared by default too (after the walls key).
    // CV3-09s-4: storage-shelf-v1, then CV3-10-2 wall-treatments-v1, declared last.
    expect(SUPPORTED_SCENE_CAPABILITIES).toEqual([...declaredSceneCapabilities(true, false, true), 'match-origin-v1', 'storage-shelf-v1', 'wall-treatments-v1', 'saved-cameras-v1', 'saved-cameras-v2', 'light-profiles-v1', 'light-lines-v1', 'external-products-v1', 'electrical-points-v1']);
    expect(missingSceneCapabilities(withWall())).toEqual([]);
  });

  it('the override VITE_DECLARE_DESIGN_WALLS=0 withdraws the declaration (rollback without a revert): such a build opens a wall zone design read-only', () => {
    const withdrawn = declaredSceneCapabilities(false);
    expect(withdrawn).toEqual(BASE);
    expect(requiredSceneCapabilities(withWall()).filter((key) => !withdrawn.includes(key))).toEqual(['design-walls-v1']);
  });

  it('design-openings-v1 stays undeclared', () => {
    expect(declaredSceneCapabilities(true)).not.toContain('design-openings-v1');
  });
});

describe('LV-8g-2: design-openings-v1 declaration (spec section 6)', () => {
  const withSkylight = (): SceneDocument => ({ ...emptyScene('r'), designZones: [{ id: 's', kind: 'CEILING_OPENING', x: 3, z: 3, width: 1, depth: 1, wellDepth: 0.3, host: 'ROOF' }] } as SceneDocument);

  it('is NOT declared by default (production): a design holding a skylight opens read-only', () => {
    expect(SUPPORTED_SCENE_CAPABILITIES).not.toContain('design-openings-v1');
    expect(declaredSceneCapabilities(true)).not.toContain('design-openings-v1');
    expect(missingSceneCapabilities(withSkylight())).toEqual(['design-openings-v1']);
  });

  it('the dev override VITE_DECLARE_DESIGN_OPENINGS=1 adds exactly that key, after the wall key; the build then opens such a design editable', () => {
    const dev = declaredSceneCapabilities(true, true);
    expect(dev).toEqual([...BASE, 'design-walls-v1', 'design-openings-v1']);
    expect(requiredSceneCapabilities(withSkylight()).filter((key) => !dev.includes(key))).toEqual([]);
    expect(declaredSceneCapabilities(false, true)).toEqual([...BASE, 'design-openings-v1']);
  });
});

describe('LV-8f-4: design-wall-openings-v1 declaration', () => {
  const withWindow = (): SceneDocument => ({ ...emptyScene('r'), designZones: [{ id: 'wo', kind: 'WALL_OPENING', wallId: 'w0', type: 'WINDOW', along: 1, width: 1, height: 1, sillHeight: 0.9 }] } as SceneDocument);

  it('is declared by default (after the walls key) and a design holding a designed opening opens editable', () => {
    expect(SUPPORTED_SCENE_CAPABILITIES).toContain('design-wall-openings-v1');
    expect(missingSceneCapabilities(withWindow())).toEqual([]);
    expect(declaredSceneCapabilities(true, false, true)).toEqual([...BASE, 'design-walls-v1', 'design-wall-openings-v1']);
  });

  it('the pure list does not declare it unless asked, so the override can withdraw it: such a build opens the design read-only', () => {
    expect(declaredSceneCapabilities(true)).not.toContain('design-wall-openings-v1');
    expect(requiredSceneCapabilities(withWindow()).filter((key) => !declaredSceneCapabilities(true).includes(key))).toEqual(['design-wall-openings-v1']);
  });

  it('the gate: unset declares, 0 withdraws, 1 declares', () => {
    expect(designWallOpeningsDeclared()).toBe(true);
    expect(designWallOpeningsDeclared('0')).toBe(false);
    expect(designWallOpeningsDeclared('1')).toBe(true);
  });
});

describe('66-E E1: bedding-fold-v1 and bedding-drape-v1 declaration', () => {
  const folded = (): SceneDocument => ({ ...emptyScene('r'), items: [{ id: 'i', productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', fold: true }] } as SceneDocument);

  it('is NOT declared by default: the lists are unchanged and a design holding a fold opens read-only', () => {
    expect(declaredSceneCapabilities(true)).toEqual([...BASE, 'design-walls-v1']);
    expect(SUPPORTED_SCENE_CAPABILITIES).not.toContain('bedding-fold-v1');
    expect(SUPPORTED_SCENE_CAPABILITIES).not.toContain('bedding-drape-v1');
    expect(missingSceneCapabilities(folded())).toEqual(['bedding-fold-v1']);
  });

  it('the build gate adds exactly the two keys, after the other optional keys, and then opens such a design editable', () => {
    expect(beddingDrapeDeclared()).toBe(false);
    expect(beddingDrapeDeclared('0')).toBe(false);
    expect(beddingDrapeDeclared('1')).toBe(true);
    expect(declaredSceneCapabilities(true, false, false, true)).toEqual([...BASE, 'design-walls-v1', 'bedding-fold-v1', 'bedding-drape-v1']);
    expect(declaredSceneCapabilities(true, true, false, true).slice(-3)).toEqual(['design-openings-v1', 'bedding-fold-v1', 'bedding-drape-v1']);
    expect(requiredSceneCapabilities(folded()).filter((key) => !declaredSceneCapabilities(true, false, false, true).includes(key))).toEqual([]);
  });
});

describe('CV3-09s-4: storage-shelf-v1 declaration', () => {
  it('is declared, so a design holding a shelf guest opens editable', () => {
    const scene = { ...emptyScene('r'), items: [{ id: 'g', productId: 'p', anchor: 'SURFACE', parentItemId: 'h', position: { x: 0, y: 0.3, z: 0 }, rotationY: 0, shelf: { zone: 'b1z1', cell: 0 } }] } as unknown as SceneDocument;
    expect(requiredSceneCapabilities(scene)).toContain('storage-shelf-v1');
    expect(SUPPORTED_SCENE_CAPABILITIES).toContain('storage-shelf-v1');
    expect(missingSceneCapabilities(scene)).toEqual([]);
  });
});

describe('CV3-10-2: wall-treatments-v1 declaration', () => {
  it('is declared, so a design holding a relief panel or the Gizli LED switch opens editable', () => {
    const scene = {
      ...emptyScene('r'),
      designZones: [{ id: 'wz', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 2, protrusion: 0.04, panel: { style: 'SLAT', led: 'TOP' } }],
      lighting: { preset: 'DAYLIGHT', fixtureItemId: null, builtInLedOn: false },
    } as unknown as SceneDocument;
    expect(requiredSceneCapabilities(scene)).toContain('wall-treatments-v1');
    expect(SUPPORTED_SCENE_CAPABILITIES).toContain('wall-treatments-v1');
    expect(missingSceneCapabilities(scene)).toEqual([]);
  });
});

describe('CV3-11: light-lines-v1 declaration', () => {
  it('is declared , so a design holding a light line opens editable', () => {
    const scene = {
      ...emptyScene('r'),
      designZones: [{ id: 'll', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } }],
    } as unknown as SceneDocument;
    expect(requiredSceneCapabilities(scene)).toEqual(['light-lines-v1']);
    expect(SUPPORTED_SCENE_CAPABILITIES.at(-2)).toBe('light-lines-v1');
    expect(missingSceneCapabilities(scene)).toEqual([]);
  });
});
