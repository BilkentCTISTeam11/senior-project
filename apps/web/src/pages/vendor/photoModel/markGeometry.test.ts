import { describe, expect, it } from 'vitest';
import { clientToShare, contentBox, localPoint, MARK_MIN_SHARE, nudgeRect, presetRect, rectBetween, rectOnElement, rotationOf } from './markGeometry';

describe('contentBox: where the picture lies inside its element', () => {
  it('contain: a 4:3 photo in a square box is letterboxed top and bottom', () => {
    expect(contentBox({ width: 300, height: 300 }, { width: 2048, height: 1536 }, 'contain')).toEqual({ left: 0, top: 37.5, width: 300, height: 225 });
  });
  it('contain: a portrait photo is pillarboxed', () => {
    expect(contentBox({ width: 400, height: 300 }, { width: 1536, height: 2048 }, 'contain')).toEqual({ left: 87.5, top: 0, width: 225, height: 300 });
  });
  it('cover: the picture is larger than the box and cropped on the long side', () => {
    expect(contentBox({ width: 300, height: 300 }, { width: 2048, height: 1536 }, 'cover')).toEqual({ left: -50, top: 0, width: 400, height: 300 });
  });
  it('fill, or a picture not loaded yet: the whole element', () => {
    expect(contentBox({ width: 300, height: 200 }, { width: 2048, height: 1536 }, 'fill')).toEqual({ left: 0, top: 0, width: 300, height: 200 });
    expect(contentBox({ width: 300, height: 200 }, { width: 0, height: 0 })).toEqual({ left: 0, top: 0, width: 300, height: 200 });
  });
});

describe('clientToShare: a pointer as shares of the picture', () => {
  const square = { rect: { left: 20, top: 100, width: 300, height: 300 }, layout: { width: 300, height: 300 } };
  const photo = { width: 2048, height: 1536 };

  it('contain: the letterbox bands are not part of the picture', () => {
    // The picture runs from y = 137.5 to 362.5 in the client; its top-left corner is share (0, 0).
    expect(clientToShare({ x: 20, y: 137.5 }, square, photo, 'contain')).toEqual({ x: 0, y: 0 });
    expect(clientToShare({ x: 170, y: 250 }, square, photo, 'contain')).toEqual({ x: 0.5, y: 0.5 });
    // A point in the band is clamped onto the picture's edge.
    expect(clientToShare({ x: 170, y: 110 }, square, photo, 'contain')).toEqual({ x: 0.5, y: 0 });
  });

  it('cover: the cropped part is outside the element, so the element\'s edge is not the picture\'s', () => {
    const left = clientToShare({ x: 20, y: 100 }, square, photo, 'cover');
    expect(left.x).toBeCloseTo(50 / 400, 6);
    expect(left.y).toBe(0);
    expect(clientToShare({ x: 170, y: 250 }, square, photo, 'cover')).toEqual({ x: 0.5, y: 0.5 });
  });

  it('scroll: client coordinates and the bounding box move together, so the share does not change', () => {
    const before = clientToShare({ x: 95, y: 175 }, square, photo);
    // The page scrolled down 400 px: the box is 400 px higher in the client, and so is the same spot under the finger.
    const scrolled = { ...square, rect: { ...square.rect, top: square.rect.top - 400 } };
    expect(clientToShare({ x: 95, y: 175 - 400 }, scrolled, photo)).toEqual(before);
    // Page coordinates would carry the scroll and land somewhere else: the share differs.
    expect(clientToShare({ x: 95, y: 175 }, scrolled, photo)).not.toEqual(before);
  });

  it('device pixel ratio plays no part: CSS pixels in, shares out', () => {
    // The same layout on a 1×, 2× and 3× screen has the same CSS pixels; nothing here reads devicePixelRatio.
    const shares = [1, 2, 3].map(() => clientToShare({ x: 95, y: 175 }, square, photo));
    expect(new Set(shares.map((share) => JSON.stringify(share))).size).toBe(1);
    // The picture's natural pixels (2048 px or a 4096 px retina file) change nothing either: only their ratio counts.
    expect(clientToShare({ x: 95, y: 175 }, square, { width: 4096, height: 3072 })).toEqual(clientToShare({ x: 95, y: 175 }, square, photo));
  });

  it('a rotated element: the point is turned back about the centre', () => {
    // A 300 × 200 element turned 90°: its outline is 200 wide, 300 high, centred at (120, 250).
    const frame = { rect: { left: 20, top: 100, width: 200, height: 300 }, layout: { width: 300, height: 200 }, rotationDeg: 90 };
    // The element's own top-left corner (0, 0) is drawn at the outline's top-right after a clockwise quarter turn.
    const corner = localPoint({ x: 220, y: 100 }, frame);
    expect(corner.x).toBeCloseTo(0, 6);
    expect(corner.y).toBeCloseTo(0, 6);
    const share = clientToShare({ x: 120, y: 250 }, frame, { width: 300, height: 200 }, 'fill');
    expect(share.x).toBeCloseTo(0.5, 6);
    expect(share.y).toBeCloseTo(0.5, 6);
  });

  it('a scaled element (a pinch-zoomed parent): the outline is larger than the layout, the share is the same', () => {
    const zoomed = { rect: { left: 0, top: 0, width: 600, height: 600 }, layout: { width: 300, height: 300 } };
    expect(clientToShare({ x: 300, y: 300 }, zoomed, photo)).toEqual({ x: 0.5, y: 0.5 });
  });
});

describe('rectBetween, presetRect, nudgeRect', () => {
  it('any drag direction gives the same rect, rounded to four places', () => {
    expect(rectBetween({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.1 })).toEqual({ x: 0.2, y: 0.1, w: 0.4, h: 0.6 });
    expect(rectBetween({ x: 0.123456, y: 0.1 }, { x: 0.5, y: 0.5 })).toEqual({ x: 0.1235, y: 0.1, w: 0.3765, h: 0.4 });
  });
  it('a tap or a line is no mark, not a refusal from the server', () => {
    expect(rectBetween({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 })).toBeNull();
    expect(rectBetween({ x: 0.5, y: 0.1 }, { x: 0.5 + MARK_MIN_SHARE / 2, y: 0.9 })).toBeNull();
  });
  it('the nine cells cover the picture', () => {
    expect(presetRect(0)).toEqual({ x: 0, y: 0, w: 0.3333, h: 0.3333 });
    expect(presetRect(4)).toEqual({ x: 0.3333, y: 0.3333, w: 0.3333, h: 0.3333 });
    expect(presetRect(8)).toEqual({ x: 0.6667, y: 0.6667, w: 0.3333, h: 0.3333 });
    expect(presetRect(42)).toEqual(presetRect(8));
  });
  it('arrows move inside the picture; with shift they resize, never under the minimum', () => {
    const rect = { x: 0.3333, y: 0.3333, w: 0.3333, h: 0.3333 };
    expect(nudgeRect(rect, 'ArrowRight')).toEqual({ x: 0.3833, y: 0.3333, w: 0.3333, h: 0.3333 });
    expect(nudgeRect({ ...rect, x: 0.66 }, 'ArrowRight')).toEqual({ x: 0.6667, y: 0.3333, w: 0.3333, h: 0.3333 });
    expect(nudgeRect({ ...rect, y: 0 }, 'ArrowUp')).toEqual({ ...rect, y: 0 });
    expect(nudgeRect(rect, 'ArrowDown', { resize: true })).toEqual({ ...rect, h: 0.3833 });
    expect(nudgeRect({ x: 0, y: 0, w: 0.02, h: 0.02 }, 'ArrowLeft', { resize: true })).toEqual({ x: 0, y: 0, w: MARK_MIN_SHARE, h: 0.02 });
    expect(nudgeRect(rect, 'Enter')).toBeNull();
  });
  it('rectOnElement draws the shares over the letterboxed picture, as percentages of the element', () => {
    const box = contentBox({ width: 300, height: 300 }, { width: 2048, height: 1536 });
    expect(rectOnElement({ x: 0, y: 0, w: 1, h: 1 }, box, { width: 300, height: 300 })).toEqual({ left: '0%', top: '12.5%', width: '100%', height: '75%' });
  });
});

describe('rotationOf', () => {
  it('reads the turn of a computed transform', () => {
    expect(rotationOf('none')).toBe(0);
    expect(rotationOf(undefined)).toBe(0);
    expect(rotationOf('matrix(1, 0, 0, 1, 0, 0)')).toBe(0);
    expect(rotationOf('matrix(0, 1, -1, 0, 0, 0)')).toBe(90);
    expect(rotationOf('matrix(2, 0, 0, 2, 0, 0)')).toBe(0);
    expect(rotationOf('matrix3d(0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)')).toBe(-90);
    expect(rotationOf('garbage')).toBe(0);
  });
});
