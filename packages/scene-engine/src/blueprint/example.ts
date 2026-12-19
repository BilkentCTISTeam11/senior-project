/**
 * OC-01 — one worked blueprint draft, as a model writes it: whole millimetres from the left-bottom-back corner of the
 * measured box. A three-door wardrobe, 1500 wide, 600 deep, 2100 high, with a mirror door in the middle. It is the
 * example shown to the model and the fixture of the tests, so the two cannot drift apart.
 */
import type { BlueprintSize } from './contracts';

export const BLUEPRINT_EXAMPLE_SIZE: BlueprintSize = { width: 1.5, depth: 0.6, height: 2.1 };

const NO_REPEAT = { count: 1, step: { x: 0, y: 0, z: 0 } };

export const BLUEPRINT_EXAMPLE_DRAFT = {
  summary: 'Three-door wardrobe in off-white melamine with a mirror middle door, brushed steel bar handles and a dark plinth.',
  shapeClass: 'case_goods',
  materials: [
    { id: 'body', preset: 'melamine', color: '#e9e4da', sample: { photo: 0, x: 0.3, y: 0.45 }, swatch: null },
    { id: 'mirror', preset: 'mirror', color: '#dfe3e6', sample: null, swatch: null },
    { id: 'handle', preset: 'metal_brushed', color: '#b9bcc0', sample: null, swatch: null },
    { id: 'plinth', preset: 'melamine', color: '#3a3836', sample: null, swatch: null },
  ],
  boxes: [
    {
      id: 'plinth',
      role: 'plinth',
      min: { x: 0, y: 0, z: 0 },
      max: { x: 1500, y: 80, z: 560 },
      material: 'plinth',
      bevel: 0,
      mirror: 'none',
      repeat: NO_REPEAT,
      photo: false,
    },
    {
      id: 'body',
      role: 'body',
      min: { x: 0, y: 80, z: 0 },
      max: { x: 1500, y: 2100, z: 582 },
      material: 'body',
      bevel: 0,
      mirror: 'none',
      repeat: NO_REPEAT,
      photo: false,
    },
  ],
  cylinders: [],
  fronts: [
    {
      id: 'doors',
      x: { min: 0, max: 1500 },
      y: { min: 80, max: 2100 },
      zFront: 600,
      thickness: 18,
      columns: [1, 1, 1],
      rows: [1],
      gap: 3,
      kind: 'door',
      material: 'body',
      photo: false,
      handle: { kind: 'bar', side: 'auto', length: 300, height: 0, material: 'handle' },
      cells: [{ column: 1, row: 0, kind: 'door', material: 'mirror', handleSide: null }],
      frame: null,
      recesses: [],
    },
  ],
  rings: [],
  panels: [],
  frontPhoto: null,
  uncertain: ['Is the right door hinged on the right side?'],
} as const;
