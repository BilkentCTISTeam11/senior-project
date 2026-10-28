import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, writeFile, mkdir, symlink, rm, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import sharp from 'sharp';
import { sha256 } from '@keyif/catalog-manifest';
import { buildParametricBox, readGlb, writeGlb } from '../glb.js';
import { inspectImage, inspectModel, readUnderRoot, writeExclusive } from './inspect.js';
import { runCli } from './cli.js';
const directory = dirname(fileURLToPath(import.meta.url));
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join('/tmp', 'cv2-05a-test-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
describe('bounded read-only catalogue inspection', { timeout: 60_000 }, () => {
  it('measures a synthetic parametric GLB without normalizing or changing source bytes', async () => {
    const root = await fixture();
    const bytes = await buildParametricBox({ width: 1, depth: 0.5, height: 0.75 });
    await writeFile(join(root, 'box.glb'), bytes);
    const facts = await inspectModel(root, 'box.glb');
    expect(facts.sha256).toBe(sha256(bytes));
    expect(facts.bytes).toBe(bytes.length);
    expect(facts.triangles).toBe(12);
    expect(facts.bounds).toEqual({ min: [-0.5, 0, -0.25], max: [0.5, 0.75, 0.25] });
    expect(facts.pbr).toMatchObject({
      everyPrimitiveHasMaterial: true,
      unlit: false,
      materialCount: 1,
    });
    expect(facts.front).toBeUndefined();
    expect(await readFile(join(root, 'box.glb'))).toEqual(bytes);
  });
  it('hashes actual image bytes and caps input pixels', async () => {
    const root = await fixture();
    const bytes = await sharp({
      create: { width: 800, height: 900, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    await writeFile(join(root, 'photo.png'), bytes);
    expect(await inspectImage(root, 'photo.png', 'studio_render')).toMatchObject({
      sha256: sha256(bytes),
      width: 800,
      height: 900,
      role: 'studio_render',
    });
    await expect(
      inspectImage(root, 'photo.png', 'studio_render', { maxInputPixels: 100 }),
    ).rejects.toThrow();
  });
  it('rejects final and intermediate symlink escapes, unsafe paths and nonfiles', async () => {
    const root = await fixture();
    const outside = await fixture();
    await writeFile(join(outside, 'secret'), 'private');
    await symlink(join(outside, 'secret'), join(root, 'link'));
    await symlink(outside, join(root, 'dir'));
    for (const path of [
      'link',
      'dir/secret',
      '../secret',
      '/etc/passwd',
      'http://example.test/file',
    ])
      await expect(readUnderRoot(root, path)).rejects.toThrow();
    await mkdir(join(root, 'folder'));
    await expect(readUnderRoot(root, 'folder')).rejects.toThrow('not_regular_file');
  });
  it('caps file size before reading and rejects malformed GLB without parsing external resources', async () => {
    const root = await fixture();
    await writeFile(join(root, 'big'), Buffer.alloc(1025));
    await expect(readUnderRoot(root, 'big', { hardReadCap: 1024 })).rejects.toThrow(
      'read_cap_exceeded',
    );
    await writeFile(join(root, 'bad.glb'), 'not a model');
    await expect(inspectModel(root, 'bad.glb')).rejects.toThrow('invalid_glb');
    const json = Buffer.from(
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'file:///etc/passwd', byteLength: 1 }],
      }).padEnd(160, ' '),
    );
    const bytes = Buffer.alloc(20 + json.length);
    bytes.write('glTF');
    bytes.writeUInt32LE(2, 4);
    bytes.writeUInt32LE(bytes.length, 8);
    bytes.writeUInt32LE(json.length, 12);
    bytes.writeUInt32LE(0x4e4f534a, 16);
    json.copy(bytes, 20);
    await writeFile(join(root, 'external.glb'), bytes);
    await expect(inspectModel(root, 'external.glb')).rejects.toThrow('external_resource');
  });
  it('reports unreadable embedded textures explicitly and does not promote unlit/missing-material primitives', async () => {
    const root = await fixture();
    const doc = await readGlb(await buildParametricBox({ width: 1, depth: 1, height: 1 }));
    const texture = doc
      .createTexture()
      .setImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      .setMimeType('image/png');
    doc.getRoot().listMaterials()[0]!.setBaseColorTexture(texture);
    await writeFile(join(root, 'bad-texture.glb'), await writeGlb(doc));
    expect((await inspectModel(root, 'bad-texture.glb')).unreadableTexture).toBe(true);
    doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!.setMaterial(null);
    await writeFile(join(root, 'no-material.glb'), await writeGlb(doc));
    expect((await inspectModel(root, 'no-material.glb')).pbr.everyPrimitiveHasMaterial).toBe(false);
  });
  it('exclusive output is 0600 and refuses existing files including symlinks', async () => {
    const root = await fixture();
    const out = join(root, 'out.json');
    await writeExclusive(out, '{}');
    expect((await stat(out)).mode & 0o777).toBe(0o600);
    await expect(writeExclusive(out, 'replacement')).rejects.toThrow();
    await symlink(out, join(root, 'symlink'));
    await expect(writeExclusive(join(root, 'symlink'), 'x')).rejects.toThrow();
    expect(await readFile(out, 'utf8')).toBe('{}');
  });
  it('inspect CLI uses measured files and explicit metadata, without loading environment clients', async () => {
    const root = await fixture();
    await writeFile(
      join(root, 'b.glb'),
      await buildParametricBox({ width: 1, depth: 1, height: 1 }),
    );
    await writeFile(
      join(root, 'p.png'),
      await sharp({ create: { width: 16, height: 16, channels: 3, background: '#123456' } })
        .png()
        .toBuffer(),
    );
    await writeFile(
      join(root, 'input.jsonl'),
      JSON.stringify({
        source: 'abo',
        modelId: 'm',
        status: 'ok',
        metadata: {},
        primary: { path: 'b.glb' },
        mobile: { path: 'b.glb' },
        images: [{ path: 'p.png', role: 'studio_render' }],
      }) + '\n',
    );
    const out = join(root, 'facts.json');
    expect(await runCli(['inspect', '--root', root, '--input', 'input.jsonl', '--out', out])).toBe(
      0,
    );
    const facts = JSON.parse(await readFile(out, 'utf8'));
    expect(facts.records[0].facts.primary.triangles).toBe(12);
    await expect(
      runCli(['inspect', '--root', root, '--input', 'input.jsonl', '--out', out]),
    ).rejects.toThrow();
  });
});

function assertInspectorSyntax(source: ts.SourceFile): void {
  const visit = (node: ts.Node) => {
    if (
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) ||
      (ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require')
    )
      throw new Error('Dynamic import not permitted in inspector graph');
    if (ts.isIdentifier(node) && node.text === 'fetch') throw new Error('Fetch not permitted');
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'globalThis' &&
      ts.isStringLiteral(node.argumentExpression) &&
      node.argumentExpression.text === 'fetch'
    )
      throw new Error('Fetch not permitted');
    ts.forEachChild(node, visit);
  };
  visit(source);
}
const forbiddenImport =
  /(?:config|\/db|storage|pipeline|dotenv|prisma|bullmq|ioredis|aws-sdk|^pg(?:\/|$)|^(?:node:)?(?:net|https?|http2|tls|dgram|dns)(?:\/|$)|^undici(?:\/|$))/;
describe('inspector transitive import graph', { timeout: 60_000 }, () => {
  it.each(['node:http2', 'node:tls', 'node:dgram', 'node:dns', 'http2', 'tls', 'dgram', 'dns'])(
    'rejects import %s',
    (name) => {
      expect(name).toMatch(forbiddenImport);
    },
  );
  it.each(['globalThis.fetch', 'globalThis["fetch"]'])(
    'rejects %s in the AST guard',
    (expression) => {
      expect(() =>
        assertInspectorSyntax(
          ts.createSourceFile(
            'blocked.ts',
            `${expression}("https://example.test")`,
            ts.ScriptTarget.Latest,
            true,
          ),
        ),
      ).toThrow('Fetch not permitted');
    },
  );
  it('can reach only glb helpers and pure package, never worker runtime/environment clients', async () => {
    const visited = new Set<string>();
    const walk = async (file: string): Promise<void> => {
      if (visited.has(file)) return;
      visited.add(file);
      const source = ts.createSourceFile(
        file,
        await readFile(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      assertInspectorSyntax(source);
      for (const statement of source.statements)
        if (ts.isImportDeclaration(statement)) {
          const path = (statement.moduleSpecifier as ts.StringLiteral).text;
          expect(path).not.toMatch(forbiddenImport);
          if (path.startsWith('.'))
            await walk(
              resolve(
                file,
                '..',
                path.endsWith('.js') ? path.replace(/\.js$/, '.ts') : `${path}.ts`,
              ),
            );
          if (path === '@keyif/catalog-manifest')
            await walk(resolve(directory, '../../../..', 'packages/catalog-manifest/src/index.ts'));
        }
      for (const statement of source.statements)
        if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
          const path = (statement.moduleSpecifier as ts.StringLiteral).text;
          if (path.startsWith('.'))
            await walk(
              resolve(
                file,
                '..',
                path.endsWith('.js')
                  ? path.replace(/\.js$/, '.ts')
                  : path.endsWith('.ts')
                    ? path
                    : `${path}.ts`,
              ),
            );
        }
    };
    await walk(resolve(directory, 'bundle-entry.ts'));
    await walk(resolve(directory, 'inspect.ts'));
    await walk(resolve(directory, 'cli.ts'));
    await walk(resolve(directory, 'inspect-child.ts'));
    expect(visited.size).toBeGreaterThan(5);
  });
});
