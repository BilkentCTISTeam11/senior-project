/**
 * Generates small, procedural GLB models (plus placeholder photos) for the seed catalog's door /
 * window / wallpaper / curtain products (task 18, "yapi-elemanlari"). Pure geometry and generated
 * SVG — no external assets — so it is idempotent and licence-free (CC0), same approach as
 * `generateFixtureModels.ts` (task 11). Run: `pnpm --filter @keyif/api generate:building-elements`
 * (writes into `seed/assets/models/` and `seed/assets/images/`).
 *
 * Each model's own origin sits at the bottom-centre of its bounding box (x/z centred, y = 0 at the
 * bottom) and its visible front faces +Z, matching the WALL-anchor convention every other seeded
 * wall item already assumes (see `placedItemRotationY` in `packages/scene-engine/src/geometry.ts`
 * and this file's `PlacedItemMesh.tsx` counterpart): the item's back (−Z) sits flush with the wall.
 */
import { Document, NodeIO } from '@gltf-transform/core';
import sharp from 'sharp';
import path from 'node:path';

type Colour = [number, number, number, number];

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
  opts?: { alpha?: number },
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
  const material = doc
    .createMaterial(materialName)
    .setBaseColorFactor(baseColor)
    .setRoughnessFactor(0.6)
    .setMetallicFactor(0.1)
    .setDoubleSided(true);
  if (opts?.alpha !== undefined) {
    material.setAlphaMode('BLEND');
    material.setAlpha(opts.alpha);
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

/** A door with an inset, semi-transparent glass panel in the upper half. */
function buildDoorGlazed(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const body = addMesh(doc, buffer, 'Housing', box(width, height, depth), 'Housing', colour);
  const glassW = width * 0.55;
  const glassH = height * 0.35;
  const glass = addMesh(doc, buffer, 'Glass', box(glassW, glassH, depth * 0.6), 'Glass', GLASS, {
    alpha: 0.4,
  });
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Housing').setMesh(body));
  scene.addChild(
    doc
      .createNode('Glass')
      .setMesh(glass)
      .setTranslation([0, height * 0.55, 0]),
  );
  doc.getRoot().setDefaultScene(scene);
  return doc;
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

/** A single-pane window: a frame housing one large, semi-transparent glass pane. */
function buildWindowSingle(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const frame = addMesh(doc, buffer, 'Frame', box(width, height, depth), 'Frame', colour);
  const glassW = width * 0.85;
  const glassH = height * 0.8;
  const marginY = (height - glassH) / 2;
  const glass = addMesh(doc, buffer, 'Glass', box(glassW, glassH, depth * 0.4), 'Glass', GLASS, {
    alpha: 0.35,
  });
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Frame').setMesh(frame));
  scene.addChild(doc.createNode('Glass').setMesh(glass).setTranslation([0, marginY, 0]));
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/** A two-pane window split by a vertical mullion. */
function buildWindowDouble(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const frame = addMesh(doc, buffer, 'Frame', box(width, height, depth), 'Frame', colour);
  const paneW = width * 0.42;
  const glassH = height * 0.8;
  const marginY = (height - glassH) / 2;
  const glassLeft = addMesh(
    doc,
    buffer,
    'GlassLeft',
    box(paneW, glassH, depth * 0.4),
    'Glass',
    GLASS,
    { alpha: 0.35 },
  );
  const glassRight = addMesh(
    doc,
    buffer,
    'GlassRight',
    box(paneW, glassH, depth * 0.4),
    'Glass',
    GLASS,
    { alpha: 0.35 },
  );
  const mullion = addMesh(
    doc,
    buffer,
    'Mullion',
    box(width * 0.04, height * 0.9, depth * 0.7),
    'Frame',
    colour,
  );
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Frame').setMesh(frame));
  scene.addChild(
    doc
      .createNode('GlassLeft')
      .setMesh(glassLeft)
      .setTranslation([-width * 0.24, marginY, 0]),
  );
  scene.addChild(
    doc
      .createNode('GlassRight')
      .setMesh(glassRight)
      .setTranslation([width * 0.24, marginY, 0]),
  );
  scene.addChild(
    doc
      .createNode('Mullion')
      .setMesh(mullion)
      .setTranslation([0, height * 0.05, 0]),
  );
  doc.getRoot().setDefaultScene(scene);
  return doc;
}

/** A larger "vitrin" window: one pane behind a 2×2 grid of mullion bars. */
function buildWindowGrid(width: number, height: number, depth: number, colour: Colour): Document {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const frame = addMesh(doc, buffer, 'Frame', box(width, height, depth), 'Frame', colour);
  const glassW = width * 0.88;
  const glassH = height * 0.85;
  const marginY = (height - glassH) / 2;
  const glass = addMesh(doc, buffer, 'Glass', box(glassW, glassH, depth * 0.4), 'Glass', GLASS, {
    alpha: 0.35,
  });
  const barDepth = depth * 0.8;
  const vBarThickness = width * 0.02;
  const gridV1 = addMesh(
    doc,
    buffer,
    'GridV1',
    box(vBarThickness, glassH, barDepth),
    'Frame',
    colour,
  );
  const gridV2 = addMesh(
    doc,
    buffer,
    'GridV2',
    box(vBarThickness, glassH, barDepth),
    'Frame',
    colour,
  );
  const gridH = addMesh(
    doc,
    buffer,
    'GridH',
    box(glassW, height * 0.02, barDepth),
    'Frame',
    colour,
  );
  const scene = doc.createScene();
  scene.addChild(doc.createNode('Frame').setMesh(frame));
  scene.addChild(doc.createNode('Glass').setMesh(glass).setTranslation([0, marginY, 0]));
  scene.addChild(
    doc
      .createNode('GridV1')
      .setMesh(gridV1)
      .setTranslation([-glassW / 6, marginY, 0]),
  );
  scene.addChild(
    doc
      .createNode('GridV2')
      .setMesh(gridV2)
      .setTranslation([glassW / 6, marginY, 0]),
  );
  scene.addChild(
    doc
      .createNode('GridH')
      .setMesh(gridH)
      .setTranslation([0, marginY + glassH / 2, 0]),
  );
  doc.getRoot().setDefaultScene(scene);
  return doc;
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

const outDir = path.resolve(__dirname, '../../../../seed/assets/models');
const imagesOutDir = path.resolve(__dirname, '../../../../seed/assets/images');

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

const models: { file: string; build: () => Document }[] = [
  { file: 'door-flat.glb', build: () => buildDoorFlat(0.8, 2.0, 0.045, DOOR_WHITE) },
  { file: 'door-glazed.glb', build: () => buildDoorGlazed(0.8, 2.0, 0.045, DOOR_ANTHRACITE) },
  { file: 'door-paneled.glb', build: () => buildDoorPaneled(0.9, 2.05, 0.045, DOOR_GREY) },
  { file: 'window-single.glb', build: () => buildWindowSingle(1.0, 1.2, 0.06, FRAME_WHITE) },
  { file: 'window-double.glb', build: () => buildWindowDouble(1.4, 1.3, 0.06, FRAME_WHITE) },
  { file: 'window-grid.glb', build: () => buildWindowGrid(1.8, 1.5, 0.07, FRAME_ANTHRACITE) },
  {
    file: 'wallpaper-geometric.glb',
    build: () =>
      buildWallpaperPanel(2.4, 2.5, 0.01, WALLPAPER_BLUE_GREY, WALLPAPER_BLUE_GREY_ACCENT),
  },
  {
    file: 'wallpaper-leaf.glb',
    build: () => buildWallpaperPanel(2.4, 2.5, 0.01, WALLPAPER_GREEN, WALLPAPER_GREEN_ACCENT),
  },
  { file: 'curtain-blackout.glb', build: () => buildCurtainPanel(1.6, 2.3, 0.12, CURTAIN_GREY) },
  {
    file: 'curtain-sheer.glb',
    build: () => buildCurtainPanel(1.6, 2.3, 0.06, CURTAIN_WHITE, { alpha: 0.55 }),
  },
  { file: 'curtain-patterned.glb', build: () => buildCurtainPanel(1.6, 2.3, 0.1, CURTAIN_GREEN) },
];

/** A plain placeholder photo — a vertical gradient in the product's own tone — for seed products
 * whose real vendor photography doesn't exist yet (matches the 1200×900 size of the other seed
 * images). */
async function placeholderPhoto(file: string, top: string, bottom: string): Promise<void> {
  const svg = `<svg width="1200" height="900" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${top}" />
        <stop offset="100%" stop-color="${bottom}" />
      </linearGradient>
    </defs>
    <rect width="1200" height="900" fill="url(#g)" />
  </svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toFile(path.join(imagesOutDir, file));
}

const images: { file: string; top: string; bottom: string }[] = [
  { file: 'beyaz-lake-ic-kapi-1.jpg', top: '#f4f1ec', bottom: '#c9c4b8' },
  { file: 'camli-ic-kapi-1.jpg', top: '#5a6068', bottom: '#22242a' },
  { file: 'gri-panel-kapi-1.jpg', top: '#9a9a9c', bottom: '#4a4a4c' },
  { file: 'tek-kanat-pvc-pencere-1.jpg', top: '#cfe6f0', bottom: '#8fb4c8' },
  { file: 'cift-kanat-pencere-1.jpg', top: '#d6ecf4', bottom: '#9cc0d2' },
  { file: 'buyuk-vitrin-penceresi-1.jpg', top: '#e2eef2', bottom: '#7d9aa8' },
  { file: 'geometrik-desenli-duvar-kagidi-1.jpg', top: '#aebccb', bottom: '#5c6b7d' },
  { file: 'yaprak-desenli-duvar-kagidi-1.jpg', top: '#a9c2a3', bottom: '#4f6b4a' },
  { file: 'blackout-perde-1.jpg', top: '#6b6b6f', bottom: '#2a2a2c' },
  { file: 'tul-perde-1.jpg', top: '#fbfaf6', bottom: '#e2ddd0' },
  { file: 'desenli-perde-1.jpg', top: '#8fae83', bottom: '#3f5a3a' },
];

async function main() {
  const io = new NodeIO();
  for (const model of models) {
    const doc = model.build();
    const outPath = path.join(outDir, model.file);
    await io.write(outPath, doc);
    console.log(`wrote ${outPath}`);
  }
  for (const image of images) {
    await placeholderPhoto(image.file, image.top, image.bottom);
    console.log(`wrote ${path.join(imagesOutDir, image.file)}`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
