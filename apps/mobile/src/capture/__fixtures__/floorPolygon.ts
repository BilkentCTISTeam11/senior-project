import type { Vec2 } from '@keyif/scene-schema';
import { normalizeCapture } from '../normalizeCapture';
import { sampleScanV2 } from '../sample';
import type { CaptureFloorEdge, CaptureFloorLevels, CaptureFloorRegion, CaptureRoomInput } from '../types';
import { edge, floorLevels, region } from './floorArchitecture';

/** Synthetic L1-like room (LV-3 Rev 3 §14.11): an L-shaped salon 9.7 x 5.68, a stair hall at its north, a stairs box and a 1.6 m wall stub on x = 5.81. Described numbers, no scan data. */
export const lRoom: Vec2[] = [[0, 5.68], [0, 2.69], [1.2, 2.69], [1.2, 1.02], [3.14, 1.02], [3.14, 0], [9.72, 0], [9.72, 5.68]];

export const stairsObject = (x: number, z: number, width: number, depth: number, height = 1.63, y = 0): CaptureRoomInput['capturedObjects'][number] => ({
  category: 'structure.stairs', rawCategory: 'stairs', width, depth, height, position: { x, y, z }, rotationY: 0, visible: true, userCorrected: false, source: 'ROOMPLAN',
});

export function roomInput(polygon: Vec2[] = lRoom, objects: CaptureRoomInput['capturedObjects'] = [stairsObject(5.285, 0.77, 1.05, 1.53)]): CaptureRoomInput {
  return { ...normalizeCapture(sampleScanV2()).input, floorPolygon: polygon, ceilingHeight: 2.7, openings: [], capturedObjects: objects, structures: [], structureOpenings: [] };
}

/** The raised kitchen side: west of x 5.81, south of z 1.6, ragged outline, an alcove (z 4.6 to 5.6) the scan never saw, a furniture hole. */
export const kitchenSide = (patch: Partial<CaptureFloorRegion> = {}): CaptureFloorRegion => region(
  [[0.3, 2.8], [1.3, 2.8], [1.3, 1.75], [5.5, 1.7], [5.75, 3.0], [3.6, 3.0], [3.6, 4.6], [5.7, 4.6], [5.7, 5.6], [3.4, 5.6], [3.4, 4.6], [2.4, 4.6], [2.4, 5.6], [0.3, 5.6]], 0.29,
  { area: 11.4, confidence: 'MEDIUM', holes: [[[1.8, 3.2], [2.2, 3.2], [2.2, 3.6], [1.8, 3.6]]], ...patch });

/** The step edge snapped to x = 5.81 (Rev 8): the north end stops on the wall stub's face, the south end on the south wall. */
export const stubEdge = (patch: Partial<CaptureFloorEdge> = {}): CaptureFloorEdge => ({
  ...edge([5.81, 1.6], [5.81, 5.68], { observed: 0.44 }), endKinds: ['obstacle', 'wall'], snapped: true, obstacleTypes: ['wall', null], obstacleFaces: [[[5.81, 0], [5.81, 1.6]], null], ...patch,
});

/** The alcove and the dining table's floor, as the extractor reports them: unobserved patches. */
export const alcove: Vec2[] = [[2.4, 4.6], [3.4, 4.6], [3.4, 5.6], [2.4, 5.6]];
export const tableBite: Vec2[] = [[3.6, 3.0], [5.7, 3.0], [5.7, 4.6], [3.6, 4.6]];

export function stubFloor(patch: Partial<CaptureFloorLevels> = {}, regionPatch: Partial<CaptureFloorRegion> = {}, edgePatch: Partial<CaptureFloorEdge> = {}): CaptureFloorLevels {
  return floorLevels([kitchenSide({ edges: [stubEdge(edgePatch)], wallContact: 0.1, ...regionPatch })], { unknown: [alcove, tableBite], baseOffset: -0.035, ...patch });
}
