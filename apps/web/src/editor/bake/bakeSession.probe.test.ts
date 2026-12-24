import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PlaneGeometry, Scene } from 'three';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { bakeDenoiseFault, type BakeAtlasTextures, type BakeTracerApi, type TracerFault } from '../render/renderTracerTypes';
import type { EncodedLightmap } from './atlasRasterizer';
import type { BakeManifestV2, BakeProbeRecord, DesignBakeRecord } from './bake.api';
import {
  LOSSLESS_UPLOAD_LIMIT_BYTES,
  encodeShellForUpload,
  probeDenoiseTimeoutMs,
  runClientBake,
  type BakeSessionDeps,
} from './bakeSession';
import { DEFAULT_PROBE_ENCODING, encodeProbeByte, probeFaceOrigin } from './probeCodec';
import { isUsableProbeRecord } from './probeDecode';
import type * as ProbeCaptureModule from './probeCapture';

/** Review finding 5: the block encode / write can be made to throw (pass-through otherwise). */
const capture = vi.hoisted(() => ({ fail: null as null | { fn: 'encode' | 'write'; call: number }, calls: { encode: 0, write: 0 } }));
vi.mock('./probeCapture', async (importOriginal) => {
  const actual = await importOriginal<typeof ProbeCaptureModule>();
  return {
    ...actual,
    encodeProbeBlock: (...args: Parameters<typeof actual.encodeProbeBlock>) => {
      if (capture.fail?.fn === 'encode' && capture.fail.call === capture.calls.encode++) throw new Error('probe encode failed');
      return actual.encodeProbeBlock(...args);
    },
    writeProbeBlock: (...args: Parameters<typeof actual.writeProbeBlock>) => {
      if (capture.fail?.fn === 'write' && capture.fail.call === capture.calls.write++) throw new Error('probe write failed');
      return actual.writeProbeBlock(...args);
    },
  };
});

/**
 * S7-07b part 2: the probe pass inside `runClientBake`, with a GPU-free tracer that knows its output size (atlas or view)
 * and returns a constant radiance per atlas pass and per probe face.
 */

const webp = (chunk: 'VP8L' | 'VP8 ', padBytes = 0) =>
  new Blob([new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80, ...[...chunk].map((c) => c.charCodeAt(0))]), new Uint8Array(padBytes)], {
    type: 'image/webp',
  });

const room = (): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  floorPolygon: [
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
  ],
});

const sceneDoc = (lit: boolean): SceneDocument => ({
  schemaVersion: 1,
  roomId: 'r1',
  floor: { key: 'oak-warm' },
  defaultWall: { key: 'white-warm' },
  walls: [],
  openings: [],
  lighting: {
    preset: 'DAYLIGHT',
    fixtureItemId: null,
    exterior: { azimuth: 140, elevation: 45, intensity: 1, mode: 'SUN' },
    fixtures: lit ? [{ itemId: 'lamp-1', on: true, intensity: 1 }] : [],
  },
  items: lit
    ? [{ id: 'lamp-1', productId: 'prod-lamp', variantId: null, assetVersion: 1, anchor: 'CEILING', origin: 'MANUAL', position: { x: 2.5, y: 2.6, z: 2 }, rotationY: 0 }]
    : [],
});

const products = { 'prod-lamp': { id: 'prod-lamp', fixtureType: 'SPOT', width: 0.2, depth: 0.2, height: 0.1 } as never };

/** A 5 × 4 m floor and a wall: the floor alone is 420 × 336 texels at 84 tpm, so the plan is 512 or 1024 with a block. */
function liveScene(): Scene {
  const scene = new Scene();
  const wall = new Mesh(new BoxGeometry(5, 2.7, 0.2), new MeshStandardMaterial({ color: 0xdddddd }));
  wall.name = 'wall-0';
  scene.add(wall);
  const floor = new Mesh(new PlaneGeometry(5, 4), new MeshStandardMaterial({ color: 0xbbbbbb }));
  floor.name = 'floor-inner';
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const item = new Group();
  item.name = 'placed-item-lamp-1';
  item.add(new Mesh(new BoxGeometry(0.3, 0.2, 0.3), new MeshStandardMaterial({ color: 0xcccccc })));
  scene.add(item);
  return scene;
}

/** Radiance of probe view number n (0-based over the bake): distinct per face and per time of day. */
const viewRadiance = (n: number): [number, number, number] => [0.02 * (n + 1), 0.015 * (n + 1), 0.01 * (n + 1)];

/**
 * `viewDenoise(n, raise)` runs inside the denoise of probe view n (0-based over the bake) before it returns: it may throw
 * (a failed or cancelled denoise) or `raise` a GPU fault through the listener the bake registered with `onFault`.
 */
function sizedTracer(
  opts: { withView?: boolean; failViewAt?: number; viewDenoise?: (n: number, raise: (fault: TracerFault) => void) => void } = {},
) {
  const faultListeners: ((fault: TracerFault) => void)[] = [];
  const raise = (fault: TracerFault) => faultListeners.forEach((l) => l(fault));
  const denoiseTimeouts: { view: boolean; timeoutMs: number }[] = [];
  let w = 0;
  let h = 0;
  let avg = 0;
  let views = 0;
  let inView = false;
  const log: string[] = [];
  const atlas = (a: BakeAtlasTextures) => {
    w = a.width;
    h = a.height;
    avg = 0;
    inView = false;
  };
  const fill = (rgb: readonly [number, number, number]) => {
    const out = new Float32Array(w * h * 4);
    for (let i = 0; i < out.length; i += 4) out.set([rgb[0], rgb[1], rgb[2], 1], i);
    return out;
  };
  const setView = vi.fn((_camera: unknown, width: number, height: number) => {
    if (opts.failViewAt !== undefined && views === opts.failViewAt) throw new Error('view kernel failed');
    log.push(`view:${views}`);
    views++;
    w = width;
    h = height;
    avg = 0;
    inView = true;
  });
  const tracer: BakeTracerApi = {
    limits: [],
    build: vi.fn((_s, a: BakeAtlasTextures) => {
      log.push(`build:${a.width}`);
      atlas(a);
    }),
    setAtlas: vi.fn((a: BakeAtlasTextures) => {
      log.push(`atlas:${a.width}`);
      atlas(a);
    }),
    updateLights: vi.fn(() => {
      log.push('lights');
      avg = 0;
    }),
    sample: vi.fn(async () => {
      avg += 64;
    }),
    counts: vi.fn(async () => ({ min: avg, avg })),
    denoise: vi.fn(async ({ timeoutMs }: { signal: AbortSignal; timeoutMs: number }) => {
      denoiseTimeouts.push({ view: inView, timeoutMs });
      if (!inView) return fill([0.5, 0.45, 0.4]);
      opts.viewDenoise?.(views - 1, raise);
      return fill(viewRadiance(views - 1));
    }),
    readHdr: vi.fn(async () => fill([0, 0, 0])),
    onFault: (listener) => {
      faultListeners.push(listener);
    },
    dispose: vi.fn(async () => undefined),
    ...(opts.withView === false ? {} : { setView }),
  };
  return { tracer, setView, log, denoiseTimeouts };
}

interface ShellEncode {
  /** 0 = day shell, 1 = night shell (order of first encode). */
  shell: number;
  quality: number | undefined;
  /** The shell's bytes at encode time. */
  bytes: Uint8ClampedArray;
}

async function bake(
  tracer: BakeTracerApi,
  opts: {
    lit?: boolean;
    lossyShell?: boolean;
    signal?: AbortSignal;
    /** Overrides the blob of a shell encode (`shell` 0 = day, 1 = night; `n` = that shell's encode count so far). */
    shellBlob?: (shell: number, n: number, quality: number | undefined) => Blob | undefined;
  } = {},
) {
  const encoded: EncodedLightmap[] = [];
  const shellEncodes: ShellEncode[] = [];
  const shellIds = new Map<EncodedLightmap, number>();
  let uploaded: { dayShell: Blob; nightShell: Blob } | null = null;
  let resolution = 0;
  const deps: BakeSessionDeps = {
    checkCapability: async () => ({ ok: true }),
    // The tracer opens at the shell atlas size: later encodes of that width are the two shells.
    openBakeTracer: async (o) => {
      resolution = o.width;
      return { ok: true, tracer };
    },
    encodeWebp: async (e, quality) => {
      encoded.push(e);
      const isShell = resolution > 0 && e.width === resolution && e.height === resolution;
      if (isShell) {
        if (!shellIds.has(e)) shellIds.set(e, shellIds.size);
        const shell = shellIds.get(e)!;
        const n = shellEncodes.filter((x) => x.shell === shell).length;
        shellEncodes.push({ shell, quality, bytes: e.srgbRgba.slice() });
        const custom = opts.shellBlob?.(shell, n, quality);
        if (custom) return custom;
      }
      return webp(opts.lossyShell && isShell ? 'VP8 ' : 'VP8L');
    },
    upload: async (input) => {
      uploaded = { dayShell: input.dayShell, nightShell: input.nightShell };
      return {
        id: 'b',
        designId: input.designId,
        designVersion: input.designVersion,
        sceneSignature: input.sceneSignature,
        resolution: input.resolution,
        itemResolution: input.itemResolution,
        manifest: input.manifest,
        dayShellUrl: 'https://s3.test/d.webp',
        nightShellUrl: 'https://s3.test/n.webp',
        dayItemsUrl: null,
        nightItemsUrl: null,
        totalBytes: 1,
        createdAt: '2026-12-14T00:00:00.000Z',
      } satisfies DesignBakeRecord;
    },
  };
  const result = await runClientBake({
    designId: 'd1',
    designVersion: 1,
    room: room(),
    scene: sceneDoc(opts.lit ?? true),
    products,
    liveScene: liveScene(),
    maxResolution: 1024,
    samplesPerTexel: 16,
    signal: opts.signal ?? new AbortController().signal,
    onProgress: () => undefined,
    deps,
  });
  const manifest = result.bake.manifest as BakeManifestV2;
  const shells = encoded.filter((e) => e.width === result.bake.resolution && e.height === result.bake.resolution);
  return { manifest, shells, shellEncodes, uploaded: uploaded!, resolution: result.bake.resolution };
}

type ProbeLayout = Pick<BakeProbeRecord, 'x' | 'y' | 'face'>;

/** The 3P × 2P probe block of a shell image (RGBA, rows as stored). */
function blockBytes(bytes: Uint8ClampedArray, width: number, at: ProbeLayout): number[] {
  const out: number[] = [];
  for (let j = 0; j < 2 * at.face; j++) {
    const row = ((at.y + j) * width + at.x) * 4;
    out.push(...bytes.subarray(row, row + 3 * at.face * 4));
  }
  return out;
}

/**
 * The layout is planned before the tracer opens, so a bake whose tracer has no view entry point has the same block
 * position and holds, under the block, exactly what a no-probe bake encodes there.
 */
async function referenceBlocks(lit = true) {
  const ok = await bake(sizedTracer().tracer, { lit });
  const layout: ProbeLayout = { x: ok.manifest.probe!.x, y: ok.manifest.probe!.y, face: ok.manifest.probe!.face };
  const none = await bake(sizedTracer({ withView: false }).tracer, { lit });
  expect(none.manifest.probe).toBeUndefined();
  const day = none.shellEncodes.find((x) => x.shell === 0)!;
  const night = none.shellEncodes.find((x) => x.shell === 1)!;
  const withProbe = ok.shellEncodes.find((x) => x.shell === 0)!;
  return {
    layout,
    resolution: none.resolution,
    noProbeDay: blockBytes(day.bytes, none.resolution, layout),
    noProbeNight: blockBytes(night.bytes, none.resolution, layout),
    probeDay: blockBytes(withProbe.bytes, ok.resolution, layout),
  };
}

/** Bytes that differ between two blocks (a count, so a failing assertion does not diff ~100k numbers). */
const differing = (a: number[], b: number[]) => (a.length !== b.length ? Infinity : a.reduce((n, v, i) => n + (v === b[i] ? 0 : 1), 0));

const isLossless = async (blob: Blob) => new TextDecoder().decode(new Uint8Array(await blob.slice(12, 16).arrayBuffer())) === 'VP8L';

describe('S7-07b bake: the probe pass (§8 B3, B4, B5)', () => {
  it('captures six views per time of day after the atlas passes, writes both blocks and records the probe', async () => {
    const { tracer, setView, log } = sizedTracer();
    const { manifest, shells, resolution } = await bake(tracer);
    const probe = manifest.probe!;
    expect(isUsableProbeRecord(probe)).toBe(true);
    expect([64, 128]).toContain(probe.face);
    expect(probe.encoding).toEqual(DEFAULT_PROBE_ENCODING);
    expect(probe.position[1]).toBe(1.5);
    expect(probe.box.yaw).toBe(0);
    expect(probe.box.center).toEqual([2.5, 1.35, 2]);
    expect(probe.box.halfExtents).toEqual([2.5, 1.35, 2]);
    expect(probe.fill).toBe(1);
    expect(probe.x + 3 * probe.face).toBeLessThanOrEqual(resolution);
    expect(probe.y + 2 * probe.face).toBeLessThanOrEqual(resolution);
    expect(setView).toHaveBeenCalledTimes(12);
    for (const call of setView.mock.calls) expect([call[1], call[2]]).toEqual([probe.face, probe.face]);
    // Order: day atlas passes, 6 day views, back to the shell atlas for the night, night passes, 6 night views last.
    const firstNightAtlas = log.indexOf('lights') - 1;
    expect(log[firstNightAtlas]).toBe(`atlas:${resolution}`);
    expect(log.slice(firstNightAtlas - 6, firstNightAtlas)).toEqual(['view:0', 'view:1', 'view:2', 'view:3', 'view:4', 'view:5']);
    expect(log.slice(-6)).toEqual(['view:6', 'view:7', 'view:8', 'view:9', 'view:10', 'view:11']);

    // The blocks hold x = gains ⊙ (k · L) per face, log-encoded, A = 255; day in the day shell, night in the night shell.
    expect(shells).toHaveLength(2);
    const [dayShell, nightShell] = shells as [EncodedLightmap, EncodedLightmap];
    for (const [image, mode, base] of [
      [dayShell, manifest.day, 0],
      [nightShell, manifest.night, 6],
    ] as const) {
      const k = mode.displayExposure;
      const gains = mode.whiteBalance!;
      for (let f = 0; f < 6; f++) {
        const L = viewRadiance(base + f);
        const o = probeFaceOrigin(f, probe.face);
        for (const [i, j] of [
          [0, 0],
          [probe.face - 1, probe.face - 1],
          [5, 9],
        ] as const) {
          const at = ((probe.y + o.y + j) * image.width + probe.x + o.x + i) * 4;
          for (let c = 0; c < 3; c++) expect(image.srgbRgba[at + c]).toBe(encodeProbeByte(gains[c]! * k * L[c]!));
          expect(image.srgbRgba[at + 3]).toBe(255);
        }
      }
    }
  });

  it('a dark night bakes the day probe only (the live view reuses it at intensity 0)', async () => {
    const { tracer, setView } = sizedTracer();
    const { manifest } = await bake(tracer, { lit: false });
    expect(manifest.nightHasLitFixtures).toBe(false);
    expect(manifest.probe).toBeDefined();
    expect(setView).toHaveBeenCalledTimes(6);
  });

  it('no probe, but a good bake, when the tracer has no view entry point or a view fails', async () => {
    const without = await bake(sizedTracer({ withView: false }).tracer);
    expect(without.manifest.probe).toBeUndefined();
    expect(without.manifest.shellCharts.length).toBeGreaterThan(0);

    const failing = sizedTracer({ failViewAt: 2 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failed = await bake(failing.tracer);
    expect(failed.manifest.probe).toBeUndefined();
    // The night pass skips its probe once the day probe is lost (one record covers both).
    expect(failing.setView).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('no probe when a shell would not be lossless WebP (upload-cap re-encode or an encoder ignoring quality 1)', async () => {
    const { manifest } = await bake(sizedTracer().tracer, { lossyShell: true });
    expect(manifest.probe).toBeUndefined();
  });
  describe('review fixes', () => {
    afterEach(() => {
      capture.fail = null;
      capture.calls = { encode: 0, write: 0 };
      vi.restoreAllMocks();
    });

    it('finding 1: a shell the probe pushes over the upload cap clears the block and stays lossless (no probe, no lossy lightmap)', async () => {
      const ref = await referenceBlocks();
      expect(differing(ref.probeDay, ref.noProbeDay)).toBeGreaterThan(0);
      // The first day-shell encode (with the block) is just over the cap; the re-encode after clearing fits.
      const over = LOSSLESS_UPLOAD_LIMIT_BYTES + 1;
      const run = await bake(sizedTracer().tracer, { shellBlob: (shell, n) => (shell === 0 && n === 0 ? webp('VP8L', over) : undefined) });
      expect(run.manifest.probe).toBeUndefined();
      const day = run.shellEncodes.filter((x) => x.shell === 0);
      expect(day.map((x) => x.quality)).toEqual([undefined, undefined]); // two lossless encodes, never 0.95
      expect(differing(blockBytes(day[0]!.bytes, run.resolution, ref.layout), ref.probeDay)).toBe(0);
      expect(differing(blockBytes(day[1]!.bytes, run.resolution, ref.layout), ref.noProbeDay)).toBe(0);
      expect(await isLossless(run.uploaded.dayShell)).toBe(true);
      expect(run.uploaded.dayShell.size).toBeLessThanOrEqual(LOSSLESS_UPLOAD_LIMIT_BYTES);
    });

    it('finding 1: encodeShellForUpload goes lossy only when the cleared shell still overflows', async () => {
      const img = { width: 4, height: 4, srgbRgba: new Uint8ClampedArray(64) } as EncodedLightmap;
      const big = webp('VP8L', LOSSLESS_UPLOAD_LIMIT_BYTES + 1);
      const small = webp('VP8L');
      const lossy = webp('VP8 ');
      const queue = (...blobs: Blob[]) => vi.fn(async (_e: EncodedLightmap, _q?: number) => blobs.shift()!);

      const fits = queue(small);
      const clear0 = vi.fn();
      expect(await encodeShellForUpload(fits, img, clear0)).toEqual({ blob: small, probeCleared: false });
      expect(clear0).not.toHaveBeenCalled();

      const clearsAndFits = queue(big, small);
      const clear1 = vi.fn();
      expect(await encodeShellForUpload(clearsAndFits, img, clear1)).toEqual({ blob: small, probeCleared: true });
      expect(clear1).toHaveBeenCalledTimes(1);
      expect(clearsAndFits.mock.calls.map((c) => c[1])).toEqual([undefined, undefined]);

      const stillOver = queue(big, big, lossy);
      expect(await encodeShellForUpload(stillOver, img, vi.fn())).toEqual({ blob: lossy, probeCleared: true });
      expect(stillOver.mock.calls.map((c) => c[1])).toEqual([undefined, undefined, 0.95]);

      const noProbe = queue(big, lossy);
      expect(await encodeShellForUpload(noProbe, img, null)).toEqual({ blob: lossy, probeCleared: false });
      expect(noProbe.mock.calls.map((c) => c[1])).toEqual([undefined, 0.95]);
    });

    it('finding 2: a GPU fault raised during the probe pass drops the probe; later atlas denoises still denoise', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const t = sizedTracer({ viewDenoise: (n, raise) => (n === 1 ? raise({ kind: 'GPU_ERROR', message: 'guide raster validation' }) : undefined) });
      const run = await bake(t.tracer);
      expect(run.manifest.probe).toBeUndefined();
      expect(t.setView).toHaveBeenCalledTimes(6); // the day pass, no night pass after it
      // The night shell (and every atlas pass) took the denoised path, never the raw readback.
      expect(t.tracer.readHdr).not.toHaveBeenCalled();
      expect(t.denoiseTimeouts.filter((d) => !d.view).length).toBeGreaterThanOrEqual(2);
      expect(console.warn).toHaveBeenCalled();
    });

    it('finding 2: the bake tracer\'s denoise is failed only by faults raised after it started, or by a lost device', () => {
      const validation: TracerFault = { kind: 'GPU_ERROR', message: 'probe guide raster' };
      const later: TracerFault = { kind: 'GPU_ERROR', message: 'during this denoise' };
      const lost: TracerFault = { kind: 'DEVICE_LOST', message: 'device lost' };
      expect(bakeDenoiseFault([], 0)).toBeNull();
      expect(bakeDenoiseFault([validation], 1)).toBeNull(); // the earlier probe fault no longer poisons the night atlas
      expect(bakeDenoiseFault([validation, later], 1)).toBe(later);
      expect(bakeDenoiseFault([lost, validation], 2)).toBe(lost); // a lost device is final
      expect(bakeDenoiseFault([validation, lost], 1)).toBe(lost);
    });

    it('finding 2 + 4: a probe face whose denoise fails ends the probe at once (no raw faces, short timeout)', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const t = sizedTracer({
        viewDenoise: (n) => {
          if (n === 2) throw new Error('bake denoise timed out after 4 s');
        },
      });
      const run = await bake(t.tracer);
      expect(run.manifest.probe).toBeUndefined();
      expect(t.setView).toHaveBeenCalledTimes(3); // views 0..2, then nothing (no later face, no night pass)
      expect(t.tracer.readHdr).not.toHaveBeenCalled(); // no raw fallback for a probe face
      const ref = await referenceBlocks();
      const views = t.denoiseTimeouts.filter((d) => d.view);
      expect(views).toHaveLength(3);
      for (const v of views) expect(v.timeoutMs).toBe(probeDenoiseTimeoutMs(ref.layout.face));
      for (const a of t.denoiseTimeouts.filter((d) => !d.view)) expect(a.timeoutMs).toBe(60_000);
      expect(probeDenoiseTimeoutMs(128)).toBe(10_000);
      expect(probeDenoiseTimeoutMs(64)).toBe(4_000);
    });

    it('finding 5: a block encode or write failure means no probe, never a failed bake', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      capture.fail = { fn: 'encode', call: 0 };
      const t = sizedTracer();
      const run = await bake(t.tracer);
      expect(run.manifest.probe).toBeUndefined();
      expect(run.manifest.shellCharts.length).toBeGreaterThan(0);
      expect(t.setView).toHaveBeenCalledTimes(6);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reflection probe'), expect.stringContaining('probe encode failed'));

      capture.fail = { fn: 'write', call: 0 };
      capture.calls = { encode: 0, write: 0 };
      const w = await bake(sizedTracer().tracer);
      expect(w.manifest.probe).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reflection probe'), expect.stringContaining('probe write failed'));
    });

    it('logs the failure as text: an error kept by the console would keep the path tracer through its stack', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await bake(sizedTracer({ failViewAt: 0 }).tracer);
      expect(warn.mock.calls.map((args) => args.map((arg) => typeof arg))).toEqual([['string', 'string']]);
      expect(warn.mock.calls[0]![1]).toContain('view kernel failed');
    });

    it('a night probe failing after the day probe succeeded leaves no record and puts the day block back', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const ref = await referenceBlocks();
      const t = sizedTracer({
        viewDenoise: (n) => {
          if (n === 8) throw new Error('night view failed');
        },
      });
      const run = await bake(t.tracer);
      expect(run.manifest.probe).toBeUndefined();
      expect(t.setView).toHaveBeenCalledTimes(9);
      const day = run.shellEncodes.filter((x) => x.shell === 0);
      const night = run.shellEncodes.filter((x) => x.shell === 1);
      expect(day).toHaveLength(1);
      expect(differing(blockBytes(day[0]!.bytes, run.resolution, ref.layout), ref.noProbeDay)).toBe(0);
      expect(differing(blockBytes(night[0]!.bytes, run.resolution, ref.layout), ref.noProbeNight)).toBe(0);

      // The same through the night block write (finding 5 on the second pass).
      capture.fail = { fn: 'write', call: 1 };
      const w = await bake(sizedTracer().tracer);
      expect(w.manifest.probe).toBeUndefined();
      expect(differing(blockBytes(w.shellEncodes.find((x) => x.shell === 0)!.bytes, w.resolution, ref.layout), ref.noProbeDay)).toBe(0);
    });

    it('a cancel during the probe pass still aborts the bake (and disposes the tracer)', async () => {
      const controller = new AbortController();
      const t = sizedTracer({
        viewDenoise: (n) => {
          if (n === 3) {
            controller.abort();
            throw Object.assign(new Error('aborted'), { name: 'AbortError' });
          }
        },
      });
      await expect(bake(t.tracer, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect(t.tracer.dispose).toHaveBeenCalled();
      expect(t.setView).toHaveBeenCalledTimes(4);
      // The cancel ends the bake at the probe: the night pass never starts.
      expect(t.tracer.updateLights).not.toHaveBeenCalled();
      expect(t.log.at(-1)).toBe('view:3');

      // A cancel that lands between faces (the denoise itself returned) aborts too.
      const c2 = new AbortController();
      const t2 = sizedTracer({ viewDenoise: (n) => (n === 1 ? c2.abort() : undefined) });
      await expect(bake(t2.tracer, { signal: c2.signal })).rejects.toMatchObject({ name: 'AbortError' });
      expect(t2.setView).toHaveBeenCalledTimes(2);
    });
  });
});
