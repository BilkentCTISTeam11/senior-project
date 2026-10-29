import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { buildParametricBox, readGlb, writeGlb } from '../../src/glb.js';

export type Dims = { width: number; depth: number; height: number };
/** One GLB per `assetFactsViolations` code, all derived from a valid box of the given size. */
export async function variant(kind: string, dims: Dims): Promise<Buffer> {
  const base = await buildParametricBox(dims);
  const doc = await readGlb(base);
  const root = doc.getRoot();
  const node = root.listNodes()[0]!;
  const buffer = root.listBuffers()[0]!;
  const material = root.listMaterials()[0]!;
  switch (kind) {
    case 'triangles': {
      // 30 000 tiny triangles inside the box (bounds unchanged).
      const n = 30_000;
      const positions = new Float32Array(n * 9);
      for (let i = 0; i < n; i++) {
        const x = ((i % 100) / 100 - 0.5) * dims.width * 0.5;
        const y = ((i % 37) / 37) * dims.height * 0.5;
        const z = ((i % 53) / 53 - 0.5) * dims.depth * 0.5;
        positions.set([x, y, z, x + 1e-4, y, z, x, y + 1e-4, z], i * 9);
      }
      const prim = doc
        .createPrimitive()
        .setAttribute(
          'POSITION',
          doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer),
        )
        .setMaterial(material);
      node.setMesh(root.listMeshes()[0]!.addPrimitive(prim));
      break;
    }
    case 'texture': {
      const png = await sharp({
        create: { width: 2048, height: 2048, channels: 3, background: '#335577' },
      })
        .png()
        .toBuffer();
      material.setBaseColorTexture(
        doc.createTexture('big').setImage(new Uint8Array(png)).setMimeType('image/png'),
      );
      break;
    }
    case 'unreadable_texture': {
      const garbage = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        randomBytes(64),
      ]);
      material.setBaseColorTexture(
        doc.createTexture('bad').setImage(new Uint8Array(garbage)).setMimeType('image/png'),
      );
      break;
    }
    case 'no_material':
      for (const prim of root.listMeshes()[0]!.listPrimitives()) prim.setMaterial(null);
      break;
    case 'origin':
      node.setTranslation([0.4, 0, 0]);
      break;
    case 'bounds':
      node.setScale([2, 2, 2]);
      break;
    case 'no_geometry':
      root.listMeshes()[0]!.dispose();
      break;
    case 'bytes':
      // 5.5 MB of incompressible data: over the 5 MiB budget, under the read cap.
      root.listBuffers()[0]!.setURI('');
      doc
        .createAccessor()
        .setType('SCALAR')
        .setArray(new Uint8Array(randomBytes(5_500_000)))
        .setBuffer(buffer);
      break;
    default:
      throw new Error(`unknown variant ${kind}`);
  }
  return writeGlb(doc);
}
