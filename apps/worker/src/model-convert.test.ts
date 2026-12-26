/** GENEL-27: a full disk is no property of the file. */
import { readdir } from 'node:fs/promises';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { objToGlb } from './model-convert.js';

vi.mock('node:fs/promises', async (original) => ({ ...(await original<typeof fs>()), writeFile: vi.fn() }));

it('an OBJ that cannot be written to the temporary folder is an ordinary error, and the folder is removed', async () => {
  const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  vi.mocked(fs.writeFile).mockRejectedValue(full);
  const folders = async () => (await readdir(tmpdir())).filter((name) => name.startsWith('keyif-obj-'));
  const before = await folders();
  await expect(objToGlb(Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 1\nf 1 2 3\n'))).rejects.toBe(full);
  expect(await folders()).toEqual(before);
});
