import { CanvasTexture, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { type CabinetMaterialDef, type CabinetLook } from '../materials';
import { grainLine, rgba, rng, shade } from './surfaceTextures';

/**
 * CV3-02 §7 — cabinet materials in the editor. Wood keys get a 512² procedural grain texture, painted once and shared
 * by every module that uses the key; flat keys have no texture. Materials are made per module instance (one per slot):
 * item fade writes their opacity and recess masks hook their shaders, so two modules never share one. They share the
 * compiled program, so this costs no extra draw call or shader compile.
 */
export const CABINET_GRAIN_SIZE = 512;
const grains = new Map<string, Texture>();
// Dev: a hot-replaced module would otherwise leak the old textures until a reload (CV3-02b review 9).
import.meta.hot?.dispose(() => {
  grains.forEach((texture) => texture.dispose());
  grains.clear();
});

const seedOf = (key: string) => [...key].reduce((hash, ch) => (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0, 7);

/** Long, gently wavy grain lines along U (canvas x), seamless both ways; the colour is painted in. */
function paintGrain(ctx: CanvasRenderingContext2D, size: number, def: CabinetMaterialDef, seed: number): void {
  const r = rng(seed);
  ctx.fillStyle = def.color;
  ctx.fillRect(0, 0, size, size);
  // Broad bands of slightly lighter and darker wood, then fine dark and light lines.
  for (let band = 0; band < 6; band++) {
    ctx.fillStyle = shade(def.color, (r() - 0.5) * 0.08);
    const y = r() * size;
    const h = size * (0.04 + r() * 0.1);
    ctx.fillRect(0, y, size, h);
    if (y + h > size) ctx.fillRect(0, y - size, size, h);
  }
  ctx.lineWidth = 1.2;
  for (let line = 0; line < 48; line++) {
    ctx.strokeStyle = rgba(line % 4 === 0 ? '#ffffff' : '#000000', 0.04 + r() * 0.07);
    const y = r() * size;
    const amp = 1 + r() * 4;
    // Integer frequencies keep each line seamless along U; the copies keep it seamless across.
    const freq = 1 + Math.floor(r() * 3);
    const phase = r() * Math.PI * 2;
    for (const offset of [-size, 0, size]) grainLine(ctx, size, y + offset, amp, freq, phase);
  }
}

/**
 * The shared grain map of a wood key: null for a flat key, or when the browser gives no 2D canvas this time (not
 * remembered, so a later module tries again).
 */
export function cabinetGrainMap(key: string, def: CabinetMaterialDef): Texture | null {
  if (!def.grain) return null;
  const cached = grains.get(key);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = CABINET_GRAIN_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  paintGrain(ctx, CABINET_GRAIN_SIZE, def, seedOf(key));
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 4;
  map.repeat.set(1 / def.grain.tile, 1 / def.grain.tile);
  grains.set(key, map);
  return map;
}

/** CV3-09 §7.3: one period of vertical flutes as a normal map; V runs across the door (flat fronts have U along their height). Shared per pitch. */
export function flutedNormalMap(pitch: number): Texture | null {
  const id = `fluted:${pitch}`;
  const cached = grains.get(id);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  for (let y = 0; y < 64; y++) {
    // A half-round rib: the normal leans with the slope of sin(phase) across the pitch.
    const slope = Math.cos((y / 64) * Math.PI * 2);
    ctx.fillStyle = `rgb(128, ${Math.round(128 + slope * 90)}, 235)`;
    ctx.fillRect(0, y, 4, 1);
  }
  const map = new CanvasTexture(canvas);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.repeat.set(1, 1 / pitch);
  grains.set(id, map);
  return map;
}

/** CV3-09 §7.3: a woven cane lattice (diagonal strands over a dark ground), one repeat per 60 mm. Shared. */
export function caneMap(def: CabinetMaterialDef): Texture | null {
  const cached = grains.get('cane');
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = shade(def.color, -0.35);
  ctx.fillRect(0, 0, 64, 64);
  ctx.strokeStyle = def.color;
  ctx.lineWidth = 7;
  for (const offset of [-64, 0, 64]) {
    ctx.beginPath();
    ctx.moveTo(offset, 0);
    ctx.lineTo(offset + 64, 64);
    ctx.moveTo(offset + 64, 0);
    ctx.lineTo(offset, 64);
    ctx.stroke();
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.repeat.set(1 / 0.06, 1 / 0.06);
  grains.set('cane', map);
  return map;
}

/** A new material for one module's slot; the caller owns and disposes it (never the shared grain map). */
export function createCabinetMaterial(look: CabinetLook): MeshStandardMaterial {
  const cane = look.def.cane ? caneMap(look.def) : null;
  const map = cane ?? (look.key ? cabinetGrainMap(look.key, look.def) : null);
  const normalMap = look.def.fluted ? flutedNormalMap(look.def.fluted.pitch) : null;
  const seeThrough = look.def.opacity !== undefined;
  return new MeshStandardMaterial({
    // The grain map carries the colour; a flat key is its colour alone.
    color: map ? '#ffffff' : look.def.color,
    map,
    ...(normalMap ? { normalMap } : {}),
    roughness: look.def.roughness,
    metalness: look.def.metalness ?? 0,
    transparent: seeThrough,
    opacity: look.def.opacity ?? 1,
    depthWrite: !seeThrough,
  });
}
