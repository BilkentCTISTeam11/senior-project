/**
 * Procedural geometry for the seed catalog's door / window / wallpaper / curtain GLBs (task 18,
 * "yapi-elemanlari"). Pure geometry — no external assets — so it is idempotent and licence-free
 * (CC0). `generateBuildingElementModels.ts` writes these models to `seed/assets/models/`; the unit
 * test (`buildingElementModels.test.ts`) builds them in memory.
 *
 * Each model's own origin sits at the bottom-centre of its bounding box (x/z centred, y = 0 at the
 * bottom) and its visible front faces +Z, matching the WALL-anchor convention every other seeded
 * wall item already assumes (see `placedItemRotationY` in `packages/scene-engine/src/geometry.ts`
 * and this file's `PlacedItemMesh.tsx` counterpart): the item's back (−Z) sits flush with the wall.
 *
 * Glazed models: the opaque frame / sash / door leaf is built as a ring of bars around a real hole,
 * so the glass pane behind it stays visible and lets light through. Every glass mesh and material
 * has "Glass" in its name and a transparent (BLEND, opacity 0.3) material, which is what the editor
 * uses to recognise glazing.
 */
import { Document } from '@gltf-transform/core';

export type Colour = [number, number, number, number];

interface Geometry {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array;
}

/** Origin at bottom-centre (x/z centred), extends from y=0 to y=height. */
function box(width: number, height: number, depth: number): Geometry {
  const w = width / 2;
  const d = depth / 2;
  const h = height;
  const faces: { n: [number, number, number]; v: [number, number, number][] }[] = [
    {
      n: [0, 0, 1],
      v: [
        [-w, 0, d],
        [w, 0, d],
        [w, h, d],
        [-w, h, d],
      ],
    },
    {
      n: [0, 0, -1],
      v: [
        [w, 0, -d],
        [-w, 0, -d],
        [-w, h, -d],
        [w, h, -d],
      ],
    },
    {
      n: [1, 0, 0],
      v: [
        [w, 0, d],
        [w, 0, -d],
        [w, h, -d],
        [w, h, d],
      ],
    },
    {
      n: [-1, 0, 0],
      v: [
        [-w, 0, -d],
        [-w, 0, d],
        [-w, h, d],
        [-w, h, -d],
      ],
    },
    {
      n: [0, 1, 0],
      v: [
        [-w, h, d],
        [w, h, d],
        [w, h, -d],
        [-w, h, -d],
      ],
    },
    {
      n: [0, -1, 0],
      v: [
        [-w, 0, -d],
        [w, 0, -d],
        [w, 0, d],
        [-w, 0, d],
      ],
    },
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const face of faces) {
    const base = positions.length / 3;
    for (const v of face.v) {
      positions.push(...v);
      normals.push(...face.n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  };
}

/** A `box` whose bottom-centre sits at `[x, y, z]`. */
function boxAt(
  width: number,
  height: number,
  depth: number,
  [x, y, z]: [number, number, number],
): Geometry {
  const g = box(width, height, depth);
  const offset = (axis: number) => (axis === 0 ? x : axis === 1 ? y : z);
  return { ...g, positions: g.positions.map((v, i) => v + offset(i % 3)) };
}

/** Concatenates several geometries into one (a single mesh primitive). */
function merge(...parts: Geometry[]): Geometry {
  const vertexCount = parts.reduce((n, p) => n + p.positions.length / 3, 0);
  const indexCount = parts.reduce((n, p) => n + p.indices.length, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indices = new Uint16Array(indexCount);
  let v = 0;
  let i = 0;
  for (const part of parts) {
    positions.set(part.positions, v * 3);
    normals.set(part.normals, v * 3);
    for (const index of part.indices) indices[i++] = index + v;
    v += part.positions.length / 3;
  }
  return { positions, normals, indices };
}

/**
 * A rectangular ring (four bars around a hollow middle): outer size `width` × `height`, bar face
 * width `profile`, bottom-centre of the outer rectangle at `[x, y, 0]`.
 */
function ring(
  width: number,
  height: number,
  depth: number,
  profile: number,
  [x, y]: [number, number] = [0, 0],
): Geometry {
  const sideH = height - 2 * profile;
  const sideX = width / 2 - profile / 2;
  return merge(
    boxAt(width, profile, depth, [x, y, 0]),
    boxAt(width, profile, depth, [x, y + height - profile, 0]),
    boxAt(profile, sideH, depth, [x - sideX, y + profile, 0]),
    boxAt(profile, sideH, depth, [x + sideX, y + profile, 0]),
  );
}

function shade(colour: Colour, factor: number): Colour {
  return [colour[0] * factor, colour[1] * factor, colour[2] * factor, colour[3]];
}

function addMesh(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  name: string,
  geometry: Geometry,
  materialName: string,
  baseColor: Colour,
  opts?: { alpha?: number; roughness?: number; metallic?: number },
) {
  const position = doc
    .createAccessor(`${name}-position`, buffer)
    .setType('VEC3')
    .setArray(geometry.positions);
  const normal = doc
    .createAccessor(`${name}-normal`, buffer)
    .setType('VEC3')
    .setArray(geometry.normals);
  const indices = doc
    .createAccessor(`${name}-indices`, buffer)
    .setType('SCALAR')
    .setArray(geometry.indices);
  // One material per name within a model: every mesh naming it shares the same instance.
  let material = doc
    .getRoot()
    .listMaterials()
    .find((m) => m.getName() === materialName);
  if (!material) {
    material = doc
      .createMaterial(materialName)
      .setBaseColorFactor(baseColor)
      .setRoughnessFactor(opts?.roughness ?? 0.6)
      .setMetallicFactor(opts?.metallic ?? 0.1)
      .setDoubleSided(true);
    if (opts?.alpha !== undefined) {
      material.setAlphaMode('BLEND');
      material.setAlpha(opts.alpha);
    }
  }
  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', position)
    .setAttribute('NORMAL', normal)
    .setIndices(indices)
    .setMaterial(material);
  return doc.createMesh(name).addPrimitive(primitive);
}

const GLASS: Colour = [0.75, 0.86, 0.92, 1];
/** Glass opacity: well under the editor's 0.9 "is glazing" threshold, so light and view pass. */
export const GLASS_OPACITY = 0.3;
/** How far a glass pane reaches into the bars around it, so no gap shows at its edges. */
const GLASS_OVERLAP = 0.01;
/** Window frame (kasa) face width. */
const FRAME_PROFILE = 0.06;
/** Opening sash (kanat) face width, inside the frame. */
const SASH_PROFILE = 0.045;

/**
 * A glass pane covering the `width` × `height` hole whose bottom-centre is `[x, y]`: one
 * double-sided quad in the z = 0 plane (not a closed box, whose two faces would stack the
 * opacity), so a view through the pane crosses exactly one `GLASS_OPACITY` layer.
 */
function addGlass(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  name: string,
  width: number,
  height: number,
  [x, y]: [number, number],
) {
  const w = width / 2 + GLASS_OVERLAP;
  const bottom = y - GLASS_OVERLAP;
  const top = y + height + GLASS_OVERLAP;
  const geometry: Geometry = {
    positions: new Float32Array([x - w, bottom, 0, x + w, bottom, 0, x + w, top, 0, x - w, top, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  };
  return addMesh(doc, buffer, name, geometry, 'Glass', GLASS, {
    alpha: GLASS_OPACITY,
    roughness: 0.05,
    metallic: 0,
  });
}

function sceneOf(doc: Document, meshes: ReturnType<typeof addMesh>[]): Document {
  const scene = doc.createScene();
  for (const mesh of meshes) scene.addChild(doc.createNode(mesh.getName()).setMesh(mesh));
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/** A flat, single-slab door. */
function buildDoorFlat(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const body = addMesh(doc, buffer, 'Housing', box(width, height, depth), 'Housing', colour);
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Housing').setMesh(body));
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/**
 * A door with a glass panel in the upper half: the leaf ("Housing") is a lower panel, a top rail
 * and two stiles around a real cut-out, with the glass pane set in that cut-out.
 */
function buildDoorGlazed(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const glassW = width * 0.55;
  const glassH = height * 0.35;
  const glassBottom = height * 0.55;
  const glassTop = glassBottom + glassH;
  const stileW = (width - glassW) / 2;
  const leaf = merge(
    boxAt(width, glassBottom, depth, [0, 0, 0]),
    boxAt(width, height - glassTop, depth, [0, glassTop, 0]),
    boxAt(stileW, glassH, depth, [-(width - stileW) / 2, glassBottom, 0]),
    boxAt(stileW, glassH, depth, [(width - stileW) / 2, glassBottom, 0]),
  );
  const housing = addMesh(doc, buffer, 'Housing', leaf, 'Housing', colour);
  const glass = addGlass(doc, buffer, 'Glass', glassW, glassH, [0, glassBottom]);
  return sceneOf(doc, [housing, glass]);
}

/** A door with two raised rectangular panels for a classic, kabartma look. */
function buildDoorPaneled(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const body = addMesh(doc, buffer, 'Housing', box(width, height, depth), 'Housing', colour);
  const panelW = width * 0.6;
  const panelH = height * 0.32;
  const panelD = depth * 0.4;
  const panelColour = shade(colour, 0.85);
  const panelTop = addMesh(
    doc,
    buffer,
    'PanelTop',
    box(panelW, panelH, panelD),
    'Panel',
    panelColour,
  );
  const panelBottom = addMesh(
    doc,
    buffer,
    'PanelBottom',
    box(panelW, panelH, panelD),
    'Panel',
    panelColour,
  );
  const z = depth / 2 - panelD / 2 + 0.01;
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Housing').setMesh(body));
  scene.addChild(
    doc
      .createNode('PanelTop')
      .setMesh(panelTop)
      .setTranslation([0, height * 0.55, z]),
  );
  scene.addChild(
    doc
      .createNode('PanelBottom')
      .setMesh(panelBottom)
      .setTranslation([0, height * 0.12, z]),
  );
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/** A single-sash window: a frame ring, one sash ring inside it, and the glass pane in the sash. */
function buildWindowSingle(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const innerW = width - 2 * FRAME_PROFILE;
  const innerH = height - 2 * FRAME_PROFILE;
  const frame = addMesh(
    doc,
    buffer,
    'Frame',
    ring(width, height, depth, FRAME_PROFILE),
    'Frame',
    colour,
  );
  const sash = addMesh(
    doc,
    buffer,
    'Sash',
    ring(innerW, innerH, depth * 0.7, SASH_PROFILE, [0, FRAME_PROFILE]),
    'Frame',
    colour,
  );
  const glass = addGlass(
    doc,
    buffer,
    'Glass',
    innerW - 2 * SASH_PROFILE,
    innerH - 2 * SASH_PROFILE,
    [0, FRAME_PROFILE + SASH_PROFILE],
  );
  return sceneOf(doc, [frame, sash, glass]);
}

/** A two-sash window: a frame ring split by a vertical mullion, one sash + pane on each side. */
function buildWindowDouble(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const innerW = width - 2 * FRAME_PROFILE;
  const innerH = height - 2 * FRAME_PROFILE;
  const mullionW = FRAME_PROFILE;
  const sashW = (innerW - mullionW) / 2;
  const sashX = mullionW / 2 + sashW / 2;
  const paneW = sashW - 2 * SASH_PROFILE;
  const paneH = innerH - 2 * SASH_PROFILE;
  const paneY = FRAME_PROFILE + SASH_PROFILE;
  const frame = addMesh(
    doc,
    buffer,
    'Frame',
    ring(width, height, depth, FRAME_PROFILE),
    'Frame',
    colour,
  );
  const mullion = addMesh(
    doc,
    buffer,
    'Mullion',
    boxAt(mullionW, innerH, depth, [0, FRAME_PROFILE, 0]),
    'Frame',
    colour,
  );
  const sashLeft = addMesh(
    doc,
    buffer,
    'SashLeft',
    ring(sashW, innerH, depth * 0.7, SASH_PROFILE, [-sashX, FRAME_PROFILE]),
    'Frame',
    colour,
  );
  const sashRight = addMesh(
    doc,
    buffer,
    'SashRight',
    ring(sashW, innerH, depth * 0.7, SASH_PROFILE, [sashX, FRAME_PROFILE]),
    'Frame',
    colour,
  );
  const glassLeft = addGlass(doc, buffer, 'GlassLeft', paneW, paneH, [-sashX, paneY]);
  const glassRight = addGlass(doc, buffer, 'GlassRight', paneW, paneH, [sashX, paneY]);
  return sceneOf(doc, [frame, mullion, sashLeft, sashRight, glassLeft, glassRight]);
}

/**
 * A larger fixed "vitrin" window: a frame ring around one pane, divided into a 3 × 2 grid by thin
 * glazing bars (two vertical, one horizontal) set into the glass plane.
 */
function buildWindowGrid(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const innerW = width - 2 * FRAME_PROFILE;
  const innerH = height - 2 * FRAME_PROFILE;
  const barT = 0.03;
  const barDepth = depth * 0.5;
  const frame = addMesh(
    doc,
    buffer,
    'Frame',
    ring(width, height, depth, FRAME_PROFILE),
    'Frame',
    colour,
  );
  const glass = addGlass(doc, buffer, 'Glass', innerW, innerH, [0, FRAME_PROFILE]);
  const gridV1 = addMesh(
    doc,
    buffer,
    'GridV1',
    boxAt(barT, innerH, barDepth, [-innerW / 6, FRAME_PROFILE, 0]),
    'Frame',
    colour,
  );
  const gridV2 = addMesh(
    doc,
    buffer,
    'GridV2',
    boxAt(barT, innerH, barDepth, [innerW / 6, FRAME_PROFILE, 0]),
    'Frame',
    colour,
  );
  const gridH = addMesh(
    doc,
    buffer,
    'GridH',
    // 1 mm shallower than the vertical bars, so their crossings share no coplanar faces.
    boxAt(innerW, barT, barDepth - 0.001, [0, FRAME_PROFILE + innerH / 2 - barT / 2, 0]),
    'Frame',
    colour,
  );
  return sceneOf(doc, [frame, glass, gridV1, gridV2, gridH]);
}

/** A thin framed panel (mural-style wallpaper sample) with two horizontal accent stripes. */
function buildWallpaperPanel(
  width: number,
  height: number,
  depth: number,
  colour: Colour,
  accent: Colour,
): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const panel = addMesh(doc, buffer, 'Panel', box(width, height, depth), 'Panel', colour);
  const stripeH = height * 0.06;
  const stripe1 = addMesh(
    doc,
    buffer,
    'Stripe1',
    box(width, stripeH, depth * 1.5),
    'Stripe',
    accent,
  );
  const stripe2 = addMesh(
    doc,
    buffer,
    'Stripe2',
    box(width, stripeH, depth * 1.5),
    'Stripe',
    accent,
  );
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Panel').setMesh(panel));
  scene.addChild(
    doc
      .createNode('Stripe1')
      .setMesh(stripe1)
      .setTranslation([0, height * 0.32, 0]),
  );
  scene.addChild(
    doc
      .createNode('Stripe2')
      .setMesh(stripe2)
      .setTranslation([0, height * 0.68, 0]),
  );
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/** A pleated curtain: adjacent vertical "fold" slabs whose front alternates slightly forward and
 *  back so the panel reads as fabric rather than a flat board. Total depth matches the declared
 *  product depth exactly (foldDepth + 2×zOffset). */
function buildCurtainPanel(
  width: number,
  height: number,
  depth: number,
  colour: Colour,
  opts?: { alpha?: number },
): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const foldCount = 6;
  const foldWidth = width / foldCount;
  const foldDepth = depth * 0.7;
  const zOffset = depth * 0.15;
  const scene = doc.createScene();
  for (let i = 0; i < foldCount; i++) {
    const mesh = addMesh(
      doc,
      buffer,
      `Fold${i}`,
      box(foldWidth * 1.08, height, foldDepth),
      'Fabric',
      colour,
      opts,
    );
    const x = -width / 2 + foldWidth * (i + 0.5);
    const z = i % 2 === 0 ? zOffset : -zOffset;
    scene.addChild(doc.createNode(`Fold${i}`).setMesh(mesh).setTranslation([x, 0, z]));
  }
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

const DOOR_WHITE: Colour = [0.93, 0.92, 0.89, 1];
const DOOR_ANTHRACITE: Colour = [0.23, 0.23, 0.24, 1];
const DOOR_GREY: Colour = [0.55, 0.55, 0.56, 1];
const FRAME_WHITE: Colour = [0.92, 0.91, 0.88, 1];
const FRAME_ANTHRACITE: Colour = [0.23, 0.23, 0.24, 1];
const WALLPAPER_BLUE_GREY: Colour = [0.55, 0.62, 0.7, 1];
const WALLPAPER_BLUE_GREY_ACCENT: Colour = [0.4, 0.48, 0.58, 1];
const WALLPAPER_GREEN: Colour = [0.55, 0.68, 0.55, 1];
const WALLPAPER_GREEN_ACCENT: Colour = [0.4, 0.55, 0.4, 1];
const CURTAIN_GREY: Colour = [0.42, 0.42, 0.44, 1];
const CURTAIN_WHITE: Colour = [0.96, 0.95, 0.91, 1];
const CURTAIN_GREEN: Colour = [0.36, 0.48, 0.36, 1];

export interface BuildingElementModel {
  file: string;
  /** Overall bounds the product's declared width × height × depth describe (bottom-centre origin). */
  size: { width: number; height: number; depth: number };
  /** True when the model has glass panes that must stay visible through its frame. */
  glazed: boolean;
  build: () => Document;
}

function model(
  file: string,
  [width, height, depth]: [number, number, number],
  glazed: boolean,
  build: (width: number, height: number, depth: number) => Document,
): BuildingElementModel {
  return { file, size: { width, height, depth }, glazed, build: () => build(width, height, depth) };
}

export const buildingElementModels: BuildingElementModel[] = [
  model('door-flat.glb', [0.8, 2.0, 0.045], false, (w, h, d) => buildDoorFlat(w, h, d, DOOR_WHITE)),
  model('door-glazed.glb', [0.8, 2.0, 0.045], true, (w, h, d) =>
    buildDoorGlazed(w, h, d, DOOR_ANTHRACITE),
  ),
  model('door-paneled.glb', [0.9, 2.05, 0.045], false, (w, h, d) =>
    buildDoorPaneled(w, h, d, DOOR_GREY),
  ),
  model('window-single.glb', [1.0, 1.2, 0.06], true, (w, h, d) =>
    buildWindowSingle(w, h, d, FRAME_WHITE),
  ),
  model('window-double.glb', [1.4, 1.3, 0.06], true, (w, h, d) =>
    buildWindowDouble(w, h, d, FRAME_WHITE),
  ),
  model('window-grid.glb', [1.8, 1.5, 0.07], true, (w, h, d) =>
    buildWindowGrid(w, h, d, FRAME_ANTHRACITE),
  ),
  model('wallpaper-geometric.glb', [2.4, 2.5, 0.01], false, (w, h, d) =>
    buildWallpaperPanel(w, h, d, WALLPAPER_BLUE_GREY, WALLPAPER_BLUE_GREY_ACCENT),
  ),
  model('wallpaper-leaf.glb', [2.4, 2.5, 0.01], false, (w, h, d) =>
    buildWallpaperPanel(w, h, d, WALLPAPER_GREEN, WALLPAPER_GREEN_ACCENT),
  ),
  model('curtain-blackout.glb', [1.6, 2.3, 0.12], false, (w, h, d) =>
    buildCurtainPanel(w, h, d, CURTAIN_GREY),
  ),
  model('curtain-sheer.glb', [1.6, 2.3, 0.06], false, (w, h, d) =>
    buildCurtainPanel(w, h, d, CURTAIN_WHITE, { alpha: 0.55 }),
  ),
  model('curtain-patterned.glb', [1.6, 2.3, 0.1], false, (w, h, d) =>
    buildCurtainPanel(w, h, d, CURTAIN_GREEN),
  ),
];
