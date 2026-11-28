import { Matrix4, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { visibleFramePose } from './kitchenCamera';
import { runFrameOf, visibleWindowOf } from './storageFrame';

const item = (x: number, z: number, rotationY = 0, width = 1, depth = 0.6, height = 2.4) => ({ position: { x, y: 0, z }, rotationY, config: { width, depth, height } });

describe('runFrameOf', () => {
  it('holds a straight run by its front: the centre of the front face, the run width, the tallest height', () => {
    const f = runFrameOf([item(0.5, 0.3), item(1.5, 0.3), item(2.5, 0.3)])!;
    expect(f.normal[0]).toBeCloseTo(0);
    expect(f.normal[1]).toBeCloseTo(1);
    expect(f.span).toBeCloseTo(3);
    expect(f.height).toBeCloseTo(2.4);
    expect(f.target[0]).toBeCloseTo(1.5);
    expect(f.target[1]).toBeCloseTo(1.2);
    expect(f.target[2]).toBeCloseTo(0.6);
  });

  it('follows a run turned a quarter (its front looks along +x) and one bölüm alone', () => {
    const f = runFrameOf([item(0.3, 0.5, Math.PI / 2), item(0.3, 1.5, Math.PI / 2)])!;
    expect(f.normal[0]).toBeCloseTo(1);
    expect(f.span).toBeCloseTo(2);
    expect(f.target[0]).toBeCloseTo(0.6);
    expect(f.target[2]).toBeCloseTo(1);
    expect(runFrameOf([item(0.5, 0.3), item(1.5, 0.3)].slice(1))!.span).toBeCloseTo(1);
    expect(runFrameOf([])).toBeNull();
  });
});

describe('visibleWindowOf', () => {
  it('desktop: the part left of the sheet; phone: the part above the highest sheet, at least 30 % tall', () => {
    const desktop = visibleWindowOf({ width: 1280, height: 720 }, [{ left: 752, top: 104 }], false);
    expect(desktop.left).toBe(0);
    expect(desktop.right).toBeCloseTo((752 - 16) / 1280);
    const phone = visibleWindowOf({ width: 412, height: 915 }, [{ left: 0, top: 419 }], true);
    expect(phone.bottom).toBeCloseTo((419 - 8) / 915);
    const full = visibleWindowOf({ width: 412, height: 915 }, [{ left: 0, top: 72 }], true);
    expect(full.bottom - full.top).toBeGreaterThanOrEqual(0.3 - 1e-9);
  });
});

describe('visibleFramePose', () => {
  const FOV = 50;
  /** Projects the corners of a 4 x 2.4 m front at the origin through the pose and returns the NDC box. */
  function ndcBox(span: number, height: number, visible: { left: number; right: number; top: number; bottom: number }, aspect: number) {
    const pose = visibleFramePose({ target: [0, height / 2, 0], normal: [0, 1], span, height, visible }, FOV, aspect, 30)!;
    const cam = new PerspectiveCamera(FOV, aspect, 0.05, 100);
    cam.position.set(...pose.position);
    cam.lookAt(new Vector3(...pose.target));
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    const xs: number[] = [];
    const ys: number[] = [];
    for (const x of [-span / 2, span / 2]) for (const y of [0, height]) {
      const p = new Vector3(x, y, 0).project(cam);
      xs.push(p.x);
      ys.push(p.y);
    }
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), mat: new Matrix4() };
  }
  const toFraction = (ndc: number) => (ndc + 1) / 2;

  it('puts the whole front inside the free window, desktop (window left of a sheet)', () => {
    const visible = { left: 0, right: 0.57, top: 0.12, bottom: 0.88 };
    const b = ndcBox(4, 2.4, visible, 1280 / 720);
    expect(toFraction(b.x0)).toBeGreaterThanOrEqual(visible.left);
    expect(toFraction(b.x1)).toBeLessThanOrEqual(visible.right);
    expect(1 - toFraction(b.y1)).toBeGreaterThanOrEqual(visible.top);
    expect(1 - toFraction(b.y0)).toBeLessThanOrEqual(visible.bottom);
  });

  it('puts the whole front inside the free window, phone (window above a sheet)', () => {
    const visible = { left: 0, right: 1, top: 0.1, bottom: 0.45 };
    const b = ndcBox(4, 2.4, visible, 412 / 915);
    expect(toFraction(b.x0)).toBeGreaterThanOrEqual(0);
    expect(toFraction(b.x1)).toBeLessThanOrEqual(1);
    expect(1 - toFraction(b.y1)).toBeGreaterThanOrEqual(visible.top);
    expect(1 - toFraction(b.y0)).toBeLessThanOrEqual(visible.bottom);
  });

  it('is null without a window (the zone frame keeps its own distance)', () => {
    expect(visibleFramePose({ target: [0, 1, 0], normal: [0, 1], span: 1 }, FOV, 1.5, 10)).toBeNull();
  });
});
