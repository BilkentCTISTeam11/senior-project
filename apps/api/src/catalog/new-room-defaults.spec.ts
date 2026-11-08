import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FLOOR_KEY,
  BUILTIN_WALL_KEY,
  DEFAULT_DOOR_76_PRODUCT_ID,
  DEFAULT_DOOR_96_PRODUCT_ID,
  DEFAULT_DOOR_PRODUCT_ID,
  DEFAULT_FLOOR_SURFACE,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  DEFAULT_WALL_SURFACE,
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
} from '@keyif/scene-engine';
import { g1aAssetId, g1aFamilies, g1aNameTr } from '@keyif/catalog-manifest/opening-g1a';
import { loadOpeningDefaults } from '@keyif/catalog-manifest/opening-delta';
import { seedIds } from '@keyif/catalog-manifest/seed-import';
import { loadNamedSurfaceSet, surfaceIds } from '@keyif/catalog-manifest/surface-import';
import {
  DEFAULT_DOOR_76_PRODUCT_ID as CANONICAL_DOOR_76,
  DEFAULT_DOOR_96_PRODUCT_ID as CANONICAL_DOOR_96,
  DEFAULT_DOOR_PRODUCT_ID as CANONICAL_DOOR,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID as CANONICAL_FLOOR,
  DEFAULT_WALL_SURFACE_PRODUCT_ID as CANONICAL_WALL,
  NEW_ROOM_DOOR_MODEL_ID,
  NEW_ROOM_FLOOR_PRODUCT_KEY,
  NEW_ROOM_WALL_PRODUCT_KEY,
} from '@keyif/catalog-manifest/new-room-defaults';
import { OPENING_FIXTURE_SET, sha256 } from '@keyif/catalog-manifest';

/**
 * CV2-19 C: the web app cannot import `@keyif/catalog-manifest`, so `@keyif/scene-engine` mirrors the new-room default products as
 * literals (like `DEFAULT_SPOT_PRODUCT_ID`). The API depends on both, so it pins each mirror to its derivation and to the seed data.
 */
describe('new-room default products (CV2-19 C)', () => {
  it('each mirrored id equals the canonical derivation of @keyif/catalog-manifest', () => {
    expect(DEFAULT_WALL_SURFACE_PRODUCT_ID).toBe(CANONICAL_WALL);
    expect(DEFAULT_FLOOR_SURFACE_PRODUCT_ID).toBe(CANONICAL_FLOOR);
    expect(DEFAULT_DOOR_PRODUCT_ID).toBe(CANONICAL_DOOR);
    expect(DEFAULT_DOOR_76_PRODUCT_ID).toBe(CANONICAL_DOOR_76);
    expect(DEFAULT_DOOR_96_PRODUCT_ID).toBe(CANONICAL_DOOR_96);
  });

  it('the surface ids are uuid5("surface:<productKey>:product") of the importer (surfaceIds)', () => {
    const w1a = loadNamedSurfaceSet('w1a').set.records.find((r) => r.productKey === NEW_ROOM_WALL_PRODUCT_KEY);
    const w1b = loadNamedSurfaceSet('w1b').set.records.find((r) => r.productKey === NEW_ROOM_FLOOR_PRODUCT_KEY);
    expect(w1a && surfaceIds(w1a).productId).toBe(DEFAULT_WALL_SURFACE_PRODUCT_ID);
    expect(w1b && surfaceIds(w1b).productId).toBe(DEFAULT_FLOOR_SURFACE_PRODUCT_ID);
  });

  it('the wall product exists in w1a and targets WALL; the floor product exists in w1b and targets FLOOR', () => {
    const w1a = loadNamedSurfaceSet('w1a').set.records.find((r) => r.productKey === NEW_ROOM_WALL_PRODUCT_KEY)!;
    const w1b = loadNamedSurfaceSet('w1b').set.records.find((r) => r.productKey === NEW_ROOM_FLOOR_PRODUCT_KEY)!;
    expect(w1a.spec.targets).toContain('WALL');
    expect(w1b.spec.targets).toContain('FLOOR');
    expect(w1a.price).toBe(250);
    expect(w1b.price).toBe(1150);
    expect(DEFAULT_WALL_SURFACE.productKey).toBe(w1a.productKey);
    expect(DEFAULT_FLOOR_SURFACE.productKey).toBe(w1b.productKey);
  });

  it('the stored MaterialRef keys are the scene built-ins', () => {
    expect(DEFAULT_WALL_SURFACE.key).toBe(BUILTIN_WALL_KEY);
    expect(DEFAULT_FLOOR_SURFACE.key).toBe(BUILTIN_FLOOR_KEY);
    expect(BUILTIN_WALL_KEY).toBe('wall/paint-white');
    expect(BUILTIN_FLOOR_KEY).toBe('floor/oak-light');
  });

  it('the door is the 86 cm Amerikan 6 panel white of the g1a set, default leaf of its size family', () => {
    expect(NEW_ROOM_DOOR_MODEL_ID).toBe(g1aAssetId('amerikan6-beyaz', 86));
    const family = g1aFamilies().find((f) => f.members.some((m) => m.modelId === NEW_ROOM_DOOR_MODEL_ID));
    expect(family).toBeDefined();
    expect(family!.look).toBe('amerikan6-beyaz');
    expect(family!.members.find((m) => m.modelId === NEW_ROOM_DOOR_MODEL_ID)!.isDefault).toBe(true);
    expect(g1aNameTr('amerikan6-beyaz', 86)).toContain('86');
  });

  // Independent of the new derivation: the importer's own `seedIds` on the g1a record identity (`record.familyKey` formula asserted by the
  // delta verifier) and the committed price overlay of the opening delta.
  it.each([
    [76, DEFAULT_DOOR_76_PRODUCT_ID, 5250],
    [86, DEFAULT_DOOR_PRODUCT_ID, 5500],
    [96, DEFAULT_DOOR_96_PRODUCT_ID, 5900],
  ])('the %i cm door: seedIds(record).productId equals the constant and the overlay price is %i', (leaf, constant, price) => {
    const modelId = g1aAssetId('amerikan6-beyaz', leaf);
    const fixture = OPENING_FIXTURE_SET[modelId];
    expect(fixture).toMatchObject({ kind: 'door', category: 'kapi', operation: 'SINGLE_LEAF' });
    const record = { source: 'renoda-fixture', modelId, familyKey: `renoda-fixture:family:${sha256(modelId).slice(0, 32)}`, images: [] };
    expect(seedIds(record as never).productId).toBe(constant);
    expect(loadOpeningDefaults().productPrices[modelId]).toBe(price);
  });
});
