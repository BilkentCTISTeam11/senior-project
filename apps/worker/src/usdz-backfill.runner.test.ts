import { expect, it, vi } from 'vitest';
const { query, convert } = vi.hoisted(() => ({ query: vi.fn(), convert: vi.fn() }));
vi.mock('./db.js', () => ({ pool: { query } }));
vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'runner' } }));
vi.mock('./storage.js', () => ({ getObject: vi.fn(), putObject: vi.fn() }));
vi.mock('./convert.js', () => ({ glbToUsdz: convert, usdzObjectKey: vi.fn() }));
import { backfillUsdz } from './usdz-backfill.js';

it('refuses BLENDER_MODE=runner before reading or writing anything: the worker owns the Blender socket', async () => {
  await expect(backfillUsdz()).rejects.toThrow(/cannot run with BLENDER_MODE=runner: the worker process owns the Blender socket/);
  expect(query).not.toHaveBeenCalled();
  expect(convert).not.toHaveBeenCalled();
});
