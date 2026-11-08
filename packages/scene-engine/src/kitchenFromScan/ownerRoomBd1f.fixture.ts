/**
 * Test fixture (numbers only): the geometry of one real scanned apartment (room 01a1bd1f, a 9.75 x 5.68 m open-plan
 * kitchen and living room, RoomPlan scan). Kept: the floor polygon, ceiling height, wall indexes (synthetic ids), the
 * five openings and every captured box with its category, centre (`y` is the box bottom), yaw, size and colour,
 * rounded to 1 mm. No database ids (the box ids are the first eight characters), no URLs, no photos.
 *
 * Owner labels (2026-11-09) are not in the data; `OWNER_LABELS` is what the owner said about the boxes.
 */
import type { CapturedObject, RoomDocument } from '@keyif/scene-schema';

type Row = [id: string, category: string, x: number, y: number, z: number, yaw: number, w: number, h: number, d: number, colour: string | null];

const POLYGON: [number, number][] = [
  [0, 2.641],
  [1.202, 2.641],
  [1.202, 1.085],
  [3.094, 1.085],
  [3.094, 0],
  [9.753, 0.006],
  [9.753, 5.677],
  [0, 5.677],
];

const ROWS: Row[] = [
  ['aad23b5f', 'kitchen.tall_cabinet', 1.873, 0, 2.709, -0.0031, 0.919, 2.475, 0.132, '#796d61'],
  ['4412e34e', 'tables.coffee', 8.964, 0, 0.681, -1.5708, 1.351, 0.743, 0.971, null],
  ['f0e88667', 'appliances.oven', 1.609, 0, 5.368, -3.1416, 0.626, 1.189, 0.618, null],
  ['429f884c', 'seating.chair', 4.712, 0, 3.261, -0.0036, 0.533, 1.286, 0.635, null],
  ['ecf05882', 'appliances.dishwasher', 0.304, 0, 4.13, 1.5708, 0.623, 1.196, 0.608, null],
  ['fca146f5', 'seating.chair', 5.419, 0, 3.263, -0.0031, 0.533, 1.286, 0.635, null],
  ['a3076990', 'tables.coffee', 6.366, 0, 5.41, -3.1416, 0.768, 0.548, 0.534, '#42352a'],
  ['459a9f27', 'structure.step', 6.16, 0, 2.023, 1.5708, 1.084, 0.346, 0.355, null],
  ['e98c442e', 'kitchen.wall_cabinet', 0.197, 1.713, 5.324, 1.5708, 0.707, 0.932, 0.394, '#8f8875'],
  ['cb01014b', 'tables.coffee', 8.078, 0, 2.117, -1.5708, 0.806, 0.474, 0.607, '#928274'],
  ['73262603', 'storage.cabinet', 0.29, 0, 3.614, 1.5708, 0.411, 1.196, 0.58, null],
  ['852aa2f6', 'storage.cabinet', 7.796, 0, 5.34, -3.1416, 1.95, 0.718, 0.675, '#2d281b'],
  ['262bc0f4', 'seating.chair', 4.709, 0, 4.253, -3.1447, 0.533, 1.286, 0.635, null],
  ['ec446b70', 'structure.bulkhead', 0.19, 2.141, 3.077, 1.5708, 0.872, 0.482, 0.379, null],
  ['82d1f700', 'structure.stairs', 5.327, 0, 0.757, 0, 0.993, 1.506, 1.502, null],
  ['09e17de1', 'kitchen.wall_cabinet', 1.606, 1.713, 5.481, -3.1416, 2.419, 0.932, 0.392, null],
  ['5ef713ba', 'storage.bookcase', 1.542, 0, 1.24, 0, 0.68, 2.06, 0.311, null],
  ['4d7a6fb0', 'seating.sofa', 7.268, 0, 0.689, 0, 2.441, 0.746, 1.367, '#776a5c'],
  ['cdbf605a', 'seating.armchair', 6.342, 0, 2.985, 1.5708, 0.718, 0.835, 0.857, '#4c3f36'],
  ['09f4abf0', 'storage.cabinet', 2.572, 0, 5.354, -3.1416, 1.303, 1.209, 0.647, null],
  ['a5162ba4', 'storage.cabinet', 4.666, 0, 5.384, -3.1416, 2.298, 1.299, 0.585, '#524f48'],
  ['9d52e349', 'tables.coffee', 6.327, 0, 3.738, 1.5708, 0.689, 0.576, 0.63, '#625b4e'],
  ['f156c3df', 'tables.dining', 4.71, 0, 3.757, -0.0031, 2.122, 1.089, 1.183, '#847661'],
  ['995bb992', 'storage.cabinet', 0.648, 0, 5.382, -3.1416, 1.296, 1.196, 0.59, null],
  ['0d99a934', 'seating.chair', 4.004, 0, 3.259, -0.0026, 0.533, 1.286, 0.635, null],
  ['e7151439', 'tables', 9.19, 0, 5.29, 1.5708, 0.774, 0.563, 0.755, '#7c8280'],
  ['f9e351dd', 'storage.cabinet', 2.896, 0, 4.228, -1.5708, 1.582, 1.209, 0.58, '#a09c8f'],
  ['572a37c2', 'seating.armchair', 6.332, 0, 4.508, 1.5708, 0.782, 0.773, 0.864, null],
  ['802ed723', 'appliances.refrigerator', 0.371, 0, 3.039, 1.5708, 0.796, 2.133, 0.741, null],
  ['58c8a757', 'storage.cabinet', 0.321, 0, 4.773, 1.5708, 0.665, 1.196, 0.642, '#dacfc8'],
  ['7b23bb18', 'seating.sofa', 8.9, 0, 2.506, -1.5708, 2.523, 0.732, 1.089, '#9c8c77'],
  ['a639a1a9', 'electronics.television', 7.852, 0.665, 5.345, -3.1416, 1.67, 1.022, 0.1, '#858a5a'],
  ['4ff3e937', 'seating.chair', 4.001, 0, 4.251, -3.1447, 0.533, 1.286, 0.635, null],
  ['e7a38553', 'seating.chair', 5.416, 0, 4.255, -3.1447, 0.533, 1.286, 0.635, null],
  ['d9491a8a', 'decor.mirror', 8.13, 0.975, 0.03, -0.0009, 2.149, 1.353, 0.05, null],
  ['719baada', 'decor.mirror', 5.059, 1.042, 5.652, -3.1416, 1.124, 1.046, 0.05, null],
  ['47ca0a5a', 'decor.plant', 8.74, 0, 4.719, 0, 0.713, 0.89, 0.5, null],
  ['d779b7b3', 'decor.wall_art', 5.729, 0.256, 5.652, -3.1416, 0.721, 1.833, 0.05, null],
  ['acf05637', 'decor.wall_art', 7.917, 0.325, 5.652, -3.1416, 1.955, 1.429, 0.05, null],
  ['df1c8546', 'decor.plant', 8.221, 0, 3.978, 0, 0.726, 0.966, 0.5, null],
  ['7b06b211', 'textiles.curtain', 0.075, 0.994, 4.143, 1.5708, 1.458, 1.599, 0.15, null],
  ['4e174353', 'textiles.curtain', 9.678, 0.249, 1.167, -1.5708, 1.117, 2.411, 0.15, null],
  ['5b0aa230', 'decor.wall_art', 3.736, 1.668, 5.652, -3.1416, 0.384, 0.391, 0.05, null],
  ['1fbfc9e4', 'lighting.chandelier', 7.632, 1.944, 4.992, 0, 0.614, 0.717, 0.6, null],
  ['c6e5fe72', 'textiles.curtain', 2.153, 0.928, 1.16, 0, 0.4, 1.148, 0.15, null],
  ['37ccc975', 'appliances.range_hood', 1.724, 1.723, 5.452, -3.1416, 0.876, 0.915, 0.45, null],
  ['4235da46', 'textiles.curtain', 9.678, 0, 4.689, -1.5708, 0.736, 2.66, 0.15, null],
  ['2dc51502', 'textiles.curtain', 1.277, 0.768, 1.462, 1.5708, 0.63, 1.323, 0.15, null],
  ['030098c1', 'lighting.chandelier', 6.213, 2.028, 5.676, 0, 0.528, 0.633, 0.6, null],
  ['08017b23', 'textiles.curtain', 5.726, 1.326, 5.602, -3.1416, 0.468, 1, 0.15, null],
  ['5e8b1e24', 'climate.air_conditioner', 7.8, 2.09, 5.552, -3.1416, 1.233, 0.344, 0.25, null],
  ['e2073dbd', 'lighting.chandelier', 7.325, 1.788, 5.208, 0, 0.689, 0.873, 0.6, null],
  ['1db8c703', 'textiles.curtain', 4.908, 0.881, 5.602, -3.1416, 0.461, 1, 0.15, null],
  ['1979eaac', 'decor.plant', 8.664, 0, 5.427, -3.1416, 0.389, 1.01, 0.5, null],
  ['e97a50e6', 'textiles.rug', 8.057, 0, 2.054, 0, 1.479, 0.01, 0.989, null],
  ['281e837b', 'decor.plant', 3.331, 0, 1.79, 0, 0.389, 1.046, 0.5, null],
  ['99100dff', 'lighting.chandelier', 6.952, 2.011, 5.128, 0, 0.538, 0.65, 0.6, null],
  ['db4ee959', 'lighting.chandelier', 6.976, 1.483, 5.489, 0, 0.763, 1.178, 0.6, null],
  ['8b2c0d7b', 'climate.air_conditioner', 8.725, 1.686, 0.13, -0.0009, 0.599, 0.319, 0.25, null],
  ['64f101c1', 'appliances.range_hood', 2.54, 1.58, 5.452, -3.1416, 0.927, 1.04, 0.45, null],
  ['ae967e07', 'decor.plant', 7.761, 0, 0.254, -0.0009, 0.714, 1.032, 0.5, null],
  ['620bd042', 'decor.plant', 7.481, 0, 0.738, 0, 0.334, 0.884, 0.5, null],
  ['a57e40bb', 'decor.plant', 9.503, 0, 4.807, -1.5708, 0.662, 1.491, 0.5, null],
  ['019bdcef', 'decor.plant', 2.341, 0, 2.513, 0, 0.425, 0.839, 0.5, null],
];

export const OWNER_ROOM_BOXES: CapturedObject[] = ROWS.map(([id, category, x, y, z, rotationY, width, height, depth, colour]) => ({
  id, category, source: 'ROOMPLAN', width, height, depth, position: { x, y, z }, rotationY, visible: true, userCorrected: false,
  ...(colour ? { colorHex: colour } : {}),
}));

export function ownerRoom(): RoomDocument {
  return {
    schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: POLYGON.map(([x, z]) => [x, z]), ceilingHeight: 2.6604,
    walls: POLYGON.map((_, i) => ({ id: `w${i}` })),
    openings: [
  { id: 'o0', type: 'DOOR', swing: 'NONE', width: 1.342, height: 2.331, offset: 3.177, wallIndex: 5, sillHeight: 0 },
  { id: 'o1', type: 'WINDOW', swing: 'NONE', width: 1.38, height: 1.559, offset: 1.025, wallIndex: 5, sillHeight: 0.785 },
  { id: 'o2', type: 'DOOR', swing: 'NONE', width: 0.866, height: 2.227, offset: 0.753, wallIndex: 2, sillHeight: 0 },
  { id: 'o3', type: 'WINDOW', swing: 'NONE', width: 1.166, height: 1.371, offset: 0.827, wallIndex: 7, sillHeight: 1.259 },
  { id: 'o4', type: 'DOOR', swing: 'NONE', width: 0.687, height: 2.282, offset: 0.407, wallIndex: 1, sillHeight: 0 },
    ],
    capturedObjects: OWNER_ROOM_BOXES, raisedAreas: [], ceilingAreas: [],
  };
}

/** What the owner said: the four base cabinets, the counter island, the console and the TV unit. */
export const OWNER_LABELS: ReadonlyMap<string, string> = new Map([
  ['995bb992', 'kitchen.base_cabinet'],
  ['09f4abf0', 'kitchen.base_cabinet'],
  ['58c8a757', 'kitchen.base_cabinet'],
  ['73262603', 'kitchen.base_cabinet'],
  ['f9e351dd', 'kitchen.island'],
  ['a5162ba4', 'NOT_KITCHEN'],
  ['852aa2f6', 'NOT_KITCHEN'],
]);
