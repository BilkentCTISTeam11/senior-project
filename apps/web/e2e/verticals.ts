import { expect, type Page } from '@playwright/test';
import { Vector3 } from 'three';
import { cameraFromSaved } from '../src/editor/three/lensMath';

// Are the verticals of a picture (PNG or JPEG) straight? Measured on the jamb of a door in the wall z = 0 (v1-7a, PRO-V1-7b).

/** Where the left door jamb is in the picture: the strongest vertical-ish edge near its projected line, one x per row, in pixels. */
export async function jamb(page: Page, picture: Buffer, camera: Parameters<typeof cameraFromSaved>[0], offset: number): Promise<number[]> {
  const size = await page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:application/octet-stream;base64,${data}`)).blob());
    const canvas = Object.assign(window.document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    (window as unknown as { __picture: ImageData }).__picture = context.getImageData(0, 0, image.width, image.height);
    return { width: image.width, height: image.height };
  }, picture.toString('base64'));
  const lens = cameraFromSaved({ ...camera, aspect: size.width / size.height });
  const at = (y: number) => {
    const p = new Vector3(offset, y, 0).project(lens);
    return { x: ((p.x + 1) / 2) * size.width, y: ((1 - p.y) / 2) * size.height };
  };
  const rows = Array.from({ length: 25 }, (_, i) => at(0.25 + (i / 24) * 1.6)).filter((p) => p.y > 4 && p.y < size.height - 4 && p.x > 30 && p.x < size.width - 30);
  expect(rows.length).toBeGreaterThan(12);
  return page.evaluate((points) => {
    const { data, width } = (window as unknown as { __picture: ImageData }).__picture;
    const luma = (x: number, y: number) => {
      let sum = 0;
      for (const dy of [-1, 0, 1]) {
        const i = ((y + dy) * width + x) * 4;
        sum += data[i]! * 0.3 + data[i + 1]! * 0.6 + data[i + 2]! * 0.1;
      }
      return sum / 3;
    };
    const edge = (x: number, y: number) => Math.abs(luma(x + 1, y) - luma(x - 1, y));
    const strongest = (centre: number, y: number, reach: number) => {
      let best = Math.round(centre);
      for (let x = Math.round(centre) - reach; x <= Math.round(centre) + reach; x++) if (edge(x, y) > edge(best, y)) best = x;
      let sum = 0;
      let weight = 0;
      for (let x = best - 2; x <= best + 2; x++) {
        sum += edge(x, y) * x;
        weight += edge(x, y);
      }
      return sum / weight;
    };
    // The middle row finds which edge of the frame is the strongest; the others look close to the same edge, along the projected line.
    const middle = points[Math.floor(points.length / 2)]!;
    const offset = strongest(middle.x, Math.round(middle.y), 20) - middle.x;
    return points.map((p) => strongest(p.x + offset, Math.round(p.y), 5));
  }, rows);
}
export const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
/** How far the edge leans over its length, in pixels: the mean of its top third against its bottom third (one row carries pixel noise). */
export const lean = (xs: number[]) => {
  const third = Math.floor(xs.length / 3);
  const mean = (part: number[]) => part.reduce((sum, x) => sum + x, 0) / part.length;
  return Math.abs(mean(xs.slice(0, third)) - mean(xs.slice(-third)));
};
