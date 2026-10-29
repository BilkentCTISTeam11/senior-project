import type { CapturedObject } from '@keyif/scene-schema';

export function capturedObjectBox(object: CapturedObject) {
  return {
    position: [object.position.x, object.position.y + object.height / 2, object.position.z] as [
      number,
      number,
      number,
    ],
    size: [object.width, object.height, object.depth] as [number, number, number],
    rotation: [0, object.rotationY, 0] as [number, number, number],
  };
}
