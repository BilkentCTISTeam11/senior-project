import { expect, it, vi } from 'vitest';
import { RoomDocumentSchema, emptyScene } from '@keyif/scene-schema';
import { effectiveCapturedObjects } from '@keyif/scene-engine';
import { type ReactElement } from 'react';
import { CapturedObjectProxyView } from './CapturedObjectsMesh';
import { CAPTURE_PICK_LAYER } from './capturedPicking';
import { Layers } from 'three';
import type { ProxyTemplate } from '@keyif/scene-engine';

const state = vi.hoisted(() => ({
  selectedCapturedId: 'a',
  selectCaptured: vi.fn(),
  dragging: false,
  wallPick: false,
}));
vi.mock('../editor.store', () => ({
  useEditorStore: Object.assign((selector: (value: typeof state) => unknown) => selector(state), {
    getState: () => state,
  }),
}));
vi.mock('../editor.api', () => ({ useProxyTemplates: () => ({ data: [] }) }));
vi.mock('./useCapturedDrag', () => ({ useCapturedDrag: () => ({}) }));
vi.mock('@react-three/drei', () => ({ Edges: () => null }));
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  ceilingHeight: 3,
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  capturedObjects: [
    {
      id: 'a',
      category: 'seating.sofa',
      width: 1,
      depth: 0.6,
      height: 1,
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
    },
    {
      id: 'b',
      category: 'seating.chair',
      width: 0.6,
      depth: 0.6,
      height: 1,
      position: { x: 4, y: 0, z: 2 },
      rotationY: 0,
    },
  ],
});
type Mesh = ReactElement<{
  name: string;
  position: number[];
  rotation: number[];
  onClick: (event: {
    delta?: number;
    intersections: { object: { name: string; parent?: { userData: Record<string, unknown> } } }[];
    stopPropagation: () => void;
  }) => void;
  children: ReactElement<Record<string, unknown>>[];
}>;
const groups = (objects = room.capturedObjects, editable = true) =>
  objects
    .filter((object) => object.visible)
    .map((object) => CapturedObjectProxyView({ object, editable }));
const meshes = (objects = room.capturedObjects, editable = true) =>
  groups(objects, editable).map((group) => group.props.children[1] as Mesh);

it('keeps effective colour in the fallback and pose on the picking box, outlines selection and omits hidden/replaced objects', () => {
  const scene = {
    ...emptyScene('r'),
    capturedEdits: [
      { capturedId: 'a', colorHex: '#123456', move: { dx: 0.05, dz: -0.01, dRotationY: 0.2 } },
      { capturedId: 'b', hidden: true },
    ],
  };
  const result = meshes(effectiveCapturedObjects(room, scene));
  expect(result).toHaveLength(1);
  expect(result[0]!.props.position).toEqual([2.05, 0.5, 1.99]);
  expect(result[0]!.props.rotation).toEqual([0, 0.2, 0]);
  expect(result[0]!.props.children[1]!.props).toMatchObject({
    colorWrite: false,
    depthWrite: false,
  });
  const visual = groups(effectiveCapturedObjects(room, scene))[0]!.props
    .children[0] as ReactElement<{ fallback: ReactElement<{ object: { colorHex: string } }> }>;
  expect(visual.props.fallback.props.object.colorHex).toBe('#123456');
  expect(result[0]!.props.children[2]).toBeTruthy();
  const replacing = {
    ...emptyScene('r'),
    items: [
      {
        id: 'p',
        productId: 'p',
        assetVersion: 1,
        variantId: null,
        position: { x: 2, y: 0, z: 2 },
        rotationY: 0,
        anchor: 'FLOOR' as const,
        origin: 'MANUAL' as const,
      },
    ],
    capturedEdits: [{ capturedId: 'a', replacedByItemId: 'p' }],
  };
  expect(meshes(effectiveCapturedObjects(room, replacing)).map((m) => m.props.name)).toEqual([
    'captured-object-b',
  ]);
});
it('selects only when the frontmost intersection is captured and editing is enabled, idle and outside wall picking', () => {
  const event = (name: string) => ({
    intersections: [{ object: { name } }],
    stopPropagation: vi.fn(),
  });
  state.selectCaptured.mockClear();
  const mesh = meshes()[0]!;
  mesh.props.onClick(event('placed-item-p'));
  expect(state.selectCaptured).not.toHaveBeenCalled();
  const captured = event('captured-object-a');
  mesh.props.onClick(captured);
  expect(state.selectCaptured).toHaveBeenCalledWith('a');
  expect(captured.stopPropagation).toHaveBeenCalledOnce();
  state.selectCaptured.mockClear();
  state.dragging = true;
  mesh.props.onClick(captured);
  state.dragging = false;
  state.wallPick = true;
  mesh.props.onClick(captured);
  state.wallPick = false;
  meshes(room.capturedObjects, false)[0]!.props.onClick(captured);
  expect(state.selectCaptured).not.toHaveBeenCalled();
});

it('does not steal a click or drag from an item, draft opening, sun or editor handle behind a proxy', () => {
  const mesh = meshes()[0]!;
  for (const editorInteraction of ['item', 'opening', 'handle']) {
    state.selectCaptured.mockClear();
    const event = {
      intersections: [
        { object: { name: 'captured-object-a' } },
        { object: { name: '', parent: { userData: { editorInteraction } } } },
      ],
      stopPropagation: vi.fn(),
    };
    mesh.props.onClick(event);
    expect(state.selectCaptured).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  }
});
it('58-C: a committed door or window behind the proxy (part of its wall) does not block the pick', () => {
  const mesh = meshes()[0]!;
  state.selectCaptured.mockClear();
  const event = {
    intersections: [
      { object: { name: 'captured-object-a' } },
      { object: { name: '', parent: { userData: { editorInteraction: 'opening', shellOpening: true } } } },
    ],
    stopPropagation: vi.fn(),
  };
  mesh.props.onClick(event);
  expect(state.selectCaptured).toHaveBeenCalledWith('a');
});
it('does not select after an orbit/pan gesture beginning on the box', () => {
  state.selectCaptured.mockClear();
  const event = {
    delta: 3,
    intersections: [{ object: { name: 'captured-object-a' } }],
    stopPropagation: vi.fn(),
  };
  meshes()[0]!.props.onClick(event);
  expect(state.selectCaptured).not.toHaveBeenCalled();
  expect(event.stopPropagation).not.toHaveBeenCalled();
});
it('keeps selection Edges on the named box and prioritises overlapping handles/items with a GLB template', () => {
  const group = CapturedObjectProxyView({
    object: room.capturedObjects[0]!,
    editable: true,
    template: { id: 'shown', glbUrl: '/shown.glb' } as ProxyTemplate,
  });
  const mesh = group.props.children[1] as Mesh;
  expect(mesh.props.children[2]).toBeTruthy();
  const layers = new Layers();
  layers.mask = (mesh.props as unknown as { 'layers-mask': number })['layers-mask'];
  expect(layers.test(new Layers())).toBe(false);
  const rayLayers = new Layers();
  rayLayers.enable(CAPTURE_PICK_LAYER);
  expect(layers.test(rayLayers)).toBe(true);
  for (const editorInteraction of ['item', 'handle']) {
    state.selectCaptured.mockClear();
    const event = {
      intersections: [
        { object: { name: mesh.props.name } },
        { object: { name: '', parent: { userData: { editorInteraction } } } },
      ],
      stopPropagation: vi.fn(),
    };
    mesh.props.onClick(event);
    expect(state.selectCaptured).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  }
});

// M9-7b S1b: a displayed twin (R5) is drawn as a wire outline, but it is still the real object: the picking box (name, click, selection) is the same.
it('an outlined twin keeps its picking mesh on the real id and draws a wireframe instead of the filled box', () => {
  const object = room.capturedObjects[0]!;
  const plain = CapturedObjectProxyView({ object, editable: true });
  const outlined = CapturedObjectProxyView({ object, editable: true, outline: true });
  const pick = (group: ReturnType<typeof CapturedObjectProxyView>) => group.props.children[1] as Mesh;
  expect(pick(outlined).props.name).toBe('captured-object-a');
  expect(pick(outlined).props.position).toEqual(pick(plain).props.position);
  // The filled box and the proxy are replaced by the outlined CapturedBox (no template model for a twin).
  expect(JSON.stringify(outlined.props.children[0])).toContain('"outline":true');
  expect(JSON.stringify(plain.props.children[0])).not.toContain('"outline":true');
});
