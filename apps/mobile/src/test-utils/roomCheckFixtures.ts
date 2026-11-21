import type { Room } from '@keyif/api-client';
import type { RoomDocument } from '@keyif/scene-schema';
import { rectangle, roomDocument } from '../rooms/configurator';
import type { CaptureCheck } from '../rooms/captureCheckText';

export const document: RoomDocument = { ...roomDocument(rectangle(3.2, 4.1), 2.7, [
  { id: 'door', wallIndex: 0, type: 'DOOR', width: 0.52, height: 2.1, offset: 0.1, sillHeight: 0, swing: 'NONE' },
  { id: 'window', wallIndex: 1, type: 'WINDOW', width: 1, height: 1, offset: 0.1, sillHeight: 1.8, swing: 'NONE' },
]), source: 'CAPTURE', capturedObjects: [
  { id: 'lamp', category: 'lighting.chandelier', width: 0.3, depth: 0.3, height: 0.4, position: { x: 1, y: 1.7, z: 1 }, rotationY: 0, visible: true, userCorrected: false },
  { id: 'sconce', category: 'lighting.wall_sconce', width: 0.3, depth: 0.3, height: 0.4, position: { x: 1, y: 1.7, z: 1 }, rotationY: 0, visible: true, userCorrected: false },
], structures: [{ id: 'wall', kind: 'WALL', shape: 'RECT', x: 1, z: 1, width: 1, depth: 0.05, rotationY: 0 }] };
export const check = (code: string, target: CaptureCheck['target'] = { kind: 'room' }, params: CaptureCheck['params'] = {}, extra: Partial<CaptureCheck> = {}): CaptureCheck => ({ key: `${code}:${target.kind}:${target.id ?? target.index ?? ''}`, code, severity: 'ASK', fingerprint: 'fp', target, params, ...extra });
export const checks = [
  check('CEILING_HEIGHT', { kind: 'room' }, { height: 2.2 }),
  check('CORNER_ANGLE', { kind: 'wall', index: 0 }, { angle: 84.4 }),
  check('DOOR_WIDTH', { kind: 'opening', id: 'door' }, { width: 0.52 }),
  check('WINDOW_SILL', { kind: 'opening', id: 'window' }, { sillHeight: 1.8 }, { severity: 'INFO' }),
  check('OPENING_ABOVE_CEILING', { kind: 'opening', id: 'window' }, { top: 2.8, ceiling: 2.7 }),
  check('WALL_THICKNESS', { kind: 'structure', id: 'wall' }, { thickness: 0.05 }),
  check('OBJECT_OUTSIDE', { kind: 'object', id: 'lamp' }, { floor: 0.2, ceiling: 2.7, bottom: 0.1, top: 3 }),
  check('OBJECT_WALL_CROSSING', { kind: 'object', id: 'lamp' }, { tolerance: 0.05 }),
  check('OBJECT_ANCHOR', { kind: 'object', id: 'lamp' }, { floor: 0, ceiling: 2.7, gap: 0.6, wallGap: 1 }),
  check('OBJECT_ANCHOR', { kind: 'object', id: 'sconce' }, { floor: 0, ceiling: 2.7, gap: 0.6, wallGap: 1 }),
  check('SPOT_CEILING_GAP', { kind: 'object', id: 'lamp' }, { gap: 0.6 }, { severity: 'INFO' }),
];
export function room(items: CaptureCheck[] = checks, captureStatus: Room['captureStatus'] = 'NEEDS_USER'): Room {
  return { id: 'room', name: 'Living room', area: 13.12, source: 'CAPTURE', originClass: 'A', ceilingHeight: 2.7,
    createdAt: '2026-10-18', updatedAt: '2026-10-18', designCount: 0, homeId: null, spaceId: null, isTemplate: false, templateKey: null,
    document: { ...document }, captureStatus, captureReport: { version: 1, rulesVersion: 1, checkedAt: '2026-10-18T12:00:00.000Z', items } };
}
