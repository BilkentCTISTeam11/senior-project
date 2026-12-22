import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema } from './index';

const roomsDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../apps/api/assets/rooms',
);

describe('seed room templates', () => {
  it('contains six RoomDocument v1 files that satisfy the shared contract', async () => {
    const files = (await readdir(roomsDirectory))
      .filter((file) => file.endsWith('.json') && file !== 'index.json')
      .sort();

    expect(files).toHaveLength(6);

    for (const file of files) {
      const document: unknown = JSON.parse(await readFile(path.join(roomsDirectory, file), 'utf8'));
      expect(RoomDocumentSchema.parse(document).raisedAreas, file).toEqual([]);
      // CV3-01a: wall ids are minted per room; a template seed never carries them.
      expect(document, file).not.toHaveProperty('walls');
    }
  });
});
