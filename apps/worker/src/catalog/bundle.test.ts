import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { sha256 } from '@keyif/catalog-manifest';
import { buildParametricBox } from '../glb.js';
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
describe('offline single-file inspector distribution', () => {
  it('supports --out-dir without changing bundle bytes or private permissions', async () => {
    const scratch = await mkdtemp('/tmp/cv2-05a-bundle-option-');
    try {
      const build = (directory: string) => {
        const result = spawnSync(
          process.execPath,
          ['apps/worker/scripts/build-catalog-inspector.mjs', '--out-dir', directory],
          { cwd: repository, encoding: 'utf8', timeout: 30000 },
        );
        expect(result.status, result.stderr).toBe(0);
        return JSON.parse(result.stdout) as { bundle: string; sha256: string };
      };
      const first = build(join(scratch, 'first'));
      const second = build(join(scratch, 'second'));
      expect(dirname(first.bundle)).toBe(join(scratch, 'first'));
      expect(dirname(second.bundle)).toBe(join(scratch, 'second'));
      expect(first.sha256).toBe(second.sha256);
      expect(await readFile(first.bundle)).toEqual(await readFile(second.bundle));
      expect(sha256(await readFile(first.bundle))).toBe(first.sha256);
      expect((await stat(dirname(first.bundle))).mode & 0o777).toBe(0o700);
      expect((await stat(first.bundle)).mode & 0o777).toBe(0o600);
      expect((await stat(`${first.bundle}.sha256`)).mode & 0o777).toBe(0o600);
      expect(await readFile(`${first.bundle}.sha256`, 'utf8')).toContain(first.sha256);
      expect(
        spawnSync(
          process.execPath,
          ['apps/worker/scripts/build-catalog-inspector.mjs', '--out-dir'],
          { cwd: repository },
        ).status,
      ).not.toBe(0);
      expect(
        spawnSync(
          process.execPath,
          ['apps/worker/scripts/build-catalog-inspector.mjs', '--out-dir', ''],
          { cwd: repository },
        ).status,
      ).not.toBe(0);
      expect(
        spawnSync(
          process.execPath,
          ['apps/worker/scripts/build-catalog-inspector.mjs', '--unknown'],
          { cwd: repository },
        ).status,
      ).not.toBe(0);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('builds reproducibly and inspects synthetic files with the same bundle as its isolated child', async () => {
    const build = () => {
      const result = spawnSync(
        process.execPath,
        ['apps/worker/scripts/build-catalog-inspector.mjs'],
        { cwd: repository, encoding: 'utf8', timeout: 30000 },
      );
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as {
        bundle: string;
        sha256: string;
        externalImports: string[];
      };
    };
    const built = build();
    expect(build()).toEqual(built);
    expect(built.externalImports).toContain('sharp');
    expect(built.externalImports).toContain('meshoptimizer');
    expect(
      built.externalImports.every(
        (p) =>
          p.startsWith('node:') ||
          [
            'sharp',
            'meshoptimizer',
            '@gltf-transform/core',
            '@gltf-transform/extensions',
            '@gltf-transform/functions',
          ].includes(p),
      ),
    ).toBe(true);
    expect(sha256(await readFile(built.bundle))).toBe(built.sha256);
    expect((await stat(built.bundle)).mode & 0o777).toBe(0o600);
    const root = await mkdtemp('/tmp/cv2-05a-bundle-smoke-');
    try {
      const glb = await buildParametricBox({ width: 1, height: 0.75, depth: 0.5 });
      const image = await sharp({
        create: { width: 800, height: 900, channels: 3, background: '#ffffff' },
      })
        .png()
        .toBuffer();
      await writeFile(join(root, 'box.glb'), glb, { mode: 0o600 });
      await writeFile(join(root, 'image.png'), image, { mode: 0o600 });
      await writeFile(
        join(root, 'input.jsonl'),
        JSON.stringify({
          source: 'abo',
          modelId: 'synthetic',
          status: 'ok',
          metadata: {},
          primary: { path: 'box.glb' },
          mobile: { path: 'box.glb' },
          images: [{ path: 'image.png', role: 'studio_render' }],
        }) + '\n',
        { mode: 0o600 },
      );
      const out = join(root, 'facts.json');
      const run = () =>
        spawnSync(
          process.execPath,
          [built.bundle, 'inspect', '--root', root, '--input', 'input.jsonl', '--out', out],
          {
            cwd: root,
            env: { ...process.env, NODE_PATH: resolve(repository, 'apps/worker/node_modules') },
            encoding: 'utf8',
            timeout: 30000,
          },
        );
      const result = run();
      expect(result.status, result.stderr).toBe(0);
      const facts = JSON.parse(await readFile(out, 'utf8'));
      expect(facts.records[0].facts.primary).toMatchObject({
        sha256: sha256(glb),
        triangles: 12,
        bounds: { min: [-0.5, 0, -0.25], max: [0.5, 0.75, 0.25] },
      });
      expect(facts.records[0].facts.images[0]).toMatchObject({
        sha256: sha256(image),
        width: 800,
        height: 900,
      });
      expect(facts.descriptorErrors).toEqual([]);
      expect(facts.records[0].facts.errors).toEqual([]);
      expect((await stat(out)).mode & 0o777).toBe(0o600);
      expect(await readFile(join(root, 'box.glb'))).toEqual(glb);
      const lists = {
        'mapped.json': [
          {
            id: 'synthetic',
            item_id: 'upstream',
            slug: 'chair',
            name: 'Synthetic',
            ext: [1, 0.75, 0.5],
          },
        ],
        'families.json': { family: ['synthetic'] },
        'curated.json': [{ id: 'synthetic', family: 'family' }],
        'sam.json': [],
        'categories.json': { categories: [{ slug: 'chair', parentSlug: null }] },
        'roles.json': {
          chair: {
            role: 'object',
            mounts: ['floor'],
            defaultMount: 'floor',
            originRules: {
              floor: {
                abo: 'bottom-centre',
                'renoda-sam3d': 'bottom-centre',
                'renoda-fixture': 'bottom-centre',
              },
            },
          },
        },
      };
      for (const [path, value] of Object.entries(lists))
        await writeFile(join(root, path), JSON.stringify(value), { mode: 0o600 });
      await writeFile(join(root, 'handoff.md'), 'synthetic attestation only', { mode: 0o600 });
      const common = [
        '--root',
        root,
        '--mapped',
        'mapped.json',
        '--families',
        'families.json',
        '--curated',
        'curated.json',
        '--sam',
        'sam.json',
        '--categories',
        'categories.json',
        '--roles',
        'roles.json',
        '--handoff',
        'handoff.md',
        '--facts',
        'facts.json',
        '--revision',
        'bundle-smoke',
      ];
      const invoke = (args: string[]) =>
        spawnSync(process.execPath, [built.bundle, ...args], {
          cwd: root,
          env: { ...process.env, NODE_PATH: resolve(repository, 'apps/worker/node_modules') },
          encoding: 'utf8',
          timeout: 30000,
        });
      expect(
        invoke(['emit-selection', ...common, '--selection-out', join(root, 'selection.json')])
          .status,
      ).toBe(0);
      const dry = invoke([
        'dry-run',
        ...common,
        '--selection',
        'selection.json',
        '--manifest-out',
        join(root, 'manifests.json'),
        '--report-out',
        join(root, 'report.json'),
        '--registry-out',
        join(root, 'registry.json'),
      ]);
      expect(dry.status, dry.stderr).toBe(2);
      const report = JSON.parse(await readFile(join(root, 'report.json'), 'utf8'));
      expect(report.selectedCount).toBe(1);
      expect(report.seedAdmissible).toBe(false);
      expect(report.records[0].reasons).not.toContain('facts_missing');
      expect(run().status).toBe(1); // Refuse overwriting the first inspection result.
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
});
