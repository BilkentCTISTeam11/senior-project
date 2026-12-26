import { describe, expect, it } from 'vitest';
import {
  KitchenRunSchema,
  PlacedItemConfigSchema,
  PlacedItemSchema,
  SCENE_CAPABILITIES,
  SceneDocumentSchema,
  emptyScene,
  parseSceneCapabilities,
  requiredSceneCapabilities,
} from './index';

const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56 };
const item = {
  id: 'i1', productId: 'p1', assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const,
};
const run = { id: 'r1', kind: 'BASE' as const, wall: { wallId: 'w-1' } };

describe('CV3-01a scene fields', () => {
  it('accepts a configured, run-owned and slotted item and defaults options, fixedEnd and inset', () => {
    const parsed = PlacedItemSchema.parse({ ...item, config, runId: 'r1', runOffset: 0.6, slot: { hostItemId: 'i0', key: 'oven' } });
    expect(parsed.config).toEqual({ ...config, options: {} });
    expect(parsed.runOffset).toBe(0.6);
    expect(KitchenRunSchema.parse(run)).toEqual({ ...run, fixedEnd: 'START', inset: 0 });
    expect(KitchenRunSchema.parse({ ...run, fixedEnd: 'END', inset: 0.3, corners: { start: 'r2', end: 'r3' } }).corners).toEqual({ start: 'r2', end: 'r3' });
    expect(KitchenRunSchema.parse({ ...run, corners: {} }).corners).toEqual({});
    expect(KitchenRunSchema.parse({ ...run, wall: { structureId: 's1', side: 'B' } }).wall).toEqual({ structureId: 's1', side: 'B' });
    // CV3-04 (ADR-04-1): the run's worktop finish.
    expect(KitchenRunSchema.parse({ ...run, worktop: { finish: 'oak' } }).worktop).toEqual({ finish: 'oak' });
  });

  it('keeps legacy scenes unchanged (no CV3 keys added)', () => {
    const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), items: [item] });
    expect(scene).not.toHaveProperty('kitchenRuns');
    expect(scene.items[0]).not.toHaveProperty('config');
    expect(scene.items[0]).not.toHaveProperty('runId');
    expect(scene.items[0]).not.toHaveProperty('slot');
    expect(scene.items[0]).not.toHaveProperty('runOffset');
  });

  it.each([
    ['a negative offset', -0.01],
    ['an offset over 30 m', 30.01],
    ['a non-finite offset', Number.POSITIVE_INFINITY],
  ])('rejects a run offset with %s', (_label, runOffset) => {
    expect(PlacedItemSchema.safeParse({ ...item, runId: 'r1', runOffset }).success).toBe(false);
  });

  it.each([
    ['width over 6 m', { ...config, width: 6.01 }],
    ['height over 3.2 m', { ...config, height: 3.3 }],
    ['depth over 1.2 m', { ...config, depth: 1.3 }],
    ['a zero width', { ...config, width: 0 }],
    ['a fractional revision', { ...config, templateRev: 1.5 }],
    ['a revision above 999 999 999 (review S1: beyond int4 it was a 500)', { ...config, templateRev: 1_000_000_000 }],
    ['a revision beyond int4', { ...config, templateRev: 2_147_483_648 }],
    ['an unknown key (strict)', { ...config, scale: 2 }],
    ['an upper-case option id', { ...config, frontFinish: 'Oak' }],
    ['an option id over 40 chars', { ...config, handle: 'a'.repeat(41) }],
    ['a nested option value', { ...config, options: { doors: { n: 2 } } }],
    ['a long option string', { ...config, options: { colour: 'x'.repeat(65) } }],
    ['an option key starting with a digit', { ...config, options: { '1a': true } }],
    ['an option key over 32 chars', { ...config, options: { ['a'.repeat(33)]: true } }],
    ['more than 32 options', { ...config, options: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i])) }],
  ])('rejects a config with %s', (_label, value) => {
    expect(PlacedItemConfigSchema.safeParse(value).success).toBe(false);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('rejects the option key %s', (key) => {
    const options = JSON.parse(`{"${key}": 1}`) as Record<string, unknown>;
    expect(PlacedItemConfigSchema.safeParse({ ...config, options }).success).toBe(false);
  });

  it('accepts the highest revision (999 999 999)', () => {
    expect(PlacedItemConfigSchema.safeParse({ ...config, templateRev: 999_999_999 }).success).toBe(true);
  });

  it('accepts 32 options', () => {
    const options = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, i]));
    expect(PlacedItemConfigSchema.safeParse({ ...config, options }).success).toBe(true);
  });

  it.each([
    ['the 01a start/end shape (no legacy reader)', { ...run, start: 0, end: 2.4 }],
    ['the 01a corner field', { ...run, corner: { runId: 'r2', at: 'END' } }],
    ['a negative inset', { ...run, inset: -0.1 }],
    ['an inset over 30 m', { ...run, inset: 30.5 }],
    ['an unknown fixed end', { ...run, fixedEnd: 'MIDDLE' }],
    ['an unknown corners key', { ...run, corners: { left: 'r2' } }],
    ['an empty corner run id', { ...run, corners: { start: '' } }],
    ['an unknown kind', { ...run, kind: 'TALL' }],
    ['a wall ref with both forms', { ...run, wall: { wallId: 'w', structureId: 's', side: 'A' } }],
    ['an unknown side', { ...run, wall: { structureId: 's', side: 'C' } }],
    ['an unknown key (strict)', { ...run, colour: 'red' }],
    ['a plinth too high', { ...run, plinth: { height: 0.25, recess: 0.05, finish: 'oak' } }],
    ['a cornice without finish', { ...run, cornice: { height: 0.05 } }],
    ['a corner run id over 64 chars', { ...run, corners: { end: 'x'.repeat(65) } }],
    ['a worktop without finish (CV3-04)', { ...run, worktop: {} }],
    ['a worktop with an upstand (CV3-04 O2: no upstand in v1)', { ...run, worktop: { finish: 'oak', upstand: 0.1 } }],
    ['a worktop finish that is not an option id', { ...run, worktop: { finish: 'Oak Laminate' } }],
  ])('rejects a run with %s', (_label, value) => {
    expect(KitchenRunSchema.safeParse(value).success).toBe(false);
  });

  it('rejects a slot or item with unknown keys and more than 8 runs', () => {
    expect(PlacedItemSchema.safeParse({ ...item, slot: { hostItemId: 'h', key: 'oven', depth: 1 } }).success).toBe(false);
    expect(PlacedItemSchema.safeParse({ ...item, runId: 'x'.repeat(65) }).success).toBe(false);
    const runs = Array.from({ length: 9 }, (_, i) => ({ ...run, id: `r${i}` }));
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('room'), kitchenRuns: runs }).success).toBe(false);
    expect(SceneDocumentSchema.safeParse({ ...emptyScene('room'), kitchenRuns: runs.slice(0, 8) }).success).toBe(true);
  });

  it('parses stored scenes with dangling run, slot and corner references (checked by validateScene instead)', () => {
    const scene = {
      ...emptyScene('room'),
      items: [{ ...item, runId: 'gone', slot: { hostItemId: 'gone', key: 'oven' } }],
      kitchenRuns: [{ ...run, corners: { end: 'gone' } }, { ...run }],
    };
    expect(SceneDocumentSchema.safeParse(scene).success).toBe(true);
  });
});

describe('CV3-01a scene capabilities', () => {
  it('requires custom-furniture-v1 only for CV3 content', () => {
    const scene = emptyScene('room');
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, kitchenRuns: [] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, items: [PlacedItemSchema.parse(item)] })).toEqual([]);
    for (const extra of [{ config: { ...config, options: {} } }, { runId: 'r1' }, { slot: { hostItemId: 'h', key: 'k' } }, { runOffset: 0.4 }])
      expect(requiredSceneCapabilities({ ...scene, items: [{ ...PlacedItemSchema.parse(item), ...extra }] })).toEqual(['custom-furniture-v1']);
    expect(requiredSceneCapabilities({ ...scene, kitchenRuns: [KitchenRunSchema.parse(run)] })).toEqual(['custom-furniture-v1']);
  });

  it('CV3-04: requires custom-furniture-v2 too only when a run has a worktop', () => {
    const scene = emptyScene('room');
    const plain = KitchenRunSchema.parse({ ...run, plinth: { height: 0.1, recess: 0.05, finish: 'oak' }, cornice: { height: 0.05, finish: 'oak' } });
    const worktop = KitchenRunSchema.parse({ ...run, id: 'r2', worktop: { finish: 'oak' } });
    expect(SCENE_CAPABILITIES).toEqual(['custom-furniture-v1', 'custom-furniture-v2', 'custom-furniture-v3', 'modular-v1', 'modular-v2', 'recess-ceiling-v1', 'item-params-v1', 'item-host-v1', 'curtain-layers-v1', 'skirting-v1', 'material-color-v1', 'design-zones-v1', 'design-walls-v1', 'design-openings-v1', 'design-wall-openings-v1', 'match-origin-v1', 'storage-shelf-v1', 'wall-treatments-v1', 'saved-cameras-v1', 'light-profiles-v1', 'light-lines-v1', 'bedding-fold-v1', 'bedding-drape-v1', 'saved-cameras-v2', 'external-products-v1', 'electrical-points-v1']);
    expect(requiredSceneCapabilities({ ...scene, kitchenRuns: [plain] })).toEqual(['custom-furniture-v1']);
    expect(requiredSceneCapabilities({ ...scene, kitchenRuns: [plain, worktop] })).toEqual(['custom-furniture-v1', 'custom-furniture-v2']);
  });

  it('parses the header: absent or empty is none, keys are trimmed', () => {
    expect([...parseSceneCapabilities(undefined)]).toEqual([]);
    expect([...parseSceneCapabilities('')]).toEqual([]);
    expect([...parseSceneCapabilities(' custom-furniture-v1 , other,')]).toEqual(['custom-furniture-v1', 'other']);
    expect([...parseSceneCapabilities(['a', 'b'])]).toEqual(['a', 'b']);
  });
});
