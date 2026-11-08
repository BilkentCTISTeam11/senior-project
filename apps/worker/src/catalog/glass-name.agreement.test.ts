import { describe, expect, it } from 'vitest';
import { isGlassMaterialName } from '@keyif/catalog-manifest';
// The web rule is a pure module (no three import at runtime); it is read from source so the two cannot drift apart.
import { isGlassName } from '../../../web/src/editor/three/glassMaterial';

/**
 * CV2-16d1 / CV2-16g section 10 item 5: the importer gate decides "glass" by a case-sensitive `Glass` prefix on the MATERIAL name
 * (`isGlassMaterialName`, `packages/catalog-manifest/src/opening.ts`); the web decides by `isGlassName` (word based). They must agree
 * on every reviewed material name, otherwise a model the gate calls glazed would render opaque (or the reverse).
 */
describe('gate glass prefix rule vs web isGlassName', () => {
  const GLASS = ['Glass', 'GlassFrosted', 'GlassClear', 'Glass_Low', 'GlassPane', 'Glass2'];
  const NOT_GLASS = [
    'Cube',
    'Leaf',
    'Frame',
    'Spacer',
    'Bead',
    'Marble',
    'Handle',
    'Hinge',
    'Panel',
    'Lacquer',
    'Oak',
    'Anthracite',
    'Sill',
    'Seal',
    'Gasket',
    'Metal',
  ];
  it.each(GLASS)('%s is glass in both', (name) => {
    expect(isGlassMaterialName(name)).toBe(true);
    expect(isGlassName(name)).toBe(true);
  });
  it.each(NOT_GLASS)('%s is not glass in either', (name) => {
    expect(isGlassMaterialName(name)).toBe(false);
    expect(isGlassName(name)).toBe(false);
  });
  it('documents the known divergences, which is why only real panes may carry a Glass* name', () => {
    // The gate prefix is case-sensitive; the web folds case.
    expect(isGlassMaterialName('glass')).toBe(false);
    expect(isGlassName('glass')).toBe(true);
    // A frame around the glass: the web excludes it, the prefix would not - the generator names frames `Frame`.
    expect(isGlassMaterialName('GlassFrame')).toBe(true);
    expect(isGlassName('GlassFrame')).toBe(false);
    // A name that merely contains the word: the web counts it, the prefix does not.
    expect(isGlassMaterialName('WindowGlass')).toBe(false);
    expect(isGlassName('WindowGlass')).toBe(true);
  });
});
