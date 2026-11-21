import { expect, it, vi } from 'vitest';
import {
  Box3,
  BoxGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardMaterial,
  Raycaster,
  Vector3,
} from 'three';
import {
  fitCapturedProxy,
  prepareCapturedProxy,
  desaturateCapturedColour,
  chooseCapturedModel,
  fitGeneratedModel,
} from './capturedProxyModel';
import { capturedPickAllowed } from './capturedPicking';
it('fits an off-centre WALL mesh to the captured bottom-centred box', () => {
  const bounds = new Box3(new Vector3(2, 4, -3), new Vector3(4, 8, -2));
  const fit = fitCapturedProxy(bounds, { width: 1, height: 2, depth: 0.4 });
  expect(fit.scale).toEqual([0.5, 0.5, 0.4]);
  const min = bounds.min
    .clone()
    .multiply(new Vector3(...fit.scale))
    .add(new Vector3(...fit.position));
  const max = bounds.max
    .clone()
    .multiply(new Vector3(...fit.scale))
    .add(new Vector3(...fit.position));
  expect(min.x).toBeCloseTo(-0.5);
  expect(min.y).toBe(0);
  expect(min.z).toBeCloseTo(-0.2);
  expect(max.x).toBeCloseTo(0.5);
  expect(max.y).toBe(2);
  expect(max.z).toBeCloseTo(0.2);
});
it('tints Tint only, desaturates all base colours, shares materials and geometry without mutating sources', () => {
  const source = new Group();
  const tint = new MeshStandardMaterial({ color: '#ff0000', transparent: true, opacity: 0.5 });
  tint.name = 'Tint';
  const wood = new MeshStandardMaterial({ color: '#663300' });
  source.add(new Mesh(new BoxGeometry(), [tint, wood]));
  const first = prepareCapturedProxy('sofa', source, '#00ff00');
  const second = prepareCapturedProxy('sofa', source, '#00ff00');
  const mesh = first.scene.children[0] as Mesh;
  const materials = mesh.material as MeshStandardMaterial[];
  expect(materials[0]!.color.equals(desaturateCapturedColour(new Color('#00ff00')))).toBe(true);
  expect(materials[1]!.color.equals(desaturateCapturedColour(wood.color))).toBe(true);
  expect(materials[0]!.opacity).toBe(1);
  expect(materials[0]!.transparent).toBe(false);
  expect(tint.color.getHexString()).toBe('ff0000');
  expect(mesh.material).toEqual((second.scene.children[0] as Mesh).material);
  expect(mesh.geometry).toBe((source.children[0] as Mesh).geometry);
  expect(first.scene).not.toBe(second.scene);
  expect((prepareCapturedProxy('sofa', source).scene.children[0] as Mesh).material).not.toBe(
    mesh.material,
  );
});
it('tints all when no Tint exists and every GLB node is excluded from intersections', () => {
  const source = new Group();
  const nested = new Group();
  source.add(nested);
  nested.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: '#ff0000' })));
  const prepared = prepareCapturedProxy('cabinet', source, '#0000ff');
  prepared.scene.traverse((node) => {
    expect(node.castShadow).toBe(false);
    expect(node.raycast(new Raycaster(), [])).toBeNull();
  });
  expect(
    new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1)).intersectObject(
      prepared.scene,
      true,
    ),
  ).toEqual([]);
  expect(
    capturedPickAllowed(
      {
        intersections: [
          { object: { name: 'captured-object-a' } },
          { object: { userData: { editorInteraction: 'item' } } },
        ],
      },
      { editable: true, dragging: false, wallPick: false },
    ),
  ).toBe(false);
});
it('restores opaque depth writes while preserving source MASK cutouts', () => {
  const source = new Group();
  const blend = new MeshStandardMaterial({ transparent: true, opacity: 0.2, depthWrite: false });
  const mask = new MeshStandardMaterial({ alphaTest: 0.5, depthWrite: false });
  source.add(new Mesh(new BoxGeometry(), [blend, mask]));
  const materials = (prepareCapturedProxy('depth-writes', source).scene.children[0] as Mesh)
    .material as MeshStandardMaterial[];
  expect(materials[0]).toMatchObject({
    transparent: false,
    opacity: 1,
    depthWrite: true,
    alphaTest: 0,
  });
  expect(materials[1]).toMatchObject({
    transparent: false,
    opacity: 1,
    depthWrite: true,
    alphaTest: 0.5,
  });
  expect(blend.depthWrite).toBe(false);
});
it('mixes 20 percent towards #808080 in sRGB space', () => {
  const colour = desaturateCapturedColour(new Color('#ff0000')).convertLinearToSRGB();
  expect(colour.r).toBeCloseTo(0.8 + (0.2 * 128) / 255);
  expect(colour.g).toBeCloseTo((0.2 * 128) / 255);
  expect(colour.b).toBeCloseTo((0.2 * 128) / 255);
});
it('evicts least recently used clones and waits for mounted instances before disposal', () => {
  const source = new Group();
  source.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
  const held = prepareCapturedProxy('lru', source, '#000000');
  const release = held.retain();
  const heldMaterial = (held.scene.children[0] as Mesh).material as MeshStandardMaterial;
  const disposeHeld = vi.spyOn(heldMaterial, 'dispose');
  const unused = prepareCapturedProxy('lru', source, '#000001');
  const unusedMaterial = (unused.scene.children[0] as Mesh).material as MeshStandardMaterial;
  const disposeUnused = vi.spyOn(unusedMaterial, 'dispose');
  for (let i = 2; i < 66; i++)
    prepareCapturedProxy('lru', source, `#${i.toString(16).padStart(6, '0')}`);
  expect(disposeUnused).toHaveBeenCalledOnce();
  expect(disposeHeld).not.toHaveBeenCalled();
  release();
  expect(disposeHeld).toHaveBeenCalledOnce();
  expect(
    (prepareCapturedProxy('lru', source, '#000001').scene.children[0] as Mesh).material,
  ).not.toBe(unusedMaterial);
});
it('disposes old colour clones when a template source changes', () => {
  const source = new Group();
  source.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
  const old = prepareCapturedProxy('updated-template', source);
  const material = (old.scene.children[0] as Mesh).material as MeshStandardMaterial;
  const dispose = vi.spyOn(material, 'dispose');
  const replacement = source.clone(true);
  prepareCapturedProxy('updated-template', replacement);
  expect(dispose).toHaveBeenCalledOnce();
});

const genModel = { key: 'gen/a/b.glb', source: 'SAM3D', fit: 'UNIFORM', url: 'http://assets/gen/a/b.glb' } as const;
it('M9-1c: a generated url wins over the template; no url means template, then box', () => {
  expect(chooseCapturedModel({ generatedModel: genModel }, {})).toEqual({ kind: 'generated', url: genModel.url, fit: 'UNIFORM' });
  expect(chooseCapturedModel({ generatedModel: { ...genModel, fit: 'BOX' } }, undefined)).toMatchObject({ kind: 'generated', fit: 'BOX' });
  // A stored key without the API-built url (e.g. a public share view) is ignored.
  const { url: _url, ...noUrl } = genModel;
  expect(chooseCapturedModel({ generatedModel: noUrl }, {})).toEqual({ kind: 'template' });
  expect(chooseCapturedModel({}, {})).toEqual({ kind: 'template' });
  expect(chooseCapturedModel({}, undefined)).toEqual({ kind: 'box' });
});
it('M9-1c: UNIFORM keeps the GLB size (scale 1, bottom-centre); BOX stretches to the captured box', () => {
  const bounds = new Box3(new Vector3(2, 4, -3), new Vector3(4, 8, -2));
  const captured = { width: 1, height: 2, depth: 0.4 };
  const uniform = fitGeneratedModel(bounds, captured, 'UNIFORM');
  expect(uniform.scale).toEqual([1, 1, 1]);
  expect(uniform.position).toEqual([-3, -4, 2.5]);
  expect(fitGeneratedModel(bounds, captured, 'BOX')).toEqual(fitCapturedProxy(bounds, captured));
});
