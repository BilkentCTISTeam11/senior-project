import type { Points } from './geometry-metrics.js';
import { alignLegacy, type MeasuredBox, undoCameraPitch, type Vec3 } from './gen-align.js';
import { type GenView, rankGenViews } from './gen-chain.js';

/**
 * RS-04 (PR-3): the cheap preview shown before (or instead of) a SAM 3D call when `ROOMSCAN_ON_DEMAND=1`. SAM 3D (~35 s, $0.02 per
 * call on fal) runs only when the user edits or places the object (room-session.ts).
 *  - `box` (default): the measured box, which is the editor's existing proxy. Free and instant.
 *  - `sf3d-local`: an ADAPTER INTERFACE only. Stable Fast 3D on the local GPU (bench: 0.24 s per object, 6.3 GB VRAM, $0, 3.7 cm metric
 *    Chamfer with the gravity correction against 9.7 cm for the box). No client ships in this PR. Without one, `preview` throws
 *    `PreviewUnavailable` and the session falls back to the box (counted in the metrics).
 * Contract of an SF3D client: it returns surface samples in SF3D's export frame (+Y up) as seen by SF3D's own LEVEL camera, plus the
 * horizontal tilt axis. The adapter must undo the phone's camera pitch (ARKit gravity, `undoCameraPitch`): without it the bench measured
 * 7.5-8.8 cm, barely better than the box. Licence: Stability AI Community License (free under USD 1M annual revenue with registration,
 * enterprise licence above). Needs the founder's licence decision and the GPU lease (LOCAL_GPU.md section 5) before a client is added.
 */
export type Preview =
  | { kind: 'box'; size: Vec3; boxToWorld: readonly number[] }
  | { kind: 'mesh'; source: 'sf3d-local'; world: Points };

export interface PreviewSubject {
  box: MeasuredBox;
  views: readonly GenView[];
}

export interface PreviewAdapter {
  readonly id: 'box' | 'sf3d-local';
  preview(o: PreviewSubject): Promise<Preview>;
}

export class PreviewUnavailable extends Error {
  constructor(readonly reason: 'NO_CLIENT' | 'NO_GEN_VIEW' | 'CLIENT_FAILED') {
    super(`preview unavailable: ${reason}`);
  }
}

export const boxPreview: PreviewAdapter = {
  id: 'box',
  preview: async (o) => ({ kind: 'box', size: [...o.box.size] as Vec3, boxToWorld: [...o.box.boxToWorld] }),
};

export interface Sf3dLocalClient {
  /** Geometry of one GEN crop, in SF3D's export frame, and SF3D's horizontal axis perpendicular to its viewing direction. */
  reconstruct(view: GenView): Promise<{ points: Points; tiltAxis: Vec3 } | null>;
}

/** The SF3D preview adapter (interface + gravity correction + the legacy placement). `client` is absent in this PR. */
export function sf3dLocalPreview(client?: Sf3dLocalClient): PreviewAdapter {
  return {
    id: 'sf3d-local',
    preview: async (o) => {
      if (!client) throw new PreviewUnavailable('NO_CLIENT');
      const view = rankGenViews(o.views)[0];
      if (!view) throw new PreviewUnavailable('NO_GEN_VIEW');
      const out = await client.reconstruct(view).catch(() => null);
      if (!out || out.points.length < 9) throw new PreviewUnavailable('CLIENT_FAILED');
      const upright = undoCameraPitch(out.points, view.meta.cameraToWorld, out.tiltAxis);
      const placed = alignLegacy({ points: upright, box: o.box, view: { azimuthDeg: view.meta.azimuthDeg ?? null, cameraToWorld: view.meta.cameraToWorld } });
      return { kind: 'mesh', source: 'sf3d-local', world: placed.world };
    },
  };
}

export function previewAdapter(kind: 'box' | 'sf3d', sf3dClient?: Sf3dLocalClient): PreviewAdapter {
  return kind === 'sf3d' ? sf3dLocalPreview(sf3dClient) : boxPreview;
}
