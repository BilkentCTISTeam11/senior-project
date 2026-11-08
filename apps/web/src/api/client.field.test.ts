// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { BUILTIN_FLOOR_KEY, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, DEFAULT_WALL_SURFACE_PRODUCT_ID } from '@keyif/scene-engine';
import { emptyScene } from '@keyif/scene-schema';
import { useEditorStore } from '../editor/editor.store';
import { room } from '../editor/recessTestKit';
import { api, ApiError } from './client';

/** CV2-19 C: the wire body of a 422 SURFACE_PRODUCT_INVALID (HttpExceptionFilter.toBody) carries the field under `details`. */
afterEach(() => vi.unstubAllGlobals());

it('reads details.field of a real-shaped 422 body and drives a FLOOR-only revert', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    JSON.stringify({ statusCode: 422, code: 'SURFACE_PRODUCT_INVALID', message: 'Choose an active surface product for this target.', details: { field: 'FLOOR' } }),
    { status: 422, headers: { 'content-type': 'application/json' } },
  )));
  const error = await api('/designs/d', { method: 'PUT', body: {}, anonymous: true }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).field).toBe('FLOOR');

  const scene = emptyScene('r');
  useEditorStore.getState().load({
    designId: 'd', roomId: 'r', name: 'D', version: 1, room, products: [],
    scene: { ...scene, floor: { key: 'floor/oak-light', productId: DEFAULT_FLOOR_SURFACE_PRODUCT_ID }, defaultWall: { key: 'wall/paint-white', productId: DEFAULT_WALL_SURFACE_PRODUCT_ID } },
  });
  expect(useEditorStore.getState().restoreBuiltinSurfaces((error as ApiError).field as 'FLOOR')).toBe(true);
  const after = useEditorStore.getState().scene!;
  expect(after.floor).toEqual({ key: BUILTIN_FLOOR_KEY });
  expect(after.defaultWall.productId).toBe(DEFAULT_WALL_SURFACE_PRODUCT_ID);
});

it('still accepts a top-level field', () => {
  expect(new ApiError({ statusCode: 422, code: 'X', message: 'm', field: 'WALL' }).field).toBe('WALL');
});
