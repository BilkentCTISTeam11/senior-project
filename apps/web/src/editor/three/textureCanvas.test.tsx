// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type * as Three from 'three';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CABINET_MATERIALS, CEILING_MATERIALS, FLOOR_MATERIALS, WALL_MATERIALS } from '../materials';
import { cabinetGrainMap, caneMap, flutedNormalMap } from './cabinetMaterials';
import { SkylightSkyCard } from './skylight/SkylightSkyCard';
import { surfaceMaps } from './surfaceTextures';

/**
 * A 2D canvas in GPU memory is empty after the browser's GPU process has died, and with it every texture that is uploaded from it again.
 * So the canvas of a texture has to be one that the browser keeps in main memory (`willReadFrequently`).
 */
const textures = vi.hoisted(() => [] as unknown[]);
vi.mock('three', async (original) => {
  const three = await original<typeof Three>();
  return {
    ...three,
    CanvasTexture: class extends three.CanvasTexture {
      constructor(canvas: HTMLCanvasElement) {
        super(canvas);
        textures.push(this);
      }
    },
  };
});
vi.mock('@react-three/fiber', async (original) => ({ ...(await original<object>()), useFrame: () => undefined }));

const inMainMemory = new WeakMap<HTMLCanvasElement, boolean>();
beforeEach(() => {
  textures.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, _type: string, options?: CanvasRenderingContext2DSettings) {
    // The browser reads the options of the first call only.
    if (!inMainMemory.has(this)) inMainMemory.set(this, options?.willReadFrequently === true);
    const gradient = { addColorStop() {} };
    const known: Record<string, unknown> = {
      createRadialGradient: () => gradient, createLinearGradient: () => gradient,
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    };
    return new Proxy(known, { get: (target, key: string) => (key in target ? target[key] : () => undefined), set: () => true }) as never;
  });
});
afterEach(() => vi.restoreAllMocks());

/** Paints with `make` and says for each canvas texture it made whether its canvas survives a GPU loss. */
const survives = (make: () => unknown) => {
  make();
  return textures.map((texture) => inMainMemory.get((texture as Three.CanvasTexture).image as HTMLCanvasElement));
};

describe('the canvas of a texture outlives the GPU process', () => {
  it('floors, walls and ceilings: colour and relief, every kind of surface', () => {
    const byKind = new Map([...FLOOR_MATERIALS, ...WALL_MATERIALS, ...CEILING_MATERIALS].map((def) => [def.surface.kind, def.key]));
    expect(survives(() => [...byKind.values()].forEach(surfaceMaps))).toEqual(Array(byKind.size * 2).fill(true));
  });

  it('cabinets: wood grain, flutes and cane', () => {
    const wood = Object.entries(CABINET_MATERIALS).find(([, def]) => def.grain)!;
    expect(survives(() => [cabinetGrainMap(...wood), flutedNormalMap(0.04), caneMap(wood[1])])).toEqual([true, true, true]);
  });

  it('the sky above a skylight', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // three's elements in a DOM tree
    const root = createRoot(document.createElement('div'));
    const room = { floorPolygon: rectangularRoomPolygon(5, 4), ceilingHeight: 2.7 };
    await act(async () => root.render(<SkylightSkyCard openings={1} exposure={null} room={room} lighting={emptyScene('r').lighting} />));
    expect(survives(() => undefined)).toEqual([true]);
    await act(async () => root.unmount());
  });

  it('no other file makes a canvas texture without the shared helper', () => {
    const src = join(import.meta.dirname, '../..');
    const count = (text: string, part: string) => text.split(part).length - 1;
    const without = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.tsx?$/.test(path) && !/\.(test|spec)\.tsx?$/.test(path))
      .filter((path) => {
        const text = readFileSync(join(src, path), 'utf8');
        return count(text, 'new CanvasTexture(') > count(text, 'textureContext(');
      })
      .map((path) => path.split(sep).join('/'));
    // proxyTexture.ts follows on its own; take it out of this list then.
    expect(without).toEqual(['editor/three/proxyTexture.ts']);
  });
});
