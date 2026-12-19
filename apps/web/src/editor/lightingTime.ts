import { resolveExterior } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';

/** A view-only change never goes through the editor's scene setters. The saved time owns its
 * colour and intensity. The other half of a day/night pair uses the corresponding preset. */
export function lightingAtTime(lighting: SceneDocument['lighting'], time: 'day' | 'night' | null) {
  if (time === null) return lighting;
  const current = resolveExterior(lighting);
  const mode = time === 'night' ? 'MOON' : 'SUN';
  if (current.mode === mode) return lighting;
  const exterior = {
    azimuth: current.azimuth, elevation: current.elevation,
    intensity: time === 'night' ? 0.1 : 1,
    mode: mode as 'MOON' | 'SUN',
  };
  return { ...lighting, exterior };
}
