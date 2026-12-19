import { Color, type Object3D, Vector3 } from 'three';
import { kelvinToLinearRgb, pointCandela, softSpotCandela, type DeviceTier, type RenderLight, type RenderVec3 } from '@keyif/scene-engine';
import { glbBulbPoints } from '../render/renderBulbs';

// LV-10: a stable shader budget per device. Extra sources contribute to the diffuse estimate.
// The path tracer always sees the full source set, without these display gains or caps.
export const PREVIEW_BUDGET = {
  desktop: { point: 8, spot: 4, shadowSize: 384, cubeShadows: 3 },
  touch: { point: 5, spot: 2, shadowSize: 192, cubeShadows: 1 },
} as const;

export interface PreviewSample {
  id: string;
  position: RenderVec3;
  colour: Color;
  lumens: number;
  candela: number;
  direction?: RenderVec3;
  beam: number;
  penumbra: number;
}

export function previewSamples(source: RenderLight, model?: Object3D): PreviewSample[] {
  if (!(source.lumens > 0)) return [];
  const colour = new Color().setRGB(...kelvinToLinearRgb(source.cctK));
  const points = source.bulbs && model ? glbBulbPoints(model) ?? source.bulbs : source.bulbs;
  const samples: PreviewSample[] = [];
  const push = (at: RenderVec3, lumens: number, direction?: RenderVec3, beam = 140, penumbra = 0.65) => {
    samples.push({ id: source.id, position: at, colour, lumens, direction, beam, penumbra,
      candela: direction ? softSpotCandela(lumens, beam, penumbra) : pointCandela(lumens) });
  };
  if (points?.length) {
    for (const at of points) push(at, source.lumens / points.length);
  } else if (source.profileId === 'uplight-floor' || source.profileId === 'sconce-up') {
    push(source.position, source.lumens, [0, 1, 0], 115);
  } else if (source.profileId === 'sconce-updown') {
    for (const y of [-1, 1]) push(source.position, source.lumens / 2, [0, y, 0], 100);
  } else if (source.kind === 'POINT' || source.profileId === 'globe-omni' || source.profileId === 'pendant-diffuse') {
    push(source.position, source.lumens);
  } else if (source.kind === 'SPOT') {
    push(source.position, source.lumens, source.direction, source.beamDeg ?? 100, source.penumbra ?? 0.25);
  } else {
    const n = source.kind === 'LINE' || source.kind === 'STRIP' ? Math.min(4, Math.max(1, Math.ceil(source.size.width / 0.65))) : 1;
    for (let i = 0; i < n; i++) {
      const position = new Vector3(...source.position).addScaledVector(new Vector3(...source.axis), source.size.width * ((i + 0.5) / n - 0.5));
      push(position.toArray(), source.lumens / n, source.direction);
    }
  }
  return samples;
}

/** Give each fixture a direct slot before sampling more arms. Order the remaining slots by
 * separation and flux so shadow maps cover distinct emitters. The first N slots cast shadows. */
function prioritizeSamples(samples: PreviewSample[], count: number) {
  const represented = new Set<string>();
  for (let i = 0; i < Math.min(count, samples.length); i++) {
    let best = samples.findIndex((s) => !represented.has(s.id));
    if (best < 0) {
      let score = -1;
      for (let j = i; j < samples.length; j++) {
        const s = samples[j]!;
        const position = new Vector3(...s.position);
        let nearest = Infinity;
        for (let k = 0; k < i; k++) {
          const other = samples[k]!;
          if (other.id === s.id) nearest = Math.min(nearest, position.distanceTo(new Vector3(...other.position)));
        }
        const value = nearest * s.lumens;
        if (value > score) { best = j; score = value; }
      }
    }
    const [next] = samples.splice(best, 1);
    samples.splice(i, 0, next!);
    represented.add(next!.id);
  }
}

export function previewPlan(
  lights: readonly RenderLight[], tier: DeviceTier, area: number, night: boolean,
  modelOf: (id: string) => Object3D | undefined, solo: string | null = null,
) {
  const budget = PREVIEW_BUDGET[tier];
  const point: PreviewSample[] = [];
  const spot: PreviewSample[] = [];
  const fill = new Color(0, 0, 0);
  const gain = night ? 0.026 : 0.013;
  const selected = lights.filter((l) => (!solo || l.id === solo) && l.lumens > 0)
    .sort((a, b) => b.lumens - a.lumens || a.id.localeCompare(b.id));
  for (const source of selected) {
    for (const sample of previewSamples(source, source.bulbs ? modelOf(source.id) : undefined)) {
      (sample.direction ? spot : point).push(sample);
    }
  }
  for (const [group, capacity] of [[point, budget.point], [spot, budget.spot]] as const) {
    prioritizeSamples(group, capacity);
    group.forEach((sample, i) => {
      // A small diffuse bounce for active sources, a larger indirect approximation for overflow.
      fill.add(sample.colour.clone().multiplyScalar(sample.lumens * (i < capacity ? 0.09 : 0.4) * gain / Math.max(1, area)));
    });
    if (group.length > capacity) group.length = capacity;
  }
  const peak = Math.max(fill.r, fill.g, fill.b);
  if (peak > 0.9) fill.multiplyScalar(0.9 / peak);
  return { point, spot, fill, gain };
}
