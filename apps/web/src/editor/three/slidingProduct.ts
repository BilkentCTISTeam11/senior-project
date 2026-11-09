/**
 * CV2-16g1b-1b-render (spec `CV2-16g1b-sliding-doors.md` rev 2, sections 2.2, 2.3, 9.2): how a sliding door product is posed and moved.
 * Pure three.js and engine numbers, no React: `slidePose` (mirror, travel, anchor), `createSlideRig` (the `Slide_*` nodes of a loaded model) and
 * `openGlassBounds` (a sürme's glass while open). `RoomShell.openingProductPose` is the entry the editor calls; the render components are in
 * `RoomShell.tsx` (`OpeningProduct`, `SlideRail`) and `PlacedItemMesh.tsx` (`Model`).
 */
import { Box3, type Object3D } from 'three';
import {
  openingHoleOf,
  slideSideOf,
  slideTravel,
  SURFACE_GROUP_Z,
  type SlideMode,
} from '@keyif/scene-engine';
import { type EditorProduct } from '../editor.api';

/** A fitted sliding product as the renderer needs it. Only a product WITH a `slideMode` is a slide product; a NULL-mode SLIDING product swings as before. */
export interface SlideProductSpec {
  mode: SlideMode;
  /** The side the model is authored for (g1b: LEFT); null = LEFT. */
  stackHint: 'LEFT' | 'RIGHT' | null;
  /** How far the leaf reaches into the room from the wall face (m); sizes the barn rail. */
  slideDepth: number;
  /** The product's outer (frame or leaf) size, which is also what the GLB bounds measure. */
  outerWidth: number;
  outerHeight: number;
  /** The hole it is fitted into: the spec's clear size for SURFACE, else the outer size (`openingHoleOf`). */
  holeWidth: number;
}

/** A barn's rail depth when a (stale) product row has no positive `slideDepth`. */
const FALLBACK_SLIDE_DEPTH = 0.1;

/** The product's slide spec, or null for a hinged door, a window, a NULL-mode SLIDING product or a product without an opening spec. */
export function slideSpecOf(product: Pick<EditorProduct, 'width' | 'height' | 'opening'> | null | undefined): SlideProductSpec | null {
  const spec = product?.opening;
  if (!product || !spec || spec.openingType !== 'DOOR' || spec.operation !== 'SLIDING' || !spec.slideMode) return null;
  const hole = openingHoleOf(spec, { width: product.width, height: product.height });
  return {
    mode: spec.slideMode,
    stackHint: spec.stackHint ?? null,
    slideDepth: (spec.slideDepth ?? 0) > 0 ? (spec.slideDepth as number) : FALLBACK_SLIDE_DEPTH,
    outerWidth: product.width,
    outerHeight: product.height,
    holeWidth: hole.width,
  };
}

export interface SlidePose {
  kind: 'slide';
  /** The model (authored stack-left) is mirrored about x = 0 when the opening's side differs from the authored one. */
  mirror: boolean;
  /** How far (m) the open leaf moves toward the authored stack side (-x in model space, before the mirror). */
  travel: number;
  /** The leaf is drawn slid aside. */
  open: boolean;
  /** SURFACE: the group's z relative to the room wall face, whatever the wall thickness. Null: centred on the wall as for every other product. */
  anchorZ: number | null;
}

/**
 * The pose of a slide product (never a pivot or a rotation): `mirror = side(swing) != (stackHint ?? 'LEFT')`, one rule for every sliding
 * product, as the toolbar's stack-side buttons set `INWARD_LEFT/RIGHT`; `OUTWARD_*` is the same side. Open needs a side (`swing != NONE`),
 * like the hinged door.
 */
export function slidePose(swing: string | undefined, open: boolean | undefined, spec: SlideProductSpec): SlidePose {
  const side = slideSideOf(swing ?? 'NONE', spec.stackHint);
  return {
    kind: 'slide',
    mirror: side !== (spec.stackHint ?? 'LEFT'),
    travel: slideTravel(spec.mode, spec.outerWidth, spec.holeWidth),
    open: Boolean(open) && (swing ?? 'NONE') !== 'NONE',
    anchorZ: spec.mode === 'SURFACE' ? SURFACE_GROUP_Z : null,
  };
}

/** A loaded model's moving parts. */
export interface SlideRig {
  /** `Slide_*` nodes found (0 = none: the whole model moves for SURFACE and POCKET, nothing for IN_FRAME). */
  nodes: Object3D[];
  /** False when nothing can move (IN_FRAME without `Slide_*` nodes). */
  moves: boolean;
  /** Puts the moving parts at `progress` (0 shut, 1 open); idempotent. */
  set: (progress: number) => void;
}

const isSlideName = (name: string): boolean => name.startsWith('Slide');

/**
 * The topmost `Slide*` nodes of a model (three sanitises glTF names: `Slide_Leaf`). Each one moves along x by the travel, from its own authored
 * translation (`base`), so a node that Blender or meshopt left at a non-zero position keeps it. The travel is divided by the product of the
 * scales above the node, so a quantised parent does not stretch it. Without such a node, SURFACE and POCKET move the whole model (a leaf-only
 * GLB), IN_FRAME stays closed. Moves along -x: the model is authored stack-left and the caller's mirror group flips it for a RIGHT stack.
 */
export function createSlideRig(root: Object3D, mode: SlideMode, travel: number): SlideRig {
  const found: Object3D[] = [];
  const collect = (node: Object3D) => {
    for (const child of node.children) {
      if (isSlideName(child.name)) found.push(child);
      else collect(child);
    }
  };
  collect(root);
  const moving = found.map((node) => {
    let scale = 1;
    for (let up = node.parent; up; up = up.parent) scale *= up.scale.x || 1;
    return { node, base: node.position.x, scale };
  });
  if (moving.length > 0)
    return {
      nodes: found,
      moves: true,
      set: (progress) => {
        for (const { node, base, scale } of moving) node.position.x = base - (travel * progress) / scale;
      },
    };
  if (mode === 'IN_FRAME') return { nodes: [], moves: false, set: () => {} };
  const base = root.position.x;
  return {
    nodes: [],
    moves: true,
    set: (progress) => {
      root.position.x = base - travel * progress;
    },
  };
}

/**
 * A sürme keeps a glazed fixed pane when its moving pane slides over it: the glass bounds (x/y, in the model's parent frame) with the moving
 * parts open, for the daylight scale. Null unless the rig has `Slide*` nodes. Leaves the rig shut.
 */
export function openGlassBounds(
  root: Object3D,
  glassMeshes: readonly Object3D[],
  rig: SlideRig,
): { minX: number; maxX: number; minY: number; maxY: number } | null {
  if (!rig.nodes.length || !glassMeshes.length) return null;
  rig.set(1);
  root.updateMatrixWorld(true);
  const box = new Box3();
  for (const mesh of glassMeshes) box.expandByObject(mesh);
  rig.set(0);
  root.updateMatrixWorld(true);
  return box.isEmpty() ? null : { minX: box.min.x, maxX: box.max.x, minY: box.min.y, maxY: box.max.y };
}
