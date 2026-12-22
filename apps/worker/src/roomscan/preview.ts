import type { Points } from './geometry-metrics.js';
import { alignLegacy, alignMeasured, type AlignResult, type MeasuredBox, undoCameraPitch, type Vec3 } from './gen-align.js';
import { type GenView, posed, rankGenViews } from './gen-chain.js';
import { measuredPoints } from './visual-hull.js';

/**
 * RS-04 (PR-3) / RS-05 (PR-4): the cheap preview shown before (or instead of) a SAM 3D call when `ROOMSCAN_ON_DEMAND=1`. SAM 3D (~35 s,
 * $0.02 per call on fal) runs only when the user edits or places the object (room-session.ts).
 *  - `box` (default): the measured box, which is the editor's existing proxy. Free and instant.
 *  - `sf3d-local`: Stable Fast 3D on the local GPU (bench: 0.24 s per object, 6.3 GB VRAM, $0, 3.7 cm metric Chamfer with the gravity
 *    correction and the measured yaw, against 9.7 cm for the box). PR-4 adds the client (`sf3d-client.ts`, the staging service
 *    `apps/gpu-sf3d`). Without a client, or when the GPU is busy, `preview` throws `PreviewUnavailable` and the session keeps the box.
 * Contract of an SF3D client: surface samples in SF3D's export frame (+Y up) plus the horizontal tilt axis; `levelled: true` when the
 * client already undid the phone's camera pitch (the PR-4 service does, with the bench's exact rotation), otherwise the adapter undoes it
 * here (`undoCameraPitch`). Exactly one of the two applies it: without it the bench measured 7.5-8.8 cm, barely better than the box.
 * Licence: Stability AI Community License (free under USD 1M annual revenue with registration, enterprise licence above; apps/gpu-sf3d/NOTICE).
 */
export type Preview =
  | { kind: 'box'; size: Vec3; boxToWorld: readonly number[] }
  | {
    kind: 'mesh';
    source: 'sf3d-local';
    world: Points;
    /** Rotation about +Y to bake into the GLB before the editor's BOX fit (as a SAM 3D model's `align.bakeYaw`). */
    bakeYaw: number;
    /** measured: the turn chosen by the measured points (the bench's 3.7 cm path); legacy: the pose's azimuth (no masks). */
    alignMode: 'measured' | 'legacy';
    residual: number | null;
    /** The levelled, geometry-only GLB from the service (export frame), for the wiring to store; absent for in-process clients. */
    glb?: Uint8Array;
    dimensions?: Vec3;
  };

export interface PreviewSubject {
  box: MeasuredBox;
  views: readonly GenView[];
}

export interface PreviewAdapter {
  readonly id: 'box' | 'sf3d-local';
  preview(o: PreviewSubject): Promise<Preview>;
}

export type PreviewUnavailableReason = 'NO_CLIENT' | 'NO_GEN_VIEW' | 'NO_MASK' | 'CLIENT_FAILED' | 'GPU_BUSY' | 'MODEL_UNAVAILABLE';

export class PreviewUnavailable extends Error {
  constructor(readonly reason: PreviewUnavailableReason) {
    super(`preview unavailable: ${reason}`);
  }
}

export const boxPreview: PreviewAdapter = {
  id: 'box',
  preview: async (o) => ({ kind: 'box', size: [...o.box.size] as Vec3, boxToWorld: [...o.box.boxToWorld] }),
};

export interface Sf3dReconstruction {
  points: Points;
  tiltAxis: Vec3;
  /** True when the client already undid the camera pitch (the PR-4 service). */
  levelled?: boolean;
  glb?: Uint8Array;
  dimensions?: Vec3;
}

export interface Sf3dLocalClient {
  /** Geometry of one GEN crop, in SF3D's export frame, and SF3D's horizontal axis perpendicular to its viewing direction. May throw a
   * `PreviewUnavailable` (e.g. GPU_BUSY); any other failure counts as CLIENT_FAILED. */
  reconstruct(view: GenView): Promise<Sf3dReconstruction | null>;
}

export interface Sf3dAdapterOptions {
  /** Grid of the measured points (visual hull), as the session's `hullCells`. */
  hullCells?: number;
  /** `legacy` under the PR-2 rollback: the azimuth placement only. */
  align?: 'measured' | 'legacy';
}

/** The SF3D preview adapter: best GEN view (one with a mask first), gravity correction, then the measured turn + BOX (bench placement). */
export function sf3dLocalPreview(client?: Sf3dLocalClient, opts: Sf3dAdapterOptions = {}): PreviewAdapter {
  return {
    id: 'sf3d-local',
    preview: async (o) => {
      if (!client) throw new PreviewUnavailable('NO_CLIENT');
      const ranked = rankGenViews(o.views);
      const view = ranked.find((v) => v.mask) ?? ranked[0];
      if (!view) throw new PreviewUnavailable('NO_GEN_VIEW');
      let out: Sf3dReconstruction | null;
      try {
        out = await client.reconstruct(view);
      } catch (err) {
        throw err instanceof PreviewUnavailable ? err : new PreviewUnavailable('CLIENT_FAILED');
      }
      if (!out || out.points.length < 9) throw new PreviewUnavailable('CLIENT_FAILED');
      const upright = out.levelled ? out.points : undoCameraPitch(out.points, view.meta.cameraToWorld, out.tiltAxis);
      const measured = opts.align === 'legacy' ? null : measuredPoints(o.box, posed(ranked), { cells: opts.hullCells });
      let placed: AlignResult;
      try {
        placed = measured
          ? alignMeasured({ points: upright, box: o.box, measured: measured.points })
          : alignLegacy({ points: upright, box: o.box, view: { azimuthDeg: opts.align === 'legacy' ? view.meta.azimuthDeg ?? null : null, cameraToWorld: view.meta.cameraToWorld } });
      } catch {
        throw new PreviewUnavailable('CLIENT_FAILED');
      }
      return {
        kind: 'mesh', source: 'sf3d-local', world: placed.world, bakeYaw: placed.bakeYaw, alignMode: measured ? 'measured' : 'legacy', residual: placed.residual,
        ...(out.glb ? { glb: out.glb } : {}), ...(out.dimensions ? { dimensions: out.dimensions } : {}),
      };
    },
  };
}

export function previewAdapter(kind: 'box' | 'sf3d', sf3dClient?: Sf3dLocalClient, opts?: Sf3dAdapterOptions): PreviewAdapter {
  return kind === 'sf3d' ? sf3dLocalPreview(sf3dClient, opts) : boxPreview;
}
