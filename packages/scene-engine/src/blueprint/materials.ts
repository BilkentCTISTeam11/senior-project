/** OC-01 — what a material preset means to a renderer. The base colour comes from the blueprint, not from the preset. */
import type { MaterialPreset } from './contracts';

export interface MaterialLook {
  metallic: number;
  roughness: number;
  /** 1 is opaque. */
  alpha: number;
  /** A surface that mirrors its surroundings: a photo of it holds the room, so it never takes a photo texture. */
  reflective: boolean;
  glass: boolean;
}

const look = (metallic: number, roughness: number, extra: Partial<MaterialLook> = {}): MaterialLook => ({
  metallic,
  roughness,
  alpha: 1,
  reflective: false,
  glass: false,
  ...extra,
});

export const MATERIAL_LOOKS: Readonly<Record<MaterialPreset, MaterialLook>> = {
  wood_matte: look(0, 0.72),
  wood_satin: look(0, 0.45),
  lacquer_matte: look(0, 0.6),
  lacquer_gloss: look(0, 0.12, { reflective: true }),
  melamine: look(0, 0.5),
  fabric: look(0, 0.95),
  leather: look(0, 0.55),
  plastic: look(0, 0.4),
  stone: look(0, 0.3),
  metal_chrome: look(1, 0.08, { reflective: true }),
  metal_brushed: look(1, 0.35, { reflective: true }),
  metal_brass: look(1, 0.25, { reflective: true }),
  metal_painted: look(0, 0.45),
  mirror: look(1, 0.02, { reflective: true }),
  glass_clear: look(0, 0.05, { alpha: 0.25, reflective: true, glass: true }),
  glass_smoked: look(0, 0.08, { alpha: 0.5, reflective: true, glass: true }),
};
