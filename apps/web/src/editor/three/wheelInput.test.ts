import { OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  easeStep,
  gestureDevice,
  newWheelGesture,
  pendingDolly,
  pendingOrthoZoom,
  WHEEL_NOTCH_FACTOR,
  wheelDeviceOf,
  type WheelLike,
  wheelPanShift,
  wheelZoomLog,
} from './wheelInput';

const event = (patch: Partial<WheelLike>): WheelLike => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, shiftKey: false, ...patch });

describe('wheelDeviceOf', () => {
  it.each([
    ['Firefox wheel in lines', { deltaMode: 1, deltaY: 3 }],
    ['Chrome on Windows', { deltaY: 100, wheelDeltaY: -120 }],
    ['Chrome on Linux', { deltaY: 53, wheelDeltaY: -120 }],
    ['a small smooth-scroll notch', { deltaY: 33, wheelDeltaY: -120 }],
    ['a zoomed page (fraction)', { deltaY: 90.909, wheelDeltaY: -120 }],
    ['Chrome on macOS', { deltaY: 4.000244140625 }],
    ['shift + wheel', { deltaX: 100, shiftKey: true }],
    ['a large whole delta', { deltaY: -200 }],
  ])('%s is a mouse', (_, patch) => expect(wheelDeviceOf(event(patch))).toBe('mouse'));
  it.each([
    ['a small whole delta', { deltaY: 2, wheelDeltaY: -6 }],
    ['a fraction', { deltaY: -1.5 }],
    ['a sideways delta', { deltaX: -3, deltaY: 40, wheelDeltaY: -120 }],
    ['40 px with the trackpad legacy value', { deltaY: 40, wheelDeltaY: -120 }],
  ])('%s is a trackpad', (_, patch) => expect(wheelDeviceOf(event(patch))).toBe('trackpad'));
  it('is unsure between the two', () => expect(wheelDeviceOf(event({ deltaY: 70 }))).toBe('unsure'));
});

describe('gestureDevice', () => {
  it('keeps the class through the momentum tail and drops it after a pause', () => {
    const gesture = newWheelGesture();
    expect(gestureDevice(gesture, event({ deltaY: 3 }), 0)).toBe('trackpad');
    expect(gestureDevice(gesture, event({ deltaY: 120 }), 16)).toBe('trackpad');
    expect(gestureDevice(gesture, event({ deltaY: 120 }), 500)).toBe('mouse');
    expect(gestureDevice(gesture, event({ deltaY: 3 }), 516)).toBe('mouse');
  });
  it('lets a later event decide an unsure start', () => {
    const gesture = newWheelGesture();
    expect(gestureDevice(gesture, event({ deltaY: 70 }), 0)).toBe('unsure');
    expect(gestureDevice(gesture, event({ deltaY: 7 }), 16)).toBe('trackpad');
  });
});

describe('wheelZoomLog', () => {
  const notch = Math.log(WHEEL_NOTCH_FACTOR);
  it('one notch per mouse event, whatever the size', () => {
    expect(wheelZoomLog(event({ deltaY: 4.000244140625 }), 'mouse')).toBeCloseTo(notch);
    expect(wheelZoomLog(event({ deltaY: -300 }), 'mouse')).toBeCloseTo(-notch);
  });
  it('small deltas are proportional, never a full step each', () => {
    expect(wheelZoomLog(event({ deltaY: 10 }), 'unsure') * 10).toBeCloseTo(notch);
    expect(wheelZoomLog(event({ deltaY: 500 }), 'unsure')).toBeCloseTo(notch);
  });
  it('a pinch follows the fingers, capped; ctrl + a mouse notch is one notch', () => {
    expect(wheelZoomLog(event({ deltaY: -5, ctrlKey: true }), 'unsure')).toBeCloseTo(-0.05);
    expect(wheelZoomLog(event({ deltaY: 40, ctrlKey: true }), 'unsure')).toBeCloseTo(0.25);
    expect(wheelZoomLog(event({ deltaY: 100, ctrlKey: true }), 'unsure')).toBeCloseTo(notch);
  });
  it('does nothing without a vertical delta', () => expect(wheelZoomLog(event({ deltaX: 5 }), 'mouse')).toBe(0));
});

describe('easing and limits', () => {
  it('does not depend on the frame rate and finishes within 200 ms', () => {
    const run = (ms: number, total: number) => {
      let pending = 0.1;
      for (let t = 0; t < total; t += ms) pending -= easeStep(pending, ms);
      return pending;
    };
    expect(run(8, 80)).toBeCloseTo(run(40, 80), 10);
    expect(run(16, 112)).toBeGreaterThan(0.001);
    expect(run(16, 208)).toBe(0);
  });
  it('stops the goal at the distance and zoom bounds', () => {
    expect(10 * Math.exp(pendingDolly(10, 0.1, 5, { min: 2, max: 12 }))).toBeCloseTo(12);
    expect(10 * Math.exp(pendingDolly(10, 0, -5, { min: 2, max: 12 }))).toBeCloseTo(2);
    expect(1 * Math.exp(-pendingOrthoZoom(1, 0, -5, { min: 0.4, max: 4 }))).toBeCloseTo(4);
    expect(1 * Math.exp(-pendingOrthoZoom(1, 0, 5, { min: 0.4, max: 4 }))).toBeCloseTo(0.4);
  });
});

describe('wheelPanShift', () => {
  const viewport = { width: 800, height: 600 };
  it('moves the camera with the scroll, so the picture follows the fingers', () => {
    const camera = new PerspectiveCamera(50, 800 / 600);
    camera.position.set(0, 0, 10);
    const shift = wheelPanShift(camera, new Vector3(), 60, 30, viewport);
    const perPx = (2 * 10 * Math.tan((25 * Math.PI) / 180)) / 600;
    expect(shift.x).toBeCloseTo(60 * perPx);
    expect(shift.y).toBeCloseTo(-30 * perPx);
  });
  it('uses the frustum and zoom of the top view', () => {
    const camera = new OrthographicCamera(-4, 4, 3, -3);
    camera.zoom = 2;
    camera.up.set(0, 0, -1);
    camera.position.set(0, 20, 0);
    camera.lookAt(0, 0, 0);
    const shift = wheelPanShift(camera, new Vector3(), 100, 100, viewport);
    expect(shift.x).toBeCloseTo(0.5);
    expect(shift.z).toBeCloseTo(0.5);
  });
});
