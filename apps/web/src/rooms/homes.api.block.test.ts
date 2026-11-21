import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type * as Client from '../api/client';

/** P3-5 5b S6: the web calls of the block mode. */
const apiMock = vi.fn();
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof Client>()), api: (...args: unknown[]) => apiMock(...args) }));
const { placeCaptureBlock, addDoorConnection, blockPlacementErrorKind, placementErrorKind } = await import('./homes.api');

beforeEach(() => apiMock.mockReset().mockResolvedValue({}));
const err = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: 'x' });

it('placeCaptureBlock is one PUT to the capture-blocks route with the base and the poses', async () => {
  const body = { baseUpdatedAt: '2026-11-15T10:00:00Z', spaces: [{ id: 'n1', x: 1, z: 2, rotationY: 0.5 }, { id: 'n2', x: 3, z: 2, rotationY: 0.5 }] };
  await placeCaptureBlock('h1', 'aaaaaaaa-0000-4000-8000-000000000001', body);
  expect(apiMock).toHaveBeenCalledTimes(1);
  expect(apiMock).toHaveBeenCalledWith('/homes/h1/capture-blocks/aaaaaaaa-0000-4000-8000-000000000001/placement', { method: 'PUT', body });
});

it('addDoorConnection is the create-connection call with kind DOOR (no base unless given)', async () => {
  await addDoorConnection('h1', { spaceAId: 'a', openingAId: 'da', spaceBId: 'n1', openingBId: 'nd' });
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/connections', { method: 'POST', body: { kind: 'DOOR', spaceAId: 'a', openingAId: 'da', spaceBId: 'n1', openingBId: 'nd' } });
  await addDoorConnection('h1', { spaceAId: 'a', openingAId: 'da', spaceBId: 'n1', openingBId: 'nd', baseUpdatedAt: 'T' });
  expect(apiMock).toHaveBeenLastCalledWith('/homes/h1/connections', { method: 'POST', body: { kind: 'DOOR', spaceAId: 'a', openingAId: 'da', spaceBId: 'n1', openingBId: 'nd', baseUpdatedAt: 'T' } });
});

it('BLOCK_CHANGED and HOME_CHANGED both mean "reload and try again"; the other codes keep the placement mapping', () => {
  expect(blockPlacementErrorKind(err(409, 'BLOCK_CHANGED'))).toBe('changed');
  expect(blockPlacementErrorKind(err(409, 'HOME_CHANGED'))).toBe('changed');
  expect(blockPlacementErrorKind(err(409, 'STAIR_OVERLAP'))).toBe('stairOverlap');
  expect(blockPlacementErrorKind(err(422, 'STAIR_PARAMS'))).toBe('stairParams');
  expect(blockPlacementErrorKind(err(404, 'HOME_NOT_FOUND'))).toBe('gone');
  expect(blockPlacementErrorKind(new Error('boom'))).toBe('other');
  // The single-room mapping is untouched: its endpoint never answers BLOCK_CHANGED.
  expect(placementErrorKind(err(409, 'BLOCK_CHANGED'))).toBe('other');
});
