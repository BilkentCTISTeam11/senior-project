import { describe, expect, it } from 'vitest';
import { isGlassMaterialName, webLooksGlass, webNameWords } from '@keyif/catalog-manifest';
// The web rule is a pure module (no three import at runtime); it is read from source so the two cannot drift apart.
import { isGlassName, nameWords } from '../../../web/src/editor/three/glassMaterial';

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
  it('the gate mirror of the web rule equals the web rule on every name, divergent ones included', () => {
    for (const name of [
      ...GLASS,
      ...NOT_GLASS,
      'glass',
      'GlassFrame',
      'WindowGlass',
      'Cam',
      'kapi-cam',
      'CamCerceve',
      'Upper Panes',
      'CAMI',
      'Pane_2',
      'Camera',
      'Glazing',
    ]) {
      expect(webLooksGlass(name), name).toBe(isGlassName(name));
      expect(webNameWords(name), name).toEqual(nameWords(name));
    }
  });
  it('the divergent names are exactly the ones the gate refuses (opening_glass_name_divergent)', () => {
    // The gate requires webLooksGlass(name) === isGlassMaterialName(name) for every material of an opening model.
    for (const name of ['glass', 'WindowGlass', 'GlassFrame', 'Cam', 'kapi-cam'])
      expect(isGlassName(name) !== isGlassMaterialName(name), name).toBe(true);
    for (const name of [...GLASS, ...NOT_GLASS])
      expect(isGlassName(name) === isGlassMaterialName(name), name).toBe(true);
  });
});
