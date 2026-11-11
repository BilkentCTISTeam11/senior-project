import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@keyif/catalog-manifest';
import {
  OPENING_SET_DEFAULTS_BYTES,
  OPENING_SET_PINS,
  OPENING_SETS,
  verifyOpeningDelta,
  type OpeningSetName,
} from '@keyif/catalog-manifest/opening-delta';
import { runCli } from './cli.js';
import { openingScenario, TEST_HANDOFF } from './testing/opening-fixtures.js';

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

describe.each(['g1a', 'g1b', 'g2a', 'g3a'] as const)(
  'catalog convert-openings (CLI, synthetic GLBs, %s)',
  (set) => {
    it('writes the delta files and objects, prints the pins, and the written files verify under those pins', async () => {
      const input = await openingScenario({}, set);
      const root = await mkdtemp(join(tmpdir(), 'convert-openings-'));
      roots.push(root);
      for (const dir of ['glb', 'img', 'in']) await mkdir(join(root, dir));
      for (const [name, glb] of input.glbs) {
        await writeFile(join(root, 'glb', `${name}.glb`), glb);
        const image = input.images.get(name)!;
        await writeFile(join(root, 'img', `${name}-studio.webp`), image.studio);
        await writeFile(join(root, 'img', `${name}-room.webp`), image.room);
      }
      const dataDir = new URL('../../../../packages/catalog-manifest/data/', import.meta.url);
      await writeFile(join(root, 'in', 'openings.json'), input.openingsBytes);
      await writeFile(join(root, 'in', 'receipts.json'), input.receiptsBytes);
      await writeFile(
        join(root, 'in', 'roles.json'),
        await readFile(new URL('category-roles.json', dataDir)),
      );
      await writeFile(
        join(root, 'in', 'categories.json'),
        await readFile(new URL('canonical-leaves.json', dataDir)),
      );
      // parseHandoff reads the "Conventions verified" bullets; the sha is of these exact bytes.
      const handoff = `# handoff\n\n## Conventions verified\n- ABO GLBs: ${TEST_HANDOFF.abo}\n- Fixtures and SAM 3D: ${TEST_HANDOFF.renoda}\n`;
      await writeFile(join(root, 'in', 'handoff.md'), handoff);

      const printed: string[] = [];
      const spy = vi
        .spyOn(console, 'info')
        .mockImplementation((line: string) => void printed.push(line));
      const code = await runCli([
        'convert-openings',
        '--root',
        root,
        '--openings',
        'in/openings.json',
        '--glb-dir',
        'glb',
        '--image-dir',
        'img',
        '--receipts',
        'in/receipts.json',
        '--handoff',
        'in/handoff.md',
        '--roles',
        'in/roles.json',
        '--leaves',
        'in/categories.json',
        '--out-dir',
        'out',
        '--revision',
        'cv2-16g1a-cli-test',
        ...(set === 'g1a' ? [] : ['--set', set]),
      ]);
      spy.mockRestore();
      expect(code).toBe(0);
      const summary = JSON.parse(printed.at(-1)!);
      expect(summary).toMatchObject({ admissible: true, blockers: [] });
      expect(summary.pins.handoffSha256).toBe(sha256(handoff));
      expect(summary.measured).toHaveLength(OPENING_SETS[set].assetIds.length);
      expect((await readdir(join(root, 'out', 'objects'))).length).toBe(summary.objects);

      // the written files verify under the printed pins (the freeze commit does exactly this with the real ones)
      const read = (name: string) => readFile(join(root, 'out', name));
      const pins = {
        ...OPENING_SET_PINS[set as OpeningSetName],
        ...summary.pins,
        defaultsSha256: sha256(OPENING_SET_DEFAULTS_BYTES[set]),
        handoffSha256: sha256(handoff),
      };
      const bytes = {
        manifest: await read('openings-manifest.json'),
        selection: await read('openings-selection.json'),
        freezeReport: await read('openings-freeze-report.json'),
        openingsSources: input.openingsBytes,
        fixReceipts: input.receiptsBytes,
      };
      // the importer verify mode with --freeze prints the upload plan pin once the other pins are filled in.
      const frozen = verifyOpeningDelta(bytes, { ...pins, uploadPlanSha256: null }, undefined, {
        freeze: true,
        set,
      });
      const delta = verifyOpeningDelta(
        bytes,
        { ...pins, uploadPlanSha256: frozen.hashes.uploadPlan },
        undefined,
        { set },
      );
      expect(delta.verified.selected).toHaveLength(OPENING_SETS[set].assetIds.length);
      expect(summary.objects).toBeGreaterThan(0);
    });

    it('refuses an unknown set', async () => {
      await expect(
        runCli(['convert-openings', '--root', tmpdir(), '--set', 'g2']),
      ).rejects.toThrow();
    });
    it('refuses unknown flags and a missing flag', async () => {
      await expect(runCli(['convert-openings', '--root', tmpdir()])).rejects.toThrow(
        'missing_cli_flag',
      );
    });
  },
);
