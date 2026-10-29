/** Data-only Kenney conversion. Run with an extracted official kit directory; no code from that directory is executed. */
import { Document, NodeIO } from '@gltf-transform/core';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  catalogCategoryForCaptureKey,
  getCaptureKeyDef,
  type AnchorType,
} from '@keyif/scene-schema';
import { allPassed, proxyChecks, inspectGlb, type SizeRangesCm } from '../../src/admin/glb-inspect';

const root = path.resolve(__dirname, '../../../..');
const output = path.join(root, 'seed/proxy-meshes');
interface Source {
  code: string;
  name: string;
  file: string;
  captureKeys: string[];
  anchorType: AnchorType;
  fixtureType: string;
  source: string;
  reuse: boolean;
  target: number[];
}
export async function convertProxyMeshes(kit: string) {
  const sources = JSON.parse(await readFile(path.join(output, 'sources.json'), 'utf8')) as Source[];
  const io = new NodeIO();
  const manifest = [];
  const register = [];
  let total = 0;
  for (const source of sources) {
    for (const key of source.captureKeys) {
      if (!getCaptureKeyDef(key)?.allowedAnchors.includes(source.anchorType))
        throw new Error(`Invalid anchor ${source.anchorType} for ${key}`);
    }
    const input = path.resolve(source.reuse ? root : kit, source.source);
    const doc = await io.read(input);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const node of doc.getRoot().listNodes()) {
      const matrix = node.getWorldMatrix();
      for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
        const positions = primitive.getAttribute('POSITION')!;
        for (let i = 0; i < positions.getCount(); i++) {
          const v = positions.getElement(i, []);
          for (let axis = 0; axis < 3; axis++) {
            const value =
              matrix[axis]! * v[0]! +
              matrix[4 + axis]! * v[1]! +
              matrix[8 + axis]! * v[2]! +
              matrix[12 + axis]!;
            min[axis] = Math.min(min[axis]!, value);
            max[axis] = Math.max(max[axis]!, value);
          }
        }
      }
    }
    // Existing baked models retain their dimensions. New assets bake metres per axis into vertices.
    const scale = [0, 1, 2].map((axis) =>
      source.reuse ? 1 : source.target[axis]! / (max[axis]! - min[axis]!),
    );
    const centre = [
      (min[0]! + max[0]!) / 2,
      min[1]!,
      source.anchorType === 'WALL' ? min[2]! : (min[2]! + max[2]!) / 2,
    ];
    const next = new Document();
    const buffer = next.createBuffer();
    const scene = next.createScene();
    const materialMap = new Map();
    for (const material of doc.getRoot().listMaterials()) {
      const name = /carpet|fabric|cushion|pillow/i.test(material.getName())
        ? 'Tint'
        : material.getName();
      materialMap.set(
        material,
        next
          .createMaterial(name)
          .setBaseColorFactor(material.getBaseColorFactor())
          .setMetallicFactor(material.getMetallicFactor())
          .setRoughnessFactor(material.getRoughnessFactor()),
      );
    }
    for (const node of doc.getRoot().listNodes()) {
      const matrix = node.getWorldMatrix();
      for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
        const original = primitive.getAttribute('POSITION')!;
        const normal = primitive.getAttribute('NORMAL');
        const positions = new Float32Array(original.getCount() * 3);
        const normals = new Float32Array(original.getCount() * 3);
        // Cofactors give inverse-transpose normals, including source node transforms and nonuniform scaling.
        const a = [matrix[0]! * scale[0]!, matrix[1]! * scale[1]!, matrix[2]! * scale[2]!];
        const b = [matrix[4]! * scale[0]!, matrix[5]! * scale[1]!, matrix[6]! * scale[2]!];
        const c = [matrix[8]! * scale[0]!, matrix[9]! * scale[1]!, matrix[10]! * scale[2]!];
        const cross = (u: number[], v: number[]) => [
          u[1]! * v[2]! - u[2]! * v[1]!,
          u[2]! * v[0]! - u[0]! * v[2]!,
          u[0]! * v[1]! - u[1]! * v[0]!,
        ];
        const cofactors = [cross(b, c), cross(c, a), cross(a, b)];
        for (let i = 0; i < original.getCount(); i++) {
          const v = original.getElement(i, []);
          const n = normal?.getElement(i, []) ?? [0, 1, 0];
          const transformed = [0, 1, 2].map(
            (axis) =>
              cofactors[0]![axis]! * n[0]! +
              cofactors[1]![axis]! * n[1]! +
              cofactors[2]![axis]! * n[2]!,
          );
          const length = Math.hypot(...transformed);
          for (let axis = 0; axis < 3; axis++) {
            positions[i * 3 + axis] =
              (matrix[axis]! * v[0]! +
                matrix[4 + axis]! * v[1]! +
                matrix[8 + axis]! * v[2]! +
                matrix[12 + axis]! -
                centre[axis]!) *
              scale[axis]!;
            normals[i * 3 + axis] = transformed[axis]! / length;
          }
        }
        const mesh = next.createMesh().addPrimitive(
          next
            .createPrimitive()
            .setAttribute(
              'POSITION',
              next.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer),
            )
            .setAttribute(
              'NORMAL',
              next.createAccessor().setType('VEC3').setArray(normals).setBuffer(buffer),
            )
            .setMaterial(materialMap.get(primitive.getMaterial()) ?? null),
        );
        const indices = primitive.getIndices();
        if (indices)
          mesh
            .listPrimitives()[0]!
            .setIndices(
              next
                .createAccessor()
                .setType('SCALAR')
                .setArray(indices.getArray()!.slice())
                .setBuffer(buffer),
            );
        scene.addChild(next.createNode().setMesh(mesh));
      }
    }
    const bytes = await io.writeBinary(next);
    const glb = inspectGlb(Buffer.from(bytes));
    if (bytes.length > 100 * 1024 || glb.triangles > 5000)
      throw new Error(`Asset cap exceeded: ${source.code}`);
    total += bytes.length;
    if (total > 2 * 1024 * 1024) throw new Error('Total proxy cap exceeded');
    await writeFile(path.join(output, source.file), bytes);
    const ranges = Object.fromEntries(
      Object.entries(glb.size).flatMap(([axis, metres]) => [
        [axis + 'MinCm', Math.max(1, Math.round(metres * 100))],
        [axis + 'MaxCm', Math.max(1, Math.round(metres * 100))],
      ]),
    );
    if (
      !allPassed(
        proxyChecks(glb, bytes.length, ranges as unknown as SizeRangesCm, source.anchorType),
      )
    )
      throw new Error(`Proxy checks failed: ${source.code}`);
    manifest.push({
      code: source.code,
      name: source.name,
      file: source.file,
      categorySlug: catalogCategoryForCaptureKey(source.captureKeys[0]!) ?? null,
      captureKeys: source.captureKeys,
      anchorType: source.anchorType,
      fixtureType: source.fixtureType,
      ...ranges,
    });
    if (!source.reuse)
      register.push(
        `| \`proxy-meshes/${source.file}\` | \`${path.basename(source.source)}\` | [Furniture Kit](https://kenney.nl/assets/furniture-kit) | Kenney | CC0 1.0 | \`(${scale.map((axis) => axis.toFixed(6)).join(', ')})\` |`,
      );
    console.log(`${source.code}: ${bytes.length} bytes, ${glb.triangles} triangles`);
  }
  await writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const licencePath = path.join(root, 'seed/assets/LICENSES.md');
  const licence = (await readFile(licencePath, 'utf8')).split(
    '\n## Captured proxy models (M8-13)',
  )[0];
  await writeFile(
    licencePath,
    licence +
      '\n## Captured proxy models (M8-13)\n\nReused seed files: ' +
      sources
        .filter((source) => source.reuse)
        .map((source) => '`' + path.basename(source.source) + '`')
        .join(', ') +
      '.\n\nThe existing seed models are reused with their recorded conversions above. New models below bake source node transforms and per-axis scaling into vertices, with bottom-centre origins and the source +Z front. Materials use plain colours (no textures); fabric is named `Tint`.\n\n| Seed file | Source model | Source URL | Author | Licence | Applied scale factor (x, y, z) |\n| --- | --- | --- | --- | --- | --- |\n' +
      register.join('\n') +
      '\n\nThe Furniture Kit has no dishwasher model; that kind keeps the box fallback until the team adds one.\n',
  );
  console.log(`${manifest.length} templates, ${total} bytes total`);
}
if (require.main === module) {
  const kit = process.argv[2];
  if (!kit) throw new Error('Usage: tsx prisma/seed/convertProxyMeshes.ts <extracted-kit-path>');
  void convertProxyMeshes(path.resolve(kit)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
