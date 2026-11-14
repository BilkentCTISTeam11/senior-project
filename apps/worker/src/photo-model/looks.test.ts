import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE as SIZE } from '@keyif/scene-engine/blueprint';
import { computeBounds, readGlb } from '../glb.js';
import { buildPhotoModel } from './build.js';
import { closeupArgument, closeupFrame, closeupPixel, normaliseShift, NO_SHIFT, parseCloseups, type Closeup } from './closeups.js';
import { closeupsOfLooks, composeLook, composeLooks, cropRect, cropSource, parseLooks } from './looks.js';
import { prepareProduct } from './prepare.js';
import { VIEW_NAMES } from './render.js';

/** The owner's wardrobe: 2064 x 574 x 2160 mm. */
const WARDROBE = { width: 2.064, depth: 0.574, height: 2.16 };
const band: Closeup = { id: 'band', view: 'front', x: { min: 0, max: 344 }, y: { min: 780, max: 1000 } };
const PLAIN = { colour: 'stated', frontPhoto: false, swatch: true, render: null } as const;
/** One dark block that neither fills the box nor stands on the floor: normalising moves it sideways and down. */
const OFF_CENTRE = {
  ...BLUEPRINT_EXAMPLE_DRAFT,
  boxes: [{ ...BLUEPRINT_EXAMPLE_DRAFT.boxes[0], id: 'block', role: 'body', min: { x: 200, y: 100, z: 0 }, max: { x: 1000, y: 600, z: 600 } }],
  fronts: [],
};

describe('OC-01c close-up list', () => {
  it('accepts regions inside the declared box', () => {
    expect(parseCloseups([band, { ...band, id: 'top-right_2', x: { min: 1720, max: 2064 }, y: { min: 2000, max: 2160 } }], WARDROBE)).toHaveLength(2);
    expect(parseCloseups([], WARDROBE)).toEqual([]);
  });

  it('refuses anything else, with the reason', () => {
    const bad = (value: unknown) => () => parseCloseups(value, WARDROBE);
    expect(bad({ band })).toThrow(/Invalid close-ups/);
    expect(bad(Array.from({ length: 9 }, (_, i) => ({ ...band, id: `r${i}` })))).toThrow(/Invalid close-ups/);
    expect(bad([{ ...band, id: 'Band' }])).toThrow(/id/);
    expect(bad([{ ...band, id: '' }])).toThrow(/id/);
    expect(bad([{ ...band, id: 'a'.repeat(25) }])).toThrow(/id/);
    expect(bad([{ ...band, id: 'a/b' }])).toThrow(/id/);
    expect(bad([band, band])).toThrow(/"band" is used twice/);
    expect(bad([{ ...band, view: 'top' }])).toThrow(/view/);
    // Seen from the left, x runs over the depth: 344 mm is more than the 574 mm deep box allows only past 574.
    expect(bad([{ ...band, view: 'left', x: { min: 300, max: 700 } }])).toThrow(/x 300\.\.700 mm leaves the declared box \(0\.\.574 mm\)/);
    expect(bad([{ ...band, part: 'doors' }])).toThrow(/Invalid close-ups/);
    expect(bad([{ ...band, x: { min: 0, max: 344, mid: 100 } }])).toThrow(/Invalid close-ups/);
    expect(bad([{ ...band, x: { min: '0', max: 344 } }])).toThrow(/x\.min/);
    // Outside the box on either side, in either direction.
    expect(bad([{ ...band, x: { min: -5, max: 344 } }])).toThrow(/"band": x -5\.\.344 mm leaves the declared box \(0\.\.2064 mm\)/);
    expect(bad([{ ...band, x: { min: 1800, max: 2070 } }])).toThrow(/leaves the declared box/);
    expect(bad([{ ...band, y: { min: 2000, max: 2161 } }])).toThrow(/y 2000\.\.2161 mm leaves the declared box \(0\.\.2160 mm\)/);
    // Too small, and inside out.
    expect(bad([{ ...band, y: { min: 800, max: 819 } }])).toThrow(/y spans 19 mm; at least 20 mm/);
    expect(bad([{ ...band, x: { min: 344, max: 0 } }])).toThrow(/at least 20 mm/);
  });
});

describe('OC-01c close-up framing', () => {
  it('frames the region with a tenth of it on every side, 640 px on the long side', () => {
    const frame = closeupFrame(band, WARDROBE);
    expect([frame.widthPx, frame.heightPx]).toEqual([640, 409]);
    // 344 mm and its two margins.
    expect(frame.orthoScale).toBeCloseTo(0.4128, 9);
    // The door's centre is 172 mm from the left face of a 2064 mm box, and the band's 890 mm above the floor.
    expect(frame.centre[0]).toBeCloseTo(0.172 - 1.032, 9);
    expect(frame.centre[1]).toBeCloseTo(0.89, 9);
    expect(frame.shown.x.min).toBeCloseTo(-34.4, 6);
    expect(frame.shown.x.max).toBeCloseTo(378.4, 6);
    // 220 mm and its margins is 264 mm; 409 whole pixels show 263.8 mm of it.
    expect(frame.shown.y.max - frame.shown.y.min).toBeCloseTo((412.8 * 409) / 640, 6);
    expect((frame.shown.y.min + frame.shown.y.max) / 2).toBeCloseTo(890, 9);
    // The grip of the stored model (x 238..292, y 826..914) lands where the render shows it.
    const [left, top] = closeupPixel(frame, 238, 914);
    const [right, bottom] = closeupPixel(frame, 292, 826);
    expect([left, top, right, bottom].map(Math.round)).toEqual([422, 167, 506, 304]);
    expect(closeupPixel(frame, frame.shown.x.min, frame.shown.y.max)).toEqual([0, 0]);
  });

  it('keeps the long side at 640 px for a tall region too', () => {
    const frame = closeupFrame({ view: 'front', x: { min: 932, max: 1132 }, y: { min: 950, max: 1250 } }, WARDROBE);
    expect([frame.widthPx, frame.heightPx]).toEqual([427, 640]);
    expect(frame.orthoScale).toBeCloseTo(0.36, 9);
    expect(frame.centre[0]).toBeCloseTo(0, 9);
    expect(frame.centre[1]).toBeCloseTo(1.1, 9);
  });

  it('gives a thin region more of its surroundings instead of a strip a few pixels high', () => {
    const frame = closeupFrame({ view: 'front', x: { min: 0, max: 344 }, y: { min: 810, max: 830 } }, WARDROBE);
    expect([frame.widthPx, frame.heightPx]).toEqual([640, 160]);
    expect(frame.orthoScale).toBeCloseTo(0.4128, 9);
    // A quarter of the long side, still centred on the region.
    expect(frame.shown.y.max - frame.shown.y.min).toBeCloseTo(103.2, 6);
    expect((frame.shown.y.min + frame.shown.y.max) / 2).toBeCloseTo(820, 9);
  });

  it('subtracts what normalising the model moved it by', () => {
    // Handles stand 25 mm proud of the front: the bounds are centred 12.5 mm in front of the box. A front view does not care.
    const handles = normaliseShift({ min: [-1.032, 0, -0.287], max: [1.032, 2.16, 0.312] });
    expect(handles[0]).toBe(0);
    expect(handles[1]).toBe(0);
    expect(handles[2]).toBeCloseTo(0.0125, 9);
    expect(closeupFrame(band, WARDROBE, handles).centre).toEqual(closeupFrame(band, WARDROBE).centre);
    // A model that leans out to the left and floats: the camera follows it.
    const shift = normaliseShift({ min: [-1.132, 0.05, -0.287], max: [1.032, 2.16, 0.287] });
    expect(shift[0]).toBeCloseTo(-0.05, 9);
    expect(shift[1]).toBeCloseTo(0.05, 9);
    const moved = closeupFrame(band, WARDROBE, shift);
    expect(moved.centre[0]).toBeCloseTo(0.172 - 1.032 + 0.05, 9);
    expect(moved.centre[1]).toBeCloseTo(0.89 - 0.05, 9);
    // What the image shows is still said in the draft's own millimetres.
    expect(moved.shown).toEqual(closeupFrame(band, WARDROBE).shown);
    expect(normaliseShift({ min: [-1, 0, -0.3], max: [1, 2, 0.3] })).toBe(NO_SHIFT);
    expect(normaliseShift({ min: [-1, 0.0000004, -0.3], max: [1, 2, 0.3] })).toBe(NO_SHIFT);
  });

  it('predicts the shift that normalising really applies to a built model', async () => {
    for (const draft of [BLUEPRINT_EXAMPLE_DRAFT, OFF_CENTRE]) {
      const out = await buildPhotoModel(draft, SIZE, [], PLAIN);
      const shift = normaliseShift(out.report.bounds!);
      const stored = computeBounds(await readGlb(out.glb!));
      for (const axis of [0, 1, 2]) {
        expect(stored.min[axis]).toBeCloseTo(out.report.bounds!.min[axis]! - shift[axis]!, 5);
        expect(stored.max[axis]).toBeCloseTo(out.report.bounds!.max[axis]! - shift[axis]!, 5);
      }
    }
    const moved = normaliseShift((await buildPhotoModel(OFF_CENTRE, SIZE, [], PLAIN)).report.bounds!);
    // The block spans x 200..1000 of 1500 and starts 100 mm above the floor.
    expect(moved[0]).toBeCloseTo(-0.15, 5);
    expect(moved[1]).toBeCloseTo(0.1, 5);
  });

  it('frames a close-up of the left side across the depth and one of the back from the right face, following the shift', () => {
    const side = closeupFrame({ view: 'left', x: { min: 100, max: 300 }, y: { min: 500, max: 700 } }, WARDROBE);
    // 200 mm from the back of a 574 mm deep box is 87 mm behind its middle: Blender +Y, so +0.087 seen from the left.
    expect(side.view).toBe('left');
    expect(side.centre[0]).toBeCloseTo(0.087, 9);
    expect(side.centre[1]).toBeCloseTo(0.6, 9);
    expect(side.shown.x.min + side.shown.x.max).toBeCloseTo(400, 9);
    const back = closeupFrame({ view: 'back', x: { min: 0, max: 344 }, y: { min: 780, max: 1000 } }, WARDROBE);
    // 172 mm from the right face is 860 mm right of the middle: Blender +X.
    expect(back.centre[0]).toBeCloseTo(0.86, 9);
    expect(back.orthoScale).toBeCloseTo(closeupFrame(band, WARDROBE).orthoScale, 9);
    // The side view follows the shift along Z, the back view the one along X, with their own signs.
    const shift = [0.02, 0.01, 0.03] as const;
    expect(closeupFrame({ view: 'left', x: { min: 100, max: 300 }, y: { min: 500, max: 700 } }, WARDROBE, shift).centre[0]).toBeCloseTo(0.087 + 0.03, 9);
    expect(closeupFrame({ view: 'back', x: { min: 0, max: 344 }, y: { min: 780, max: 1000 } }, WARDROBE, shift).centre[0]).toBeCloseTo(0.86 - 0.02, 9);
    // Blender is told the view only when it is not the front.
    expect(closeupArgument([side, back])).toBe('0.087000,0.600000,0.240000,640,640,left;0.860000,0.890000,0.412800,640,409,back');
  });

  it('hands the cameras to Blender as plain numbers', () => {
    const frames = [closeupFrame(band, WARDROBE), closeupFrame({ view: 'front', x: { min: 932, max: 1132 }, y: { min: 950, max: 1250 } }, WARDROBE)];
    expect(closeupArgument(frames)).toBe('-0.860000,0.890000,0.412800,640,409;0.000000,1.100000,0.360000,427,640');
    expect(closeupArgument([])).toBe('');
  });
});

describe('OC-01c looks', () => {
  const look = {
    id: 'band',
    what: 'The routed band with its grip',
    photo: 0,
    rect: { left: 0.25, top: 0.1, right: 0.75, bottom: 0.9 },
    region: { view: 'front', x: { min: 0, max: 344 }, y: { min: 780, max: 1000 } },
  };

  it('reads a looks file and refuses a broken one', () => {
    const looks = parseLooks([look, { ...look, id: 'handle', photo: 1 }], WARDROBE, 2);
    expect(looks).toHaveLength(2);
    expect(closeupsOfLooks(looks)).toEqual([
      { id: 'band', view: 'front', x: { min: 0, max: 344 }, y: { min: 780, max: 1000 } },
      { id: 'handle', view: 'front', x: { min: 0, max: 344 }, y: { min: 780, max: 1000 } },
    ]);
    // What `closeupsOfLooks` gives is a valid `--closeups` list.
    expect(parseCloseups(closeupsOfLooks(looks), WARDROBE)).toHaveLength(2);
    const bad = (value: unknown, photos = 2) => () => parseLooks(value, WARDROBE, photos);
    expect(bad(Array.from({ length: 9 }, (_, i) => ({ ...look, id: `l${i}` })))).toThrow(/Invalid looks/);
    expect(bad([look, look])).toThrow(/"band" is used twice/);
    expect(bad([{ ...look, photo: 2 }])).toThrow(/photo 2 does not exist \(2 prepared photos\)/);
    expect(bad([{ ...look, photo: 0.5 }])).toThrow(/photo/);
    expect(bad([{ ...look, what: '  ' }])).toThrow(/what/);
    expect(bad([{ ...look, rect: { ...look.rect, right: 1.2 } }])).toThrow(/rect\.right/);
    expect(bad([{ ...look, rect: { ...look.rect, right: 0.2 } }])).toThrow(/rect is empty or inside out/);
    expect(bad([{ ...look, region: { ...look.region, y: { min: 2100, max: 2200 } } }])).toThrow(/region y 2100\.\.2200 mm leaves the declared box/);
    expect(bad([{ ...look, note: 'x' }])).toThrow(/Invalid looks/);
  });

  it('pads the photo rectangle by 15 % of itself and keeps it inside the photo', () => {
    // 0.25..0.75 of 960 is 240..720; 15 % of its 480 px is 72 on each side. Likewise 0.1..0.9 of 1280 with 153.6.
    expect(cropRect(look.rect, 960, 1280)).toEqual({ left: 168, top: 0, width: 624, height: 1280 });
    expect(cropRect({ left: 0.4, top: 0.4, right: 0.6, bottom: 0.5 }, 1000, 1000)).toEqual({ left: 370, top: 385, width: 260, height: 130 });
    // At a corner the padding is cut off, not moved to the other side.
    expect(cropRect({ left: 0, top: 0, right: 0.2, bottom: 0.2 }, 1000, 500)).toEqual({ left: 0, top: 0, width: 230, height: 115 });
    expect(cropRect({ left: 0.9, top: 0.9, right: 1, bottom: 1 }, 1000, 500)).toEqual({ left: 885, top: 442, width: 115, height: 58 });
    // Never empty and never outside, whatever the rectangle.
    expect(cropRect({ left: 1, top: 1, right: 1, bottom: 1 }, 10, 10)).toEqual({ left: 9, top: 9, width: 1, height: 1 });
    expect(cropRect({ left: 0, top: 0, right: 1, bottom: 1 }, 7, 3, 0)).toEqual({ left: 0, top: 0, width: 7, height: 3 });
  });

  it('cuts from the original when there is one that can be read, else from the prepared copy', () => {
    const present = (name: string) => ['01.jpg', 'big.PNG', 'photo.heic', 'notes.txt'].includes(name);
    expect(cropSource({ file: '00.jpg', source: '01.jpg' }, present)).toEqual({ from: 'original', name: '01.jpg' });
    expect(cropSource({ file: '01.jpg', source: 'big.PNG' }, present)).toEqual({ from: 'original', name: 'big.PNG' });
    // Gone since it was prepared.
    expect(cropSource({ file: '02.jpg', source: '03.jpg' }, present)).toEqual({ from: 'prepared', name: '02.jpg' });
    // A HEIC original was converted by `prepare`; a video frame has no original at all.
    expect(cropSource({ file: '03.jpg', source: 'photo.heic' }, present)).toEqual({ from: 'prepared', name: '03.jpg' });
    expect(cropSource({ file: '04.jpg', source: 'video@12.0s' }, () => true)).toEqual({ from: 'prepared', name: '04.jpg' });
    // A source is a file name in photos/, never a path.
    for (const source of ['../spec.jpg', 'a/b.jpg', '/etc/x.jpg', '.hidden.jpg', '', 'notes.txt']) {
      expect(cropSource({ file: '05.jpg', source }, () => true)).toEqual({ from: 'prepared', name: '05.jpg' });
    }
  });

  it('puts the photo crop on the left and the render on the right, 1024 x 512', async () => {
    const flat = (colour: string, width: number, height: number) => sharp({ create: { width, height, channels: 3, background: colour } }).png().toBuffer();
    const jpeg = await composeLook(await flat('#c02020', 300, 300), await flat('#2020c0', 640, 320));
    const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1024, 512]);
    const pixel = (x: number, y: number) => [...data.subarray((y * 1024 + x) * 3, (y * 1024 + x) * 3 + 3)];
    const near = (actual: number[], wanted: number[]) => wanted.forEach((value, c) => expect(Math.abs(actual[c]! - value)).toBeLessThan(12));
    near(pixel(256, 256), [0xc0, 0x20, 0x20]);
    near(pixel(768, 256), [0x20, 0x20, 0xc0]);
    // The wide render is letterboxed on the neutral ground; the divider is dark.
    near(pixel(768, 40), [0x8a, 0x8a, 0x8a]);
    near(pixel(512, 256), [0x1c, 0x1c, 0x1c]);
  });

  describe('on a product folder', () => {
    let dir = '';
    const renders = () => join(dir, 'renders');
    const out = () => join(dir, 'out');
    /** A grey photo, 900 x 1200, with a red square at x 50..60 %, y 25..32.5 %. */
    const marked = () =>
      sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"><rect width="900" height="1200" fill="#707070"/><rect x="450" y="300" width="90" height="90" fill="#d01010"/></svg>'))
        .jpeg({ quality: 95 })
        .toBuffer();
    const square = { ...look, id: 'square', rect: { left: 0.5, top: 0.25, right: 0.6, bottom: 0.325 } };

    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), 'photo-model-looks-'));
      await mkdir(join(dir, 'photos'));
      await mkdir(renders());
      await writeFile(join(dir, 'spec.json'), JSON.stringify({ name: 'Test', category: 'gardirop', ...WARDROBE }));
      const upright = await marked();
      await writeFile(join(dir, 'photos', 'a.jpg'), upright);
      // The same picture stored on its side, as a phone does: the pixels are turned and a tag says how to turn them back.
      await writeFile(join(dir, 'photos', 'b.jpg'), await sharp(await sharp(upright).rotate(270).toBuffer()).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer());
      // Prepared copies are a third of the size: the original has the pixels.
      await prepareProduct(dir, { maxEdge: 400, max: 12 });
      for (const [i, view] of VIEW_NAMES.entries()) {
        await writeFile(join(renders(), `${view}.png`), await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 40 * i, g: 200, b: 40 } } }).png().toBuffer());
      }
      for (const id of ['square', 'turned']) {
        await writeFile(join(renders(), `closeup-${id}.png`), await sharp({ create: { width: 640, height: 480, channels: 3, background: '#2020c0' } }).png().toBuffer());
      }
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    const leftHalfCentre = async (file: string) => {
      const { data } = await sharp(await readFile(join(out(), file))).raw().toBuffer({ resolveWithObject: true });
      return [...data.subarray((256 * 1024 + 256) * 3, (256 * 1024 + 256) * 3 + 3)];
    };
    const red = (pixel: number[]) => {
      expect(pixel[0]).toBeGreaterThan(170);
      expect(pixel[1]).toBeLessThan(60);
    };

    it('composes every look from the upright original and writes the sheet of the six renders', async () => {
      await writeFile(join(dir, 'looks.json'), JSON.stringify([square, { ...square, id: 'turned', photo: 1 }]));
      const result = await composeLooks(dir, renders(), out(), WARDROBE);
      // 0.5..0.6 of 900 px and its padding: 436..554. The original is used, not the 300 px wide prepared copy.
      expect(result.looks[0]).toMatchObject({ id: 'square', what: look.what, file: 'look-square.jpg', source: 'original', sourceFile: 'a.jpg', of: { width: 900, height: 1200 }, width: 1024, height: 512 });
      expect(result.looks[0]!.crop).toEqual({ left: 436, top: 286, width: 118, height: 118 });
      // The photo stored on its side is cut as it looks upright: the same rectangle shows the same square.
      expect(result.looks[1]).toMatchObject({ id: 'turned', source: 'original', sourceFile: 'b.jpg', of: { width: 900, height: 1200 } });
      red(await leftHalfCentre('look-square.jpg'));
      red(await leftHalfCentre('look-turned.jpg'));
      expect(result.sheet).toMatchObject({ file: 'sheet-renders.jpg', width: 1536, height: 1024 });
      const sheet = await sharp(await readFile(join(out(), 'sheet-renders.jpg'))).raw().toBuffer({ resolveWithObject: true });
      // Three by two in the order of VIEW_NAMES: the red channel was 40 x the view's index.
      for (const [i] of VIEW_NAMES.entries()) {
        const x = (i % 3) * 512 + 256;
        const y = Math.floor(i / 3) * 512 + 256;
        expect(Math.abs(sheet.data[(y * 1536 + x) * 3]! - 40 * i)).toBeLessThan(10);
      }
    });

    it('falls back to the prepared copy when the original is gone, and says so', async () => {
      await writeFile(join(dir, 'looks.json'), JSON.stringify([square]));
      await unlink(join(dir, 'photos', 'a.jpg'));
      const result = await composeLooks(dir, renders(), out(), WARDROBE);
      expect(result.looks[0]).toMatchObject({ source: 'prepared', sourceFile: '00.jpg', of: { width: 300, height: 400 } });
      red(await leftHalfCentre('look-square.jpg'));
    });

    it('writes nothing when a close-up render is missing', async () => {
      await writeFile(join(dir, 'looks.json'), JSON.stringify([{ ...square, id: 'absent' }]));
      await expect(composeLooks(dir, renders(), join(dir, 'never'), WARDROBE)).rejects.toThrow(/No close-up render for the look "absent"/);
      await expect(readFile(join(dir, 'never', 'sheet-renders.jpg'))).rejects.toThrow();
    });
  });
});

/**
 * Needs Blender on PATH:
 *   KEYIF_BLENDER_IT=1 pnpm --filter @keyif/worker exec vitest run src/photo-model/looks.test.ts
 */
describe.skipIf(process.env.KEYIF_BLENDER_IT !== '1')('OC-01c Blender close-ups', () => {
  const tmpRoot = join(tmpdir(), 'keyif-photo-model-test');

  it('shows the region that was asked for, also on a model that normalising moved', async () => {
    // The block is x 200..1000, y 100..600 in the draft. Normalised, it is centred and on the floor: 150 mm to the
    // right of and 100 mm below where the draft has it. A close-up of exactly its front must still frame it.
    const region: Closeup = { id: 'block', view: 'front', x: { min: 200, max: 1000 }, y: { min: 100, max: 600 } };
    const photo = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#808080' } }).jpeg().toBuffer();
    const out = await buildPhotoModel(OFF_CENTRE, SIZE, [photo], { ...PLAIN, render: { tmpRoot, sizePx: 128, samples: 4, closeups: [region] } });
    expect(out.report.closeups).toMatchObject([{ id: 'block', widthPx: 640, heightPx: 400 }]);
    const { data, info } = await sharp(out.closeups.block!).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([640, 400]);
    // The block is dark (#3a3836) on the light backdrop: its outline in the image.
    let left = info.width, right = -1, top = info.height, bottom = -1;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        if (data[y * info.width + x]! >= 110) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    // The region and a tenth of it on every side: the block's edges are a twelfth of the image from its border.
    const frame = closeupFrame(region, SIZE, normaliseShift(out.report.bounds!));
    const [wantLeft, wantTop] = closeupPixel(frame, 200, 600);
    const [wantRight, wantBottom] = closeupPixel(frame, 1000, 100);
    expect(wantLeft).toBeCloseTo(640 / 12, 6);
    expect(wantBottom).toBeCloseTo((400 * 11) / 12, 6);
    expect(Math.abs(left - wantLeft)).toBeLessThanOrEqual(2);
    expect(Math.abs(right + 1 - wantRight)).toBeLessThanOrEqual(2);
    expect(Math.abs(top - wantTop)).toBeLessThanOrEqual(2);
    expect(Math.abs(bottom + 1 - wantBottom)).toBeLessThanOrEqual(2);
  }, 300_000);
});
