import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, link, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import { requireEmbeddedGlb } from './glb-budget.js';
import {
  inspectImage,
  inspectModel,
  normalizedPath,
  readUnderRoot,
  writeOutputs,
} from './inspect.js';
import { runCli } from './cli.js';
import { buildParametricBox, readGlb, writeGlb } from '../glb.js';
const roots: string[] = [];
const fixture = async () => {
  const root = await mkdtemp(join('/tmp', 'cv2-05a-review-test-'));
  roots.push(root);
  return root;
};
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
function glb(json: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(json));
  const result = Buffer.alloc(20 + body.length);
  result.write('glTF');
  result.writeUInt32LE(2, 4);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(body.length, 12);
  result.writeUInt32LE(0x4e4f534a, 16);
  body.copy(result, 20);
  return result;
}
const model = () => ({
  buffers: [{ byteLength: 12 }],
  bufferViews: [{ buffer: 0, byteLength: 12 }],
  accessors: [{ bufferView: 0, count: 1, type: 'VEC3', componentType: 5126 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
});
describe('review security regression coverage', () => {
  it('validates allocation budgets before invoking any GLB decoder', () => {
    expect(() => requireEmbeddedGlb(glb(model()))).not.toThrow();
    const huge = model();
    huge.accessors[0]!.count = 2 ** 31;
    expect(() => requireEmbeddedGlb(glb(huge))).toThrow('accessor_budget');
    const missing = model();
    delete (missing.accessors[0] as { bufferView?: number }).bufferView;
    expect(() => requireEmbeddedGlb(glb(missing))).toThrow();
    expect(() =>
      requireEmbeddedGlb(glb({ ...model(), accessors: [{ ...model().accessors[0], sparse: {} }] })),
    ).toThrow('sparse_unsupported');
    expect(() => requireEmbeddedGlb(glb({ extensionsUsed: ['unknown'] }))).toThrow(
      'extension_unsupported',
    );
    const vertices = model();
    vertices.buffers[0]!.byteLength = vertices.bufferViews[0]!.byteLength = 150001 * 12;
    vertices.accessors[0]!.count = 150001;
    expect(() => requireEmbeddedGlb(glb(vertices))).toThrow('vertex_budget');
    const meshopt = {
      extensionsUsed: ['EXT_meshopt_compression'],
      buffers: [{ byteLength: 1 }],
      bufferViews: [
        {
          buffer: 0,
          byteLength: 1,
          extensions: { EXT_meshopt_compression: { count: 2 ** 30, byteStride: 4 } },
        },
      ],
    };
    expect(() => requireEmbeddedGlb(glb(meshopt))).toThrow('meshopt_budget');
    let nested: unknown = {};
    for (let i = 0; i < 70; i++) nested = { extras: nested };
    expect(() => requireEmbeddedGlb(glb(nested))).toThrow('json_depth_budget');
  });
  it('rejects FIFO and hardlinks without hanging', async () => {
    const root = await fixture();
    execFileSync('mkfifo', [join(root, 'pipe')]);
    await expect(readUnderRoot(root, 'pipe')).rejects.toThrow('not_regular_file');
    await writeFile(join(root, 'one'), 'x', { mode: 0o600 });
    await link(join(root, 'one'), join(root, 'two'));
    await expect(readUnderRoot(root, 'two')).rejects.toThrow('hardlink_not_allowed');
  });
  it('rejects SVG and times out bounded child inspection', async () => {
    const root = await fixture();
    await writeFile(
      join(root, 'image.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"/>',
      { mode: 0o600 },
    );
    await expect(inspectImage(root, 'image.svg', 'studio_render')).rejects.toThrow(
      'image_format_unsupported',
    );
    await expect(inspectModel(root, 'image.svg', { timeoutMs: 1 })).rejects.toThrow(
      'inspection_timeout',
    );
  });
  it('rejects unsupported embedded texture MIME types', async () => {
    const root = await fixture();
    const doc = await readGlb(await buildParametricBox({ width: 1, height: 1, depth: 1 }));
    const texture = doc
      .createTexture()
      .setImage(new Uint8Array([1, 2, 3]))
      .setMimeType('image/gif');
    doc.getRoot().listMaterials()[0]!.setBaseColorTexture(texture);
    await writeFile(join(root, 'gif.glb'), await writeGlb(doc), { mode: 0o600 });
    await expect(inspectModel(root, 'gif.glb')).rejects.toThrow('texture_format_unsupported');
  });
  it('normalizes paths without converting backslashes and sanitizes captured per-record errors', async () => {
    const root = await fixture();
    expect(normalizedPath(root, join(root, 'private.glb'))).toBe('private.glb');
    expect(() => normalizedPath(root, 'a\\b')).toThrow('unsafe_path');
    const row = {
      source: 'abo',
      modelId: 'm',
      status: 'ok',
      metadata: {},
      primary: { path: join(root, 'private.glb') },
      mobile: { path: '../secret' },
      images: [],
    };
    await writeFile(join(root, 'in.jsonl'), JSON.stringify(row), { mode: 0o600 });
    const out = join(root, 'facts.json');
    expect(
      await runCli(['inspect', '--root', root, '--input', join(root, 'in.jsonl'), '--out', out]),
    ).toBe(2);
    const raw = await readFile(out, 'utf8');
    expect(raw).not.toContain(root);
    expect(JSON.parse(raw).records[0].facts.errors).toEqual([
      { path: 'private.glb', error: 'file_missing' },
      { path: '<invalid-path>', error: 'unsafe_path' },
    ]);
    await writeFile(join(root, 'invalid.jsonl'), '{"secret-input":', { mode: 0o600 });
    const invalidOut = join(root, 'invalid-facts.json');
    expect(
      await runCli(['inspect', '--root', root, '--input', 'invalid.jsonl', '--out', invalidOut]),
    ).toBe(2);
    expect(JSON.parse(await readFile(invalidOut, 'utf8')).descriptorErrors).toEqual([
      { lineIndex: 0, error: 'invalid_json' },
    ]);
    await expect(runCli(['inspect', '--root', '--input', 'invalid.jsonl'])).rejects.toThrow(
      /^invalid_cli_flag$/,
    );
    await expect(readUnderRoot(root, 'absent')).rejects.toThrow(/^file_missing$/);
  });
  it('captures malformed JSONL descriptors at their original zero-based line index and continues', async () => {
    const root = await fixture();
    await writeFile(
      join(root, 'box.glb'),
      await buildParametricBox({ width: 1, height: 1, depth: 1 }),
      { mode: 0o600 },
    );
    const row = {
      source: 'abo',
      modelId: 'valid',
      status: 'ok',
      metadata: {},
      primary: { path: 'box.glb' },
      mobile: { path: 'box.glb' },
      images: [],
    };
    const lines = [
      '{"private":',
      '',
      JSON.stringify({ secret: '/private/host-path' }),
      JSON.stringify({ ...row, modelId: 'm'.repeat(257) }),
      JSON.stringify(row),
    ];
    await writeFile(join(root, 'input.jsonl'), lines.join('\n'), { mode: 0o600 });
    const out = join(root, 'facts.json');
    expect(await runCli(['inspect', '--root', root, '--input', 'input.jsonl', '--out', out])).toBe(
      2,
    );
    const raw = await readFile(out, 'utf8');
    const result = JSON.parse(raw);
    expect(result.descriptorErrors).toEqual([
      { lineIndex: 0, error: 'invalid_json' },
      { lineIndex: 2, error: 'invalid_descriptor' },
      { lineIndex: 3, error: 'invalid_descriptor' },
    ]);
    expect(result.records).toHaveLength(1);
    expect(result.records[0].modelId).toBe('valid');
    expect(result.records[0].facts.primary.triangles).toBe(12);
    expect(raw).not.toContain('/private/host-path');
    expect(raw).not.toContain(root);
    expect((await stat(out)).mode & 0o777).toBe(0o600);
  });
  it('preflights every target and does not publish partial outputs on staging failure', async () => {
    const root = await fixture();
    const existing = join(root, 'existing');
    await writeFile(existing, 'keep', { mode: 0o600 });
    await expect(
      writeOutputs([
        { path: join(root, 'new'), content: 'new' },
        { path: existing, content: 'bad' },
      ]),
    ).rejects.toThrow('output_exists');
    expect(await readdir(root)).toEqual(['existing']);
    expect(await readFile(existing, 'utf8')).toBe('keep');
    await expect(
      writeOutputs([
        { path: join(root, 'new'), content: 'new' },
        { path: join(root, 'x'.repeat(260)), content: 'bad' },
      ]),
    ).rejects.toThrow();
    expect(await readdir(root)).toEqual(['existing']);
    await expect(
      writeOutputs([{ path: join(root, 'absent-dir/out'), content: 'new' }]),
    ).rejects.toThrow(/^file_missing$/);
    await writeOutputs([
      { path: join(root, 'new'), content: 'new' },
      { path: join(root, 'second'), content: 'ok' },
    ]);
    expect((await stat(join(root, 'new'))).mode & 0o777).toBe(0o600);
  });
});

describe('synthetic explicit-selection dry-run', () => {
  it('bootstraps separately, hashes selection input, exits zero with unselected quarantine, blocks changed selection, repeats identical bytes', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const root = await fixture();
    const handoff = 'local appearance/front evidence';
    const handoffHash = sha256(handoff);
    const artefact = { path: 'handoff.md', sha256: handoffHash };
    const licence = {
      id: 'CC-BY-4.0',
      termsUrl: 'https://example.test/licence',
      attribution: 'Amazon.com — edited',
      changes: 'Edited',
      author: 'Amazon.com',
      sourceUrl: 'https://example.test/source',
    };
    const asset = {
      path: 'model.glb',
      sha256: sha256('model'),
      bytes: 100,
      triangles: 12,
      maxTexturePx: 0,
      unreadableTexture: false,
      pbr: { everyPrimitiveHasMaterial: true, unlit: false, materialCount: 1, primitiveCount: 1 },
      bounds: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] },
      origin: 'measured_bounds',
      front: { value: '+Z', artifactSha256: handoffHash },
    };
    const inputs: Record<string, unknown> = {
      'mapped.json': [{ id: 'm', item_id: 'item', slug: 'chair', name: 'Private', ext: [1, 1, 1] }],
      'families.json': { family: ['m'] },
      'curated.json': [{ id: 'm', family: 'family' }],
      'sam.json': [
        {
          name: 'review',
          category: 'chair',
          source: 'source',
          status: 'review',
          photo: 'https://example.test/photo',
          licence: 'CC0-1.0',
          author: 'Artist',
        },
      ],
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
      'facts.json': {
        schemaVersion: 1,
        records: [
          {
            source: 'abo',
            modelId: 'm',
            status: 'ok',
            facts: {
              nameTr: 'Sandalye',
              descriptionTr: 'Ahşap sandalye',
              primary: asset,
              mobile: { ...asset, path: 'mobile.glb' },
              images: [1, 2].map((n) => ({
                path: `${n}.png`,
                sha256: sha256(String(n)),
                bytes: 100,
                width: 800,
                height: 800,
                role: 'catalogue_photo',
                licence,
              })),
              modelProvenance: {
                licence,
                appearance: { value: 'described', artifactSha256: artefact.sha256 },
              },
            },
          },
        ],
      },
    };
    await Promise.all(
      Object.entries(inputs).map(([path, value]) =>
        writeFile(join(root, path), stableJson(value), { mode: 0o600 }),
      ),
    );
    await writeFile(join(root, 'handoff.md'), handoff, { mode: 0o600 });
    const flags = [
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
      'r1',
    ];
    const selectionPath = join(root, 'selection.json');
    expect(await runCli(['emit-selection', ...flags, '--selection-out', selectionPath])).toBe(0);
    const initialSelectionBytes = await readFile(selectionPath);
    const initialSelection = JSON.parse(initialSelectionBytes.toString('utf8'));
    expect(
      initialSelection.sourceArtifacts.every((a: { kind: string }) =>
        ['source_list', 'taxonomy'].includes(a.kind),
      ),
    ).toBe(true);
    expect(initialSelection.sourceArtifacts.map((a: { path: string }) => a.path).sort()).toEqual(
      [
        'mapped.json',
        'families.json',
        'curated.json',
        'sam.json',
        'categories.json',
        'roles.json',
      ].sort(),
    );
    const revisedFacts = structuredClone(inputs['facts.json']) as { records: { status: string }[] };
    revisedFacts.records[0]!.status = 'review';
    await writeFile(join(root, 'revised-facts.json'), stableJson(revisedFacts), { mode: 0o600 });
    const revisedFlags = flags.map((value) =>
      value === 'facts.json' ? 'revised-facts.json' : value,
    );
    expect(
      await runCli([
        'emit-selection',
        ...revisedFlags,
        '--selection-out',
        join(root, 'revised-selection.json'),
      ]),
    ).toBe(0);
    expect(await readFile(join(root, 'revised-selection.json'))).toEqual(initialSelectionBytes);
    const outputFlags = (prefix: string) => [
      '--manifest-out',
      join(root, `${prefix}-manifest.json`),
      '--report-out',
      join(root, `${prefix}-report.json`),
      '--registry-out',
      join(root, `${prefix}-registry.json`),
    ];
    expect(
      await runCli(['dry-run', ...flags, '--selection', selectionPath, ...outputFlags('one')]),
    ).toBe(0);
    expect(
      await runCli(['dry-run', ...flags, '--selection', 'selection.json', ...outputFlags('two')]),
    ).toBe(0);
    const report = JSON.parse(await readFile(join(root, 'one-report.json'), 'utf8'));
    expect(report.quarantine).toEqual(['renoda-sam3d:review']);
    expect(report.seedAdmissible).toBe(true);
    expect(report.sourceArtifacts).toContainEqual({
      path: 'selection.json',
      sha256: sha256(await readFile(selectionPath)),
      kind: 'selection',
    });
    for (const kind of ['manifest', 'report', 'registry']) {
      expect(await readFile(join(root, `one-${kind}.json`))).toEqual(
        await readFile(join(root, `two-${kind}.json`)),
      );
      expect((await stat(join(root, `one-${kind}.json`))).mode & 0o777).toBe(0o600);
    }
    const selection = JSON.parse(await readFile(selectionPath, 'utf8'));
    selection.records = [];
    selection.revision = 'r2';
    await writeFile(join(root, 'changed.json'), stableJson(selection), { mode: 0o600 });
    expect(
      await runCli(['dry-run', ...flags, '--selection', 'changed.json', ...outputFlags('changed')]),
    ).toBe(2);
    expect(
      JSON.parse(await readFile(join(root, 'changed-report.json'), 'utf8')).records[0].reasons,
    ).toContain('selection_mismatch');
    // Owner revision 2 keeps opening rows as quarantine, outside selected taxonomy blockers.
    const updatedRoles = structuredClone(inputs['roles.json']) as Record<string, unknown>;
    updatedRoles.stor = {
      role: 'opening',
      mounts: ['wall'],
      defaultMount: 'wall',
      originRules: {},
    };
    await writeFile(join(root, 'roles.json'), stableJson(updatedRoles), { mode: 0o600 });
    await writeFile(
      join(root, 'categories.json'),
      stableJson({
        categories: [
          { slug: 'chair', parentSlug: null },
          { slug: 'stor', parentSlug: null },
        ],
      }),
      { mode: 0o600 },
    );
    await writeFile(
      join(root, 'sam.json'),
      stableJson([
        {
          name: 'roller-blind',
          category: 'stor',
          mount: 'wall',
          status: 'ok',
          source: 'source',
          photo: 'https://example.test/photo',
          licence: 'CC0-1.0',
          author: 'Artist',
        },
      ]),
      { mode: 0o600 },
    );
    expect(
      await runCli([
        'emit-selection',
        ...flags,
        '--selection-out',
        join(root, 'opening-selection.json'),
      ]),
    ).toBe(0);
    expect(
      await runCli([
        'dry-run',
        ...flags,
        '--selection',
        'opening-selection.json',
        ...outputFlags('opening'),
      ]),
    ).toBe(0);
    const openingReport = JSON.parse(await readFile(join(root, 'opening-report.json'), 'utf8'));
    expect(openingReport.taxonomyBlockers).toEqual({});
    expect(openingReport.taxonomyQuarantine).toEqual({ stor: { total: 1, selected: 0 } });
  });
});
