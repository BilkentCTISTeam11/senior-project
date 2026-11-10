import { describe, expect, it } from 'vitest';
import { Document, type Node } from '@gltf-transform/core';
import { KHRMaterialsIOR, KHRMaterialsTransmission } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { readGlb, writeGlb } from '../glb.js';
import { inspectModelBuffer } from './inspect-core.js';
import { buildOpeningMobileGlb, mergeGlassPanes } from './opening-mobile.js';
import { buildOpeningGlb, slidingParts, windowParts } from './testing/opening-fixtures.js';
import { openingMobileGlassMismatch } from '@keyif/catalog-manifest/opening-sets';

/** CV2-16g2a rev 2 section 8.6: the mobile derivative merges the two Glass panes into one Glass primitive and drops Spacer. */
const NAME = 'pencere-vasistas-beyaz-90x120';
const names = (glb: Buffer) => inspectModelBuffer(glb, 'x.glb', { names: true });
const glassOf = (doc: Document) =>
  doc
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
    .filter((prim) => prim.getMaterial()?.getName() === 'Glass');

describe('opening mobile derivative: glass merge (CV2-16g2a)', () => {
  it('the primary has two Glass primitives and a Spacer; the merged mobile has one Glass primitive, no Spacer and the same other materials', async () => {
    const primary = await buildOpeningGlb(windowParts(NAME));
    const p = await names(primary);
    expect(p.glassPrimitiveCount).toBe(2);
    expect(p.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Handle', 'Sill', 'Spacer']);
    const mobile = await names(await buildOpeningMobileGlb(primary, 'merged'));
    expect(mobile.glassPrimitiveCount).toBe(1);
    expect(mobile.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Handle', 'Sill']);
    expect(mobile.materialNames).toEqual(['Frame', 'Glass', 'Handle', 'Sill']);
    // the glass names are a subset of the primary's: opening_mobile_glass_mismatch still passes in merged mode
    expect(mobile.primitiveMaterialNames!.filter((n) => n.startsWith('Glass'))).toEqual(
      p.primitiveMaterialNames!.filter((n) => n.startsWith('Glass')),
    );
  });

  it('keeps the bounds and carries the geometry of BOTH panes in the merged primitive', async () => {
    const primary = await buildOpeningGlb(windowParts(NAME));
    const p = await names(primary);
    const m = await names(await buildOpeningMobileGlb(primary, 'merged'));
    for (let i = 0; i < 3; i++) {
      expect(m.bounds.min[i]).toBeCloseTo(p.bounds.min[i]!, 3);
      expect(m.bounds.max[i]).toBeCloseTo(p.bounds.max[i]!, 3);
    }
    const before = glassOf(await readGlb(primary));
    expect(before).toHaveLength(2);
    const trianglesBefore = before.reduce((n, prim) => n + prim.getIndices()!.getCount() / 3, 0);
    const doc = await readGlb(await buildOpeningMobileGlb(primary, 'merged'));
    const glass = glassOf(doc);
    expect(glass).toHaveLength(1);
    const prim = glass[0]!;
    // two boxes of 24 vertices and 36 indices (12 triangles) each
    expect(prim.getAttribute('POSITION')!.getCount()).toBe(48);
    const indices = prim.getIndices()!;
    expect(indices.getCount()).toBe(72);
    expect(indices.getCount() / 3).toBe(trianglesBefore);
    const max = Math.max(...(indices.getArray() as ArrayLike<number>));
    expect(max).toBeLessThan(48);
    expect(max).toBe(47); // the second pane's indices are offset past the first pane's 24 vertices
    // the first pane sits at z = -0.01 and the second at z = +0.01 (4 mm panes around the 16 mm spacer gap)
    // vertex positions are read before the mobile quantisation (meshopt stores them normalised): merged straight from the primary
    const raw = await readGlb(primary);
    mergeGlassPanes(raw);
    const rawGlass = glassOf(raw)[0]!;
    const z = Array.from(
      { length: 48 },
      (_, i) => rawGlass.getAttribute('POSITION')!.getElement(i, [0, 0, 0])[2]!,
    );
    const front = z.filter((v) => v > 0);
    const back = z.filter((v) => v < 0);
    expect(front).toHaveLength(24);
    expect(back).toHaveLength(24);
    expect(Math.min(...front)).toBeCloseTo(0.008, 3);
    expect(Math.max(...front)).toBeCloseTo(0.012, 3);
    expect(front.reduce((a, b) => a + b, 0) / 24).toBeCloseTo(0.01, 3);
    expect(back.reduce((a, b) => a + b, 0) / 24).toBeCloseTo(-0.01, 3);
  });

  it('identical mode (g1a, g3a) is the generic derivation: nothing is merged or dropped', async () => {
    const primary = await buildOpeningGlb(windowParts(NAME));
    const p = await names(primary);
    const m = await names(await buildOpeningMobileGlb(primary, 'identical'));
    expect(m.primitiveMaterialNames).toEqual(p.primitiveMaterialNames);
    expect(m.glassPrimitiveCount).toBe(p.glassPrimitiveCount);
  });

  it('is a no-op on a model with one Glass primitive and no Spacer, and leaves the primary bytes untouched', async () => {
    const primary = await buildOpeningGlb(
      windowParts(NAME, { spacer: false }).filter((_, i) => i !== 4),
    );
    const copy = Buffer.from(primary);
    const m = await names(await buildOpeningMobileGlb(primary, 'merged'));
    expect(m.glassPrimitiveCount).toBe(1);
    expect(m.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Handle', 'Sill']);
    expect(Buffer.compare(primary, copy)).toBe(0);
    // the primary of a two-pane window is not mutated either
    const two = await buildOpeningGlb(windowParts(NAME));
    const twoCopy = Buffer.from(two);
    await buildOpeningMobileGlb(two, 'merged');
    expect(Buffer.compare(two, twoCopy)).toBe(0);
  });

  it('drops a Blender duplicate of the spacer (Spacer.001) like the spacer, and keeps a material that merely starts with Spacer', async () => {
    const dup = windowParts(NAME).map((p) =>
      p.material === 'Spacer' ? { ...p, material: 'Spacer.001' } : p,
    );
    const m = await names(await buildOpeningMobileGlb(await buildOpeningGlb(dup), 'merged'));
    expect(m.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Handle', 'Sill']);
    const other = windowParts(NAME).map((p) =>
      p.material === 'Spacer' ? { ...p, material: 'Spacers' } : p,
    );
    const kept = await names(await buildOpeningMobileGlb(await buildOpeningGlb(other), 'merged'));
    expect(kept.primitiveMaterialNames).toContain('Spacers');
  });

  it('mergeGlassPanes reports what it did', async () => {
    const doc = await readGlb(await buildOpeningGlb(windowParts(NAME)));
    expect(mergeGlassPanes(doc)).toEqual({ glassBefore: 2, glassAfter: 1, droppedPrimitives: 1 });
    expect(mergeGlassPanes(doc)).toEqual({ glassBefore: 1, glassAfter: 1, droppedPrimitives: 0 });
    expect(mergeGlassPanes(new Document())).toEqual({
      glassBefore: 0,
      glassAfter: 0,
      droppedPrimitives: 0,
    });
  });

  it('fails closed on panes with different vertex attributes (opening_mobile_glass_merge_failed)', async () => {
    const mixed = await readGlb(await buildOpeningGlb(windowParts(NAME)));
    const glass = glassOf(mixed);
    glass[1]!.setAttribute(
      'TEXCOORD_0',
      mixed.createAccessor().setType('VEC2').setArray(new Float32Array(48)),
    );
    expect(() => mergeGlassPanes(mixed)).toThrow('opening_mobile_glass_merge_failed');
  });

  describe('white-style models: distinct materials with identical factors (beyaz Frame, Sash, Panel, Hinge)', () => {
    const WHITE = [0.8, 0.8, 0.78, 1] as [number, number, number, number];
    const NAMES = ['Frame', 'Sash', 'Panel', 'Hinge'];
    /** Four distinct material objects, same colour, roughness and metallic: what `dedup` merges into one in the generic derivation. */
    async function whiteWindow() {
      const extra = windowParts(NAME);
      const frame = extra.find((p) => p.material === 'Frame')!;
      for (const [i, material] of ['Sash', 'Panel', 'Hinge'].entries())
        extra.push({
          material,
          min: [frame.min[0] + 0.02 * (i + 1), 0.3, 0.036],
          max: [frame.min[0] + 0.02 * (i + 1) + 0.01, 0.4, 0.04],
        });
      const doc = await readGlb(await buildOpeningGlb(extra));
      for (const material of doc.getRoot().listMaterials())
        if (NAMES.includes(material.getName()))
          material.setBaseColorFactor(WHITE).setRoughnessFactor(0.38).setMetallicFactor(0);
      return writeGlb(doc);
    }
    it('merged mode keeps the four materials with their names, and the merged glass rule passes', async () => {
      const primary = await whiteWindow();
      const p = await names(primary);
      expect(p.primitiveMaterialNames).toEqual(expect.arrayContaining(NAMES));
      const mobile = await names(await buildOpeningMobileGlb(primary, 'merged'));
      expect(mobile.primitiveMaterialNames).toEqual([
        'Frame',
        'Glass',
        'Handle',
        'Hinge',
        'Panel',
        'Sash',
        'Sill',
      ]);
      expect(mobile.glassPrimitiveCount).toBe(1);
      expect(openingMobileGlassMismatch('merged', p, mobile)).toBe(false);
    });
    it('identical mode (g1a, g3a) stays exactly as today: the generic dedup still merges them', async () => {
      const primary = await whiteWindow();
      const mobile = await names(await buildOpeningMobileGlb(primary, 'identical'));
      expect(mobile.primitiveMaterialNames!.filter((n) => NAMES.includes(n))).toHaveLength(1);
    });
  });

  describe('two distinct Glass materials', () => {
    type Transmission = { getTransmissionFactor(): number };
    /** The second pane gets its OWN material object of the same name, both with KHR_materials_transmission. */
    async function twoGlassMaterials(
      second: {
        transmission?: number;
        baseColor?: [number, number, number, number];
        ior?: number;
      } = {},
    ) {
      const doc = await readGlb(await buildOpeningGlb(windowParts(NAME)));
      const transmissionExt = doc.createExtension(KHRMaterialsTransmission);
      const [a, b] = glassOf(doc);
      const first = a!.getMaterial()!;
      first.setExtension(
        'KHR_materials_transmission',
        transmissionExt.createTransmission().setTransmissionFactor(1),
      );
      const copy = doc
        .createMaterial('Glass')
        .setBaseColorFactor(second.baseColor ?? first.getBaseColorFactor());
      copy
        .setRoughnessFactor(first.getRoughnessFactor())
        .setMetallicFactor(first.getMetallicFactor());
      copy.setExtension(
        'KHR_materials_transmission',
        transmissionExt.createTransmission().setTransmissionFactor(second.transmission ?? 1),
      );
      if (second.ior !== undefined) {
        const iorExt = doc.createExtension(KHRMaterialsIOR);
        copy.setExtension('KHR_materials_ior', iorExt.createIOR().setIOR(second.ior));
      }
      b!.setMaterial(copy);
      expect(a!.getMaterial()).not.toBe(b!.getMaterial());
      return doc;
    }
    it('equal materials are unified: one primitive, and the transmission extension survives (also in the written mobile GLB)', async () => {
      const doc = await twoGlassMaterials();
      const written = await writeGlb(doc);
      expect(mergeGlassPanes(doc)).toMatchObject({ glassBefore: 2, glassAfter: 1 });
      const glass = glassOf(doc);
      expect(glass).toHaveLength(1);
      expect(
        glass[0]!
          .getMaterial()!
          .getExtension<Transmission & never>('KHR_materials_transmission')
          ?.getTransmissionFactor(),
      ).toBe(1);
      const mobile = await readGlb(await buildOpeningMobileGlb(written, 'merged'));
      const mobileGlass = glassOf(mobile);
      expect(mobileGlass).toHaveLength(1);
      expect(
        mobileGlass[0]!
          .getMaterial()!
          .getExtension<Transmission & never>('KHR_materials_transmission')
          ?.getTransmissionFactor(),
      ).toBe(1);
    });
    it.each([
      ['transmission', { transmission: 0.5 }],
      ['base colour', { baseColor: [0.9, 0.9, 0.9, 0.5] as [number, number, number, number] }],
      ['ior', { ior: 1.8 }],
    ])(
      'materials that differ in %s are refused instead of unified (opening_mobile_glass_merge_failed)',
      async (_name, second) => {
        const doc = await twoGlassMaterials(second);
        expect(() => mergeGlassPanes(doc)).toThrow('opening_mobile_glass_merge_failed');
        await expect(buildOpeningMobileGlb(await writeGlb(doc), 'merged')).rejects.toThrow(
          'opening_mobile_glass_merge_failed',
        );
      },
    );
  });

  it('panes of one glass material in different meshes (nodes) are refused with a specific code, not left to the generic mismatch', async () => {
    const doc = await readGlb(await buildOpeningGlb(windowParts(NAME)));
    const [, second] = glassOf(doc);
    const mesh = doc.createMesh('Pane2');
    doc.getRoot().listMeshes()[0]!.removePrimitive(second!);
    mesh.addPrimitive(second!);
    doc.getRoot().listScenes()[0]!.addChild(doc.createNode('Pane2').setMesh(mesh));
    expect(() => mergeGlassPanes(doc)).toThrow('opening_mobile_glass_split');
    await expect(buildOpeningMobileGlb(await writeGlb(doc), 'merged')).rejects.toThrow(
      'opening_mobile_glass_split',
    );
  });
});

/**
 * CV2-16g1b (spec sections 4.4 and 9 notes): a sliding door's GLB has separate nodes (`Body`, `Slide_*`) and the engine moves the `Slide_*` node in its parent space.
 * The mobile derivative (simplify only above the budget, WebP, dedup without materials, prune, meshopt quantisation) must keep every node, its name, its place under
 * the scene and its geometry, and a translation of the moving node must move exactly that node's vertices, on the quantised (meshopt) file too.
 */
describe('opening mobile derivative keeps the sliding nodes (CV2-16g1b)', () => {
  const nodeBounds = (node: Node) => getBounds(node);
  const SLIDING = [
    ['kapi-barn-lake-90', 'Slide_Leaf'],
    ['kapi-barn-camli-90', 'Slide_Leaf'],
    ['kapi-cep-lake-90', 'Slide_Leaf'],
    ['kapi-surme-antrasit-180x220', 'Slide_Panel'],
  ] as const;

  it.each(SLIDING)(
    '%s: the mobile GLB keeps Body and %s as scene children with their geometry, in every glass mode',
    async (id, slide) => {
      const primary = await buildOpeningGlb(slidingParts(id));
      const p = await readGlb(primary);
      for (const [mode, perNode] of [
        ['merged', true],
        ['identical', false],
      ] as const) {
        const m = await readGlb(await buildOpeningMobileGlb(primary, mode, { perNode }));
        const nodes = m.getRoot().listNodes();
        expect(nodes.map((n) => n.getName()).sort(), `${id} ${mode}`).toEqual(['Body', slide]);
        const scene = m.getRoot().listScenes()[0]!;
        for (const node of nodes) {
          expect(node.getParentNode()).toBeNull();
          expect(scene.listChildren()).toContain(node);
          expect(node.getMesh(), node.getName()).not.toBeNull();
          expect(node.getMesh()!.listPrimitives().length).toBeGreaterThan(0);
        }
        // world bounds per node (the quantised positions are restored by the node's scale and translation)
        for (const name of ['Body', slide]) {
          const before = nodeBounds(
            p
              .getRoot()
              .listNodes()
              .find((n) => n.getName() === name)!,
          );
          const after = nodeBounds(nodes.find((n) => n.getName() === name)!);
          for (let i = 0; i < 3; i++) {
            expect(after.min[i]!, `${id} ${mode} ${name} min${i}`).toBeCloseTo(before.min[i]!, 3);
            expect(after.max[i]!, `${id} ${mode} ${name} max${i}`).toBeCloseTo(before.max[i]!, 3);
          }
        }
        const info = await names(await buildOpeningMobileGlb(primary, mode, { perNode }));
        expect(info.meshNames).toEqual(['Body', slide]);
      }
    },
  );

  it('the sürme keeps one Glass primitive in each node, drops the Spacer and keeps every other material name', async () => {
    const id = 'kapi-surme-antrasit-180x220';
    const primary = await buildOpeningGlb(slidingParts(id));
    const p = await names(primary);
    expect(p.glassPrimitiveCount).toBe(2);
    expect(p.primitiveMaterialNames).toEqual([
      'Frame',
      'Glass',
      'Handle',
      'Sash',
      'Spacer',
      'Track',
    ]);
    const mobile = await names(await buildOpeningMobileGlb(primary, 'merged', { perNode: true }));
    expect(mobile.glassPrimitiveCount).toBe(2);
    expect(mobile.primitiveMaterialNames).toEqual(['Frame', 'Glass', 'Handle', 'Sash', 'Track']);
    expect(openingMobileGlassMismatch('merged', p, mobile, true)).toBe(false);
    // the glass sits in both nodes of the mobile GLB
    const doc = await readGlb(await buildOpeningMobileGlb(primary, 'merged', { perNode: true }));
    for (const node of doc.getRoot().listNodes())
      expect(
        node
          .getMesh()!
          .listPrimitives()
          .filter((prim) => prim.getMaterial()?.getName() === 'Glass'),
        node.getName(),
      ).toHaveLength(1);
    // without perNode the generic g2a rule still refuses a glass material that spans two nodes
    await expect(buildOpeningMobileGlb(primary, 'merged')).rejects.toThrow(
      'opening_mobile_glass_split',
    );
  });

  it('merges the panes of ONE node and never across nodes: two panes in Body become one, the moving node keeps its own', async () => {
    const parts = slidingParts('kapi-surme-antrasit-180x220');
    parts.push({
      ...parts.find((q) => q.node === 'Body' && q.material === 'Glass')!,
      min: [0.1, 0.5, -0.03],
      max: [0.3, 0.9, -0.02],
    });
    const primary = await buildOpeningGlb(parts);
    expect((await names(primary)).glassPrimitiveCount).toBe(3);
    const doc = await readGlb(await buildOpeningMobileGlb(primary, 'merged', { perNode: true }));
    const glass = Object.fromEntries(
      doc
        .getRoot()
        .listNodes()
        .map((n) => [
          n.getName(),
          n
            .getMesh()!
            .listPrimitives()
            .filter((q) => q.getMaterial()?.getName() === 'Glass').length,
        ]),
    );
    expect(glass).toEqual({ Body: 1, Slide_Panel: 1 });
  });

  it.each(SLIDING)(
    '%s: translating the moving node by delta in its parent space moves exactly that node by delta (quantised mobile file)',
    async (id, slide) => {
      const primary = await buildOpeningGlb(slidingParts(id));
      const doc = await readGlb(await buildOpeningMobileGlb(primary, 'merged', { perNode: true }));
      const nodes = doc.getRoot().listNodes();
      const moving = nodes.find((n) => n.getName() === slide)!;
      const body = nodes.find((n) => n.getName() === 'Body')!;
      const before = { moving: nodeBounds(moving), body: nodeBounds(body) };
      const delta = -0.95;
      const t = moving.getTranslation();
      moving.setTranslation([t[0] + delta, t[1], t[2]]);
      const after = { moving: nodeBounds(moving), body: nodeBounds(body) };
      for (const [axis, d] of [
        [0, delta],
        [1, 0],
        [2, 0],
      ] as const) {
        expect(after.moving.min[axis]! - before.moving.min[axis]!, `${id} min${axis}`).toBeCloseTo(
          d,
          6,
        );
        expect(after.moving.max[axis]! - before.moving.max[axis]!, `${id} max${axis}`).toBeCloseTo(
          d,
          6,
        );
      }
      expect(after.body).toEqual(before.body);
      // the same node moved in the primary lands on the same place (the quantisation is a transform, never a change of the geometry)
      const raw = await readGlb(primary);
      const rawMoving = raw
        .getRoot()
        .listNodes()
        .find((n) => n.getName() === slide)!;
      const rawT = rawMoving.getTranslation();
      rawMoving.setTranslation([rawT[0] + delta, rawT[1], rawT[2]]);
      const rawAfter = nodeBounds(rawMoving);
      for (let i = 0; i < 3; i++) {
        expect(after.moving.min[i]!, `${id} min${i}`).toBeCloseTo(rawAfter.min[i]!, 3);
        expect(after.moving.max[i]!, `${id} max${i}`).toBeCloseTo(rawAfter.max[i]!, 3);
      }
    },
  );

  it('the mobile node transforms are what meshopt quantisation puts on a node: a scale and a translation, no rotation, no matrix', async () => {
    const primary = await buildOpeningGlb(slidingParts('kapi-barn-lake-90'));
    const doc = await readGlb(await buildOpeningMobileGlb(primary, 'merged', { perNode: true }));
    // the file IS quantised (otherwise this test proves nothing): the extension is on and a node carries a non-identity scale
    expect(
      doc
        .getRoot()
        .listExtensionsUsed()
        .map((e) => e.extensionName),
    ).toContain('KHR_mesh_quantization');
    expect(
      doc
        .getRoot()
        .listNodes()
        .some((n) => n.getScale().some((v) => v !== 1)),
    ).toBe(true);
    for (const node of doc.getRoot().listNodes()) {
      expect(node.getRotation()).toEqual([0, 0, 0, 1]);
      expect(node.getScale().every((v) => Number.isFinite(v) && v > 0)).toBe(true);
    }
  });
});
