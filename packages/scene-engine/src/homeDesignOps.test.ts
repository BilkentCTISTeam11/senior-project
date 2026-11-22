import { describe, expect, it } from 'vitest';
import { emptyScene, SceneDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import { applyHomeDesignOp, inverseHomeDesignOp, type HomeDesignOp } from './homeDesignOps';

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const V1 = '33333333-3333-4333-8333-333333333333';
const ALLOW = { allowColorHex: true };

const zone = (kind: string, id: string, finish?: object) => ({
  id, kind, polygon: [[0, 0], [1, 0], [1, 1]], ...(finish ? { finish } : {}),
});
function sceneWith(extra: Record<string, unknown> = {}): SceneDocument {
  return SceneDocumentSchema.parse({ ...emptyScene('r'), ...extra });
}
const ok = (scene: SceneDocument, op: HomeDesignOp, options = ALLOW) => {
  const r = applyHomeDesignOp(scene, op, options);
  if (!r.ok) throw new Error(`refused: ${r.code} ${r.message}`);
  return r;
};

describe('homeDesignOps', () => {
  it('SET_FLOOR replaces the floor and reports the previous one', () => {
    const scene = sceneWith({ floor: { key: 'floor/oak-light', productId: P1 } });
    const r = ok(scene, { kind: 'SET_FLOOR', value: { key: 'floor/tile', productId: P2, variantId: V1 } });
    expect(r.scene.floor).toEqual({ key: 'floor/tile', productId: P2, variantId: V1 });
    expect(r.previous).toEqual({ key: 'floor/oak-light', productId: P1 });
    expect(scene.floor.productId).toBe(P1); // input untouched
    expect(r.scene.defaultWall).toEqual(scene.defaultWall);
  });

  it('SET_DEFAULT_WALL replaces only defaultWall and keeps explicit wall finishes', () => {
    const scene = sceneWith({ walls: [{ wallIndex: 1, material: { key: 'wall/brick' } }] });
    const r = ok(scene, { kind: 'SET_DEFAULT_WALL', value: { key: 'wall/paint-blue', colorHex: '#112233' } });
    expect(r.scene.defaultWall).toEqual({ key: 'wall/paint-blue', colorHex: '#112233' });
    expect(r.scene.walls).toEqual(scene.walls);
    expect(r.previous).toEqual(scene.defaultWall);
  });

  it('SET_CEILING sets a ceiling where there was none (previous null) and the inverse removes it', () => {
    const scene = sceneWith();
    expect(scene.ceiling).toBeUndefined();
    const r = ok(scene, { kind: 'SET_CEILING', value: { key: 'ceiling/white' } });
    expect(r.scene.ceiling).toEqual({ key: 'ceiling/white' });
    expect(r.previous).toBeNull();
    const back = ok(r.scene, inverseHomeDesignOp('SET_CEILING', r.previous));
    expect('ceiling' in back.scene).toBe(false);
    expect(JSON.stringify(back.scene)).toBe(JSON.stringify(scene));
  });

  it('SET_BASEBOARD creates a default baseboard, or swaps the material and keeps height, thickness, profile and per-wall overrides', () => {
    const fresh = ok(sceneWith(), { kind: 'SET_BASEBOARD', value: { key: 'skirting/white' } });
    expect(fresh.scene.baseboard).toEqual({ key: 'skirting/white', height: 0.1, thickness: 0.015 });
    expect(fresh.previous).toBeNull();
    const existing = sceneWith({
      baseboard: { key: 'skirting/old', height: 0.12, thickness: 0.02, profile: 'rounded', matchFloor: true, productId: P1,
        wallOverrides: [{ wallIndex: 0, at: [0, 0], enabled: false }] },
    });
    const r = ok(existing, { kind: 'SET_BASEBOARD', value: { key: 'skirting/oak', productId: P2 } });
    expect(r.scene.baseboard).toMatchObject({ key: 'skirting/oak', productId: P2, height: 0.12, thickness: 0.02, profile: 'rounded' });
    expect(r.scene.baseboard?.matchFloor).toBeUndefined(); // an explicit material replaces "match the floor"
    expect(r.scene.baseboard?.wallOverrides).toHaveLength(1);
    expect(r.previous).toEqual(existing.baseboard);
  });

  it('zone floors keep their finish and are counted (floor); ceiling zones likewise for SET_CEILING; other ops count none', () => {
    const scene = sceneWith({
      designZones: [
        zone('FLOOR_ZONE', 'z1', { key: 'floor/tile', productId: P1 }),
        zone('FLOOR_ZONE', 'z2'),
        zone('FLOOR_ZONE', 'z3', { key: 'floor/marble' }),
        zone('CEILING_ZONE', 'c1', { key: 'ceiling/wood' }),
      ],
    });
    const floor = ok(scene, { kind: 'SET_FLOOR', value: { key: 'floor/oak' } });
    expect(floor.zonesKept).toBe(2); // z1 and z3 carry their own finish; z2 has none, so it follows the room floor
    expect(floor.scene.designZones).toEqual(scene.designZones);
    expect(ok(scene, { kind: 'SET_CEILING', value: { key: 'ceiling/white' } }).zonesKept).toBe(1);
    expect(ok(scene, { kind: 'SET_DEFAULT_WALL', value: { key: 'wall/x' } }).zonesKept).toBe(0);
    expect(ok(scene, { kind: 'SET_BASEBOARD', value: { key: 'skirting/x' } }).zonesKept).toBe(0);
  });

  it('is idempotent: the second application changes nothing and reports the value it just set as previous', () => {
    const op: HomeDesignOp = { kind: 'SET_FLOOR', value: { key: 'floor/oak', productId: P1 } };
    const once = ok(sceneWith(), op);
    const twice = ok(once.scene, op);
    expect(JSON.stringify(twice.scene)).toBe(JSON.stringify(once.scene));
    expect(twice.changed).toBe(false);
    expect(once.changed).toBe(true);
    expect(twice.previous).toEqual(op.kind === 'SET_FLOOR' ? op.value : null);
  });

  it.each([
    ['SET_FLOOR', { key: 'floor/a', productId: P1 }, { key: 'floor/b', colorHex: '#aabbcc' }],
    ['SET_DEFAULT_WALL', { key: 'wall/a' }, { key: 'wall/b', productId: P2, variantId: V1 }],
    ['SET_CEILING', { key: 'c/a' }, { key: 'c/b', colorHex: '#000000' }],
    ['SET_BASEBOARD', { key: 'skirting/a', height: 0.09 }, { key: 'skirting/b', productId: P1 }],
  ] as const)('%s: the inverse op restores the previous field byte-identically', (kind, before, value) => {
    const field = kind === 'SET_FLOOR' ? 'floor' : kind === 'SET_DEFAULT_WALL' ? 'defaultWall' : kind === 'SET_CEILING' ? 'ceiling' : 'baseboard';
    const scene = sceneWith({ [field]: before });
    const applied = ok(scene, { kind, value } as HomeDesignOp);
    const restored = ok(applied.scene, inverseHomeDesignOp(kind, applied.previous));
    expect(JSON.stringify(restored.scene)).toBe(JSON.stringify(scene));
  });

  it('refuses invalid references and leaves nothing half-applied', () => {
    const scene = sceneWith();
    const bad = (op: unknown, options = ALLOW) => applyHomeDesignOp(scene, op as HomeDesignOp, options);
    expect(bad({ kind: 'SET_FLOOR', value: { key: '' } }).ok).toBe(false);
    expect(bad({ kind: 'SET_FLOOR', value: { key: 'f', productId: 'not-a-uuid' } }).ok).toBe(false);
    expect(bad({ kind: 'SET_FLOOR', value: { key: 'f', productId: P1, colorHex: '#aabbcc' } }).ok).toBe(false); // colour excludes a product
    expect(bad({ kind: 'SET_FLOOR', value: { key: 'f', colorHex: '#AABBCC' } }).ok).toBe(false); // lowercase only
    expect(bad({ kind: 'SET_BASEBOARD', value: { key: 's', variantId: V1 } }).ok).toBe(false); // variant needs product
    expect(bad({ kind: 'SET_BASEBOARD', value: { key: 's', colorHex: '#aabbcc' } }).ok).toBe(false); // baseboard colour is not released
    expect(bad({ kind: 'SET_FLOOR', value: null }).ok).toBe(false);
    expect(bad({ kind: 'SET_FLOOR' }).ok).toBe(false);
    expect(bad({ kind: 'SET_NOTHING', value: { key: 'x' } }).ok).toBe(false);
    expect(bad({ kind: 'SET_FLOOR', restore: null }).ok).toBe(false); // floor and wall always exist
    expect(bad({ kind: 'SET_FLOOR', value: { key: 'f' }, extra: 1 }).ok).toBe(true); // unknown keys on the op are ignored
  });

  it('refuses colorHex when material-color-v1 is not allowed, for a set; a restore of stored content is exempt', () => {
    const scene = sceneWith();
    const r = applyHomeDesignOp(scene, { kind: 'SET_FLOOR', value: { key: 'f', colorHex: '#aabbcc' } }, { allowColorHex: false });
    expect(r).toMatchObject({ ok: false, code: 'COLOR_NOT_ALLOWED' });
    expect(applyHomeDesignOp(scene, { kind: 'SET_FLOOR', value: { key: 'f', productId: P1 } }, { allowColorHex: false }).ok).toBe(true);
    expect(applyHomeDesignOp(scene, inverseHomeDesignOp('SET_FLOOR', { key: 'f', colorHex: '#aabbcc' }), { allowColorHex: false }).ok).toBe(true);
  });

  it('kept (per op): exactly what the op leaves untouched; zonesKept is the sum', () => {
    const scene = sceneWith({
      walls: [{ wallIndex: 0, material: { key: 'wall/brick' } }, { wallIndex: 2, material: { key: 'wall/stone' } }],
      structureFinishes: [{ structureId: 's1', material: { key: 'wall/paint' } }],
      designZones: [
        zone('FLOOR_ZONE', 'f1', { key: 'floor/tile' }),
        zone('FLOOR_ZONE', 'f2'),
        zone('CEILING_ZONE', 'c1', { key: 'ceiling/wood' }),
        { id: 'w1', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1, finish: { key: 'wall/panel' } },
        { id: 'w2', kind: 'WALL_ZONE', wallId: 'w0', from: 1, to: 2 },
      ],
      baseboard: {
        key: 'skirting/a', height: 0.1,
        wallOverrides: [
          { wallIndex: 0, at: [0, 0], enabled: true, style: { key: 'skirting/b', height: 0.1 } },
          { wallIndex: 1, at: [4, 0], enabled: false },
          { wallIndex: 2, at: [4, 3], enabled: true },
        ],
      },
    });
    const kept = (kind: HomeDesignOp['kind'], value = { key: 'x/new' }) => ok(scene, { kind, value } as HomeDesignOp);
    expect(kept('SET_FLOOR').kept).toEqual({ zones: 1, walls: 0, structures: 0, baseboardOverrides: 0 });
    expect(kept('SET_CEILING').kept).toEqual({ zones: 1, walls: 0, structures: 0, baseboardOverrides: 0 });
    const wall = kept('SET_DEFAULT_WALL');
    expect(wall.kept).toEqual({ zones: 1, walls: 2, structures: 1, baseboardOverrides: 0 });
    expect(wall.zonesKept).toBe(4);
    const board = kept('SET_BASEBOARD');
    expect(board.kept).toEqual({ zones: 0, walls: 0, structures: 0, baseboardOverrides: 1 });
    expect(board.zonesKept).toBe(1);
  });
});
