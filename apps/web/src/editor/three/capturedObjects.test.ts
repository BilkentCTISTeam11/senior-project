import { expect, it } from 'vitest';
import { capturedObjectBox } from './capturedObjects';
it('positions a rotated proxy box with its bottom at the captured object elevation', () => {
  const box = capturedObjectBox({
    id: 'chair',
    category: 'chair',
    width: 1,
    height: 2,
    depth: 0.5,
    position: { x: 3, y: 0.4, z: 5 },
    rotationY: Math.PI / 3,
    visible: true,
    userCorrected: false,
  });
  expect(box.position).toEqual([3, 1.4, 5]);
  expect(box.position[1] - box.size[1] / 2).toBeCloseTo(0.4);
  expect(box.size).toEqual([1, 2, 0.5]);
  expect(box.rotation).toEqual([0, Math.PI / 3, 0]);
});
