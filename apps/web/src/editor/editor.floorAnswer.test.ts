// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_FLOOR_KEY, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, FLOOR_ANSWER_MEMBERS, floorAnswerMember } from '@keyif/scene-engine';
import { FLOOR_MATERIALS } from './materials';
import { type EditorProduct } from './editor.api';
import { useEditorStore } from './editor.store';
import { useFloorMemory } from './floorQuestion/floorMemory';
import { loadScene, product, sceneOf, state } from './recessTestKit';

/** M9-9 9b (spec §4.2, §5, §6): the floor answer in the editor store, the refused-save repair and the per-design memory. */
const surface = (id: string): EditorProduct =>
  ({ ...product(id, { anchorType: 'SURFACE' }), kind: 'SURFACE', surface: { targets: ['FLOOR'], priceUnit: 'M2' } }) as never;
const CERAMIC = floorAnswerMember('CERAMIC');
const ceramic = surface(CERAMIC.productId);
const laminate = surface(DEFAULT_FLOOR_SURFACE_PRODUCT_ID);
const DEFAULT = { key: BUILTIN_FLOOR_KEY, productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID };

beforeEach(() => {
  loadScene(sceneOf([]), []);
});

describe('applyFloorAnswer', () => {
  it('writes the member with its product in ONE commit; one undo restores the previous floor', () => {
    state().setFloor(DEFAULT);
    const steps = state().past.length;
    expect(state().applyFloorAnswer({ type: 'CERAMIC', product: ceramic })).toEqual({ status: 'applied', ref: { key: CERAMIC.key, productId: CERAMIC.productId } });
    expect(state().scene!.floor).toEqual({ key: 'floor/white-tile', productId: CERAMIC.productId });
    expect(state().products[CERAMIC.productId]).toBeDefined();
    expect(state().past.length).toBe(steps + 1);
    state().undo();
    expect(state().scene!.floor).toEqual(DEFAULT);
  });

  it('Parke on the CV2-19 default is unchanged and makes no history entry (owner answer O1 b′)', () => {
    state().setFloor(DEFAULT);
    const steps = state().past.length;
    expect(state().applyFloorAnswer({ type: 'PARQUET', product: laminate }).status).toBe('unchanged');
    expect(state().applyFloorAnswer({ type: 'PARQUET', product: null }).status).toBe('unchanged');
    expect(state().past.length).toBe(steps);
    expect(state().scene!.floor).toEqual(DEFAULT);
  });

  it('Parke on the bare built-in with no usable product is unchanged too', () => {
    const steps = state().past.length;
    expect(state().scene!.floor).toEqual({ key: BUILTIN_FLOOR_KEY });
    expect(state().applyFloorAnswer({ type: 'PARQUET', product: null }).status).toBe('unchanged');
    expect(state().past.length).toBe(steps);
  });

  it('an unusable member writes its built-in key alone', () => {
    expect(state().applyFloorAnswer({ type: 'CERAMIC', product: { ...ceramic, available: false } })).toEqual({ status: 'applied', ref: { key: 'floor/white-tile' } });
    expect(state().scene!.floor).toEqual({ key: 'floor/white-tile' });
    // A product with another id is never used for the member.
    state().undo();
    expect(state().applyFloorAnswer({ type: 'CERAMIC', product: laminate }).ref).toEqual({ key: 'floor/white-tile' });
  });

  it('leaves a user floor alone without force, and replaces it with force', () => {
    state().setFloor({ key: 'floor/walnut' });
    const steps = state().past.length;
    expect(state().applyFloorAnswer({ type: 'CERAMIC', product: ceramic })).toEqual({ status: 'own' });
    expect(state().past.length).toBe(steps);
    expect(state().scene!.floor).toEqual({ key: 'floor/walnut' });
    expect(state().applyFloorAnswer({ type: 'CERAMIC', product: ceramic, force: true }).status).toBe('applied');
    expect(state().scene!.floor.productId).toBe(CERAMIC.productId);
  });

  it('re-answering replaces an earlier answer without force', () => {
    state().applyFloorAnswer({ type: 'CERAMIC', product: ceramic });
    const carpet = surface(floorAnswerMember('CARPET').productId);
    expect(state().applyFloorAnswer({ type: 'CARPET', product: carpet }).status).toBe('applied');
    expect(state().scene!.floor).toEqual({ key: 'floor/carpet-beige', productId: floorAnswerMember('CARPET').productId });
  });
});

describe('member keys and the read-only guard', () => {
  it('every member key is a built-in floor of the library (L6)', () => {
    for (const m of FLOOR_ANSWER_MEMBERS) expect(FLOOR_MATERIALS.map((f) => f.key)).toContain(m.key);
  });
  it('read-only answers { status: none } and writes nothing (M2)', () => {
    useEditorStore.setState({ readOnly: true });
    expect(state().applyFloorAnswer({ type: 'CERAMIC', product: ceramic })).toEqual({ status: 'none' });
    expect(state().scene!.floor).toEqual({ key: BUILTIN_FLOOR_KEY });
    useEditorStore.setState({ readOnly: false });
  });
});

describe('restoreBuiltinSurfaces with floor members (R7)', () => {
  it('a refused member goes back to its own key, outside history', () => {
    state().applyFloorAnswer({ type: 'CERAMIC', product: ceramic });
    const steps = state().past.length;
    expect(state().restoreBuiltinSurfaces('FLOOR')).toBe(true);
    expect(state().scene!.floor).toEqual({ key: 'floor/white-tile' });
    expect(state().past.length).toBe(steps);
    expect(state().restoreBuiltinSurfaces('FLOOR')).toBe(false);
  });
});

describe('floor memory', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useFloorMemory.getState().reset();
  });

  it('survives a reload (a fresh mirror reads localStorage)', () => {
    useFloorMemory.getState().set('d1', 'floor', { kind: 'answered', type: 'PARQUET' });
    useFloorMemory.getState().reset();
    expect(useFloorMemory.getState().get('d1', 'floor')).toEqual({ kind: 'answered', type: 'PARQUET' });
    expect(useFloorMemory.getState().get('d2', 'floor')).toBeNull();
  });

  it('works for the page when storage throws', () => {
    const original = Storage.prototype.setItem;
    const getItem = Storage.prototype.getItem;
    Storage.prototype.setItem = () => { throw new Error('blocked'); };
    Storage.prototype.getItem = () => { throw new Error('blocked'); };
    try {
      expect(useFloorMemory.getState().get('d1', 'floor')).toBeNull();
      useFloorMemory.getState().set('d1', 'floor', { kind: 'kept' });
      expect(useFloorMemory.getState().get('d1', 'floor')).toEqual({ kind: 'kept' });
    } finally {
      Storage.prototype.setItem = original;
      Storage.prototype.getItem = getItem;
    }
  });
});
