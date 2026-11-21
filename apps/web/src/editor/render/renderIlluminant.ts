import { kelvinToLinearRgb, openingEmission, type RenderLighting, type RenderRgb } from '@keyif/scene-engine';

/**
 * LV-8i white balance, step 1: the scene's white point from the INVENTORY (no pixel statistics): the flux-weighted mean of the linear RGB
 * colours (Y = 1 each) of everything that lights the room.
 * - every lit fixture: weight = its lumens (the user's multiplier and optic are already in them), colour = `kelvinToLinearRgb(cctK)`;
 * - every daylight opening: weight = the flux it emits = nits * pi * area (the Lambertian rect of the rig), colour = the sun / sky mix of
 *   `openingEmission`. Nothing when daylight is off.
 * The result is Y-normalised; a scene lit by nothing is the neutral [1, 1, 1].
 */
export const NEUTRAL_ILLUMINANT: RenderRgb = [1, 1, 1];
const luminance = (c: RenderRgb): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export function sceneIlluminant(lighting: RenderLighting): RenderRgb {
  const sum: [number, number, number] = [0, 0, 0];
  let total = 0;
  const add = (flux: number, colour: RenderRgb) => {
    if (!(flux > 0) || !Number.isFinite(flux)) return;
    total += flux;
    for (let c = 0; c < 3; c++) sum[c]! += flux * colour[c]!;
  };
  for (const light of lighting.lights) add(light.lumens, kelvinToLinearRgb(light.cctK));
  if (lighting.daylight.on) {
    for (const opening of lighting.daylight.openings) {
      const emission = openingEmission(lighting.daylight, opening);
      add(emission.nits * Math.PI * opening.width * opening.height, emission.colour);
    }
  }
  if (!(total > 0)) return NEUTRAL_ILLUMINANT;
  const mean: RenderRgb = [sum[0] / total, sum[1] / total, sum[2] / total];
  const y = luminance(mean);
  return y > 0 ? [mean[0] / y, mean[1] / y, mean[2] / y] : NEUTRAL_ILLUMINANT;
}
