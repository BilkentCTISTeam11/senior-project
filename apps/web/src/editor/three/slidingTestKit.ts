/**
 * CV2-16g1b-1b-render: synthetic sliding-door GLBs for the pose and render tests (not part of the app bundle). Each model is built in three.js,
 * exported with `GLTFExporter` to a real binary glTF and parsed back with `GLTFLoader`, so node names go through the same sanitising a shipped
 * product GLB does. Authored stack-LEFT, as every g1b model: the leaf's open place is toward -x.
 */
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { type EditorProduct } from '../editor.api';
import { product } from '../recessTestKit';

export type SlideKind = 'SURFACE' | 'POCKET' | 'IN_FRAME';

const opaque = () => new MeshStandardMaterial({ color: '#c8a070' });
const glassMaterial = () => new MeshStandardMaterial({ color: '#d4e6f5', transparent: true, opacity: 0.3 });

function box(name: string, size: [number, number, number], centre: [number, number, number], material = opaque()): Mesh {
  const mesh = new Mesh(new BoxGeometry(...size), material);
  mesh.name = name;
  mesh.position.set(...centre);
  return mesh;
}

/** A node (group) at `position` holding `children`, named like the generator's `Slide_*` nodes. */
function node(name: string, position: [number, number, number], ...children: Mesh[]): Group {
  const group = new Group();
  group.name = name;
  group.position.set(...position);
  group.add(...children);
  return group;
}

/**
 * Model space: x along the wall centred on the hole, y up from the sill, z toward the room, origin on the wall centre.
 * - SURFACE: a 1.0 x 2.2 leaf at z 0.10 on a `Slide_Leaf` node whose own translation is NOT zero (x 0.3, as an exporter that keeps the object
 *   origin at the leaf's corner would write it; its mesh is offset -0.3 to compensate), a `Slide_Hanger` and a static floor `Guide`.
 * - POCKET: a 0.9 x 2.1 leaf on `Slide_Leaf` and a static floor `Strip`.
 * - IN_FRAME (1.8 x 2.2): a static `Body` frame with a fixed left glass pane, and a `Slide_Panel` carrying the moving right glass pane.
 */
export function syntheticDoorScene(kind: SlideKind): Group {
  const scene = new Group();
  if (kind === 'SURFACE') {
    scene.add(
      node('Slide_Leaf', [0.3, 1.12, 0.1], box('Leaf', [1.0, 2.1, 0.04], [-0.3, 0, 0])),
      node('Slide_Hanger', [0, 2.12, 0.1], box('Hanger', [0.04, 0.16, 0.012], [0.3, 0, 0])),
      node('Guide', [0, 0.003, 0.11], box('Guide', [0.04, 0.006, 0.08], [0, 0, 0])),
    );
  } else if (kind === 'POCKET') {
    scene.add(
      node('Slide_Leaf', [0, 1.05, 0], box('Leaf', [0.9, 2.1, 0.04], [0, 0, 0])),
      node('Strip', [0, 0.004, 0], box('Strip', [0.9, 0.008, 0.04], [0, 0, 0])),
    );
  } else {
    scene.add(
      node('Body', [0, 1.1, 0], box('Frame', [1.8, 2.2, 0.12], [0, 0, 0]), box('GlassFixed', [0.88, 2.0, 0.01], [-0.45, 0, 0], glassMaterial())),
      node('Slide Panel', [0.45, 1.1, 0.03], box('GlassMoving', [0.88, 2.0, 0.01], [0, 0, 0], glassMaterial())),
    );
  }
  return scene;
}

/** The GLB round trip: exports `scene` to a binary glTF and parses it back. */
export async function roundTrip(scene: Group): Promise<Group> {
  const buffer = (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
  const gltf = await new GLTFLoader().parseAsync(buffer, '');
  return gltf.scene;
}

/** The sliding product of a kind as the editor holds it (listing = outer size, as `productDimsOf`). */
export function slideProduct(kind: SlideKind, extra: Partial<NonNullable<EditorProduct['opening']>> = {}): EditorProduct {
  const outer = kind === 'SURFACE' ? { w: 1.0, h: 2.2 } : kind === 'POCKET' ? { w: 0.9, h: 2.1 } : { w: 1.8, h: 2.2 };
  return {
    ...product(`slide-${kind}`, { width: outer.w, height: outer.h, depth: 0.1 }),
    opening: {
      productId: `slide-${kind}`,
      openingType: 'DOOR',
      operation: 'SLIDING',
      slideMode: kind,
      slideDepth: kind === 'SURFACE' ? 0.095 : 0.04,
      stackHint: 'LEFT',
      clearWidth: kind === 'SURFACE' ? 0.9 : outer.w,
      clearHeight: kind === 'SURFACE' ? 2.1 : outer.h,
      ...extra,
    },
  };
}
