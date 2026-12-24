import { CanvasTexture, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { type MaterialDef, materialByKey } from '../materials';
import { textureContext } from './textureCanvas';

/**
 * Procedural, seamless surface textures for floors and walls (FR-DSN-06/07).
 * Each material gets a colour map + a grayscale bump map drawn on a canvas; UVs are in metres,
 * so `repeat = 1 / spec.tile`. Deterministic (seeded RNG) and cached per material key.
 */
export interface SurfaceMaps {
  map: Texture;
  bumpMap: Texture;
  bumpScale: number;
  /** Texture repeats per metre. */
  repeat: number;
}

const SIZE = 1024;
const cache = new Map<string, SurfaceMaps>();
const previewCache = new Map<string, string>();

// ───────────────────────── helpers ─────────────────────────

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hex(c: string): [number, number, number] {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function shade(c: string, amount: number): string {
  const [r, g, b] = hex(c);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v + amount * 255)));
  return `rgb(${f(r)}, ${f(g)}, ${f(b)})`;
}

export function rgba(c: string, alpha: number): string {
  const [r, g, b] = hex(c);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Draws with 8 wrapped copies so strokes crossing the edge tile seamlessly. */
function wrapped(ctx: CanvasRenderingContext2D, size: number, draw: () => void) {
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      ctx.save();
      ctx.translate(dx * size, dy * size);
      draw();
      ctx.restore();
    }
}

/** Fine speckle noise, multiplied over the base — the "grain" of carpet, paint and concrete. */
function speckle(
  ctx: CanvasRenderingContext2D,
  size: number,
  count: number,
  color: string,
  alpha: number,
  radius: number,
  seed: number,
) {
  const r = rng(seed);
  ctx.fillStyle = rgba(color, alpha);
  for (let i = 0; i < count; i++) {
    const x = r() * size;
    const y = r() * size;
    const rad = radius * (0.5 + r());
    ctx.fillRect(x, y, rad, rad);
  }
}

/** Soft blotches (cloud-like variation) using radial gradients, wrapped. */
function blotches(
  ctx: CanvasRenderingContext2D,
  size: number,
  count: number,
  color: string,
  alpha: number,
  seed: number,
) {
  const r = rng(seed);
  for (let i = 0; i < count; i++) {
    const x = r() * size;
    const y = r() * size;
    const rad = size * (0.12 + r() * 0.25);
    wrapped(ctx, size, () => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, rgba(color, alpha));
      g.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = g;
      ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    });
  }
}

// ───────────────────────── surface painters ─────────────────────────

type Painter = (
  color: CanvasRenderingContext2D,
  bump: CanvasRenderingContext2D,
  size: number,
  def: MaterialDef,
) => void;

export function grainLine(
  ctx: CanvasRenderingContext2D,
  size: number,
  y: number,
  amp: number,
  freq: number,
  phase: number,
) {
  ctx.beginPath();
  for (let x = 0; x <= size; x += 8) {
    const yy = y + Math.sin((x / size) * Math.PI * 2 * freq + phase) * amp;
    if (x === 0) ctx.moveTo(x, yy);
    else ctx.lineTo(x, yy);
  }
  ctx.stroke();
}

const planks: Painter = (c, b, size, def) => {
  const spec = def.surface;
  const rows = Math.max(2, Math.round(spec.tile / (spec.cell ?? 0.16)));
  const rowH = size / rows;
  const r = rng(7);
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  for (let row = 0; row < rows; row++) {
    const y = row * rowH;
    // Board joints: 1–3 per row, the row is a ring so tints wrap.
    const joints = [0];
    const n = 1 + Math.floor(r() * 3);
    for (let j = 0; j < n; j++) joints.push(Math.floor(r() * size));
    joints.sort((p, q) => p - q);
    joints.push(size);
    const firstTint = (r() - 0.5) * 0.12;
    for (let j = 0; j < joints.length - 1; j++) {
      const tint = j === 0 || j === joints.length - 2 ? firstTint : (r() - 0.5) * 0.12;
      c.fillStyle = shade(def.color, tint);
      c.fillRect(joints[j]!, y, joints[j + 1]! - joints[j]!, rowH);
    }
    // Grain: wobbly lines that wrap horizontally (integer frequencies).
    c.strokeStyle = rgba('#000000', 0.08);
    c.lineWidth = 1.2;
    const lines = 3 + Math.floor(r() * 4);
    for (let l = 0; l < lines; l++)
      grainLine(
        c,
        size,
        y + rowH * (0.15 + (0.7 * l) / lines) + r() * 6,
        1.5 + r() * 2.5,
        1 + Math.floor(r() * 3),
        r() * Math.PI * 2,
      );
    c.strokeStyle = rgba('#ffffff', 0.06);
    for (let l = 0; l < 2; l++)
      grainLine(
        c,
        size,
        y + rowH * (0.3 + r() * 0.4),
        1 + r() * 2,
        1 + Math.floor(r() * 2),
        r() * Math.PI * 2,
      );
    // Gaps between boards.
    c.fillStyle = rgba('#000000', 0.32);
    c.fillRect(0, y, size, 2);
    b.fillStyle = '#404040';
    b.fillRect(0, y, size, 3);
    for (let j = 1; j < joints.length - 1; j++) {
      c.fillRect(joints[j]!, y, 2, rowH);
      b.fillRect(joints[j]!, y, 3, rowH);
    }
  }
  speckle(c, size, 1500, '#000000', 0.05, 2, 11);
};

const herringbone: Painter = (c, b, size, def) => {
  // Two 45° plank sets; cell = plank width, plank length = 5 × width. Tile of `tile` metres holds an even count.
  const w = size / Math.round(def.surface.tile / (def.surface.cell ?? 0.1)) / Math.SQRT2;
  const len = w * 6;
  const r = rng(21);
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  const step = w * Math.SQRT2;
  const drawPlank = (x: number, y: number, angle: number) => {
    c.save();
    b.save();
    c.translate(x, y);
    b.translate(x, y);
    c.rotate(angle);
    b.rotate(angle);
    c.fillStyle = shade(def.color, (r() - 0.5) * 0.14);
    c.fillRect(0, 0, len, w);
    c.strokeStyle = rgba('#000000', 0.1);
    c.lineWidth = 1;
    for (let l = 1; l < 4; l++) {
      c.beginPath();
      c.moveTo(0, (w * l) / 4);
      c.lineTo(len, (w * l) / 4 + (r() - 0.5) * 2);
      c.stroke();
    }
    c.strokeStyle = rgba('#000000', 0.35);
    c.lineWidth = 2;
    c.strokeRect(0, 0, len, w);
    b.strokeStyle = '#404040';
    b.lineWidth = 3;
    b.strokeRect(0, 0, len, w);
    c.restore();
    b.restore();
  };
  wrapped(c, size, () => {
    for (let i = -2; i < size / step + 2; i++)
      for (let j = -2; j < size / step + 2; j++) {
        const x = i * step;
        const y = j * step;
        // Zig-zag columns: alternate orientation per column.
        if ((i + j) % 2 === 0) drawPlank(x, y, -Math.PI / 4);
        else drawPlank(x - step / 2, y + step / 2, Math.PI / 4);
      }
  });
};

const tiles: Painter = (c, b, size, def) => {
  const spec = def.surface;
  const n = Math.max(1, Math.round(spec.tile / (spec.cell ?? 0.6)));
  const cell = size / n;
  const grout = Math.max(3, size * 0.006);
  const r = rng(33);
  c.fillStyle = spec.accent ?? shade(def.color, -0.15);
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#404040';
  b.fillRect(0, 0, size, size);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const x = i * cell + grout / 2;
      const y = j * cell + grout / 2;
      c.fillStyle = shade(def.color, (r() - 0.5) * 0.06);
      c.fillRect(x, y, cell - grout, cell - grout);
      b.fillStyle = '#8a8a8a';
      b.fillRect(x, y, cell - grout, cell - grout);
      // Faint veins per tile.
      c.strokeStyle = rgba('#000000', 0.05);
      c.lineWidth = 1.5;
      for (let v = 0; v < 3; v++) {
        c.beginPath();
        c.moveTo(x + r() * cell, y + r() * cell);
        c.bezierCurveTo(
          x + r() * cell,
          y + r() * cell,
          x + r() * cell,
          y + r() * cell,
          x + r() * cell,
          y + r() * cell,
        );
        c.stroke();
      }
    }
  speckle(c, size, 800, '#000000', 0.04, 2, 5);
};

const marble: Painter = (c, b, size, def) => {
  const spec = def.surface;
  const n = Math.max(1, Math.round(spec.tile / (spec.cell ?? 0.8)));
  const cell = size / n;
  const r = rng(77);
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#8a8a8a';
  b.fillRect(0, 0, size, size);
  blotches(c, size, 14, '#d8d3cc', 0.35, 3);
  blotches(c, size, 10, '#ffffff', 0.4, 4);
  // Veins: long translucent bezier strokes, wrapped.
  for (let v = 0; v < 9; v++) {
    const x0 = r() * size;
    const y0 = r() * size;
    wrapped(c, size, () => {
      c.strokeStyle = rgba(spec.accent ?? '#b9b3ad', 0.25 + r() * 0.3);
      c.lineWidth = 1 + r() * 2.5;
      c.beginPath();
      c.moveTo(x0, y0);
      c.bezierCurveTo(
        x0 + (r() - 0.5) * size,
        y0 + (r() - 0.5) * size,
        x0 + (r() - 0.5) * size,
        y0 + (r() - 0.5) * size,
        x0 + (r() - 0.5) * size * 1.5,
        y0 + (r() - 0.5) * size * 1.5,
      );
      c.stroke();
    });
  }
  // Grout lines of the large slabs.
  c.fillStyle = rgba('#000000', 0.18);
  b.fillStyle = '#404040';
  for (let i = 0; i < n; i++) {
    c.fillRect(i * cell, 0, 3, size);
    c.fillRect(0, i * cell, size, 3);
    b.fillRect(i * cell, 0, 4, size);
    b.fillRect(0, i * cell, size, 4);
  }
};

const carpet: Painter = (c, b, size, def) => {
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  speckle(c, size, 26000, '#000000', 0.08, 2.5, 1);
  speckle(c, size, 18000, '#ffffff', 0.09, 2.5, 2);
  speckle(b, size, 30000, '#000000', 0.35, 2, 3);
  speckle(b, size, 30000, '#ffffff', 0.35, 2, 4);
  blotches(c, size, 5, '#000000', 0.02, 9);
};

const concrete: Painter = (c, b, size, def) => {
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  blotches(c, size, 14, '#000000', 0.05, 12);
  blotches(c, size, 10, '#ffffff', 0.06, 13);
  speckle(c, size, 9000, '#000000', 0.07, 2, 14);
  speckle(c, size, 5000, '#ffffff', 0.06, 2, 15);
  speckle(b, size, 6000, '#000000', 0.25, 2, 16);
  // A few hairline cracks.
  const r = rng(17);
  c.strokeStyle = rgba('#000000', 0.12);
  c.lineWidth = 1;
  for (let k = 0; k < 4; k++) {
    const x0 = r() * size;
    const y0 = r() * size;
    wrapped(c, size, () => {
      c.beginPath();
      c.moveTo(x0, y0);
      let x = x0;
      let y = y0;
      for (let s = 0; s < 12; s++) {
        x += (r() - 0.5) * 60;
        y += (r() - 0.3) * 60;
        c.lineTo(x, y);
      }
      c.stroke();
    });
  }
};

const paint: Painter = (c, b, size, def) => {
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  // Roller texture: very fine noise + soft cloudiness.
  speckle(c, size, 14000, '#000000', 0.035, 2, 41);
  speckle(c, size, 10000, '#ffffff', 0.05, 2, 42);
  blotches(c, size, 6, '#ffffff', 0.05, 43);
  speckle(b, size, 12000, '#000000', 0.15, 2, 44);
};

const brick: Painter = (c, b, size, def) => {
  const spec = def.surface;
  const bh = size / Math.round(spec.tile / ((spec.cell ?? 0.25) * 0.3)); // brick 25 × 7.5 cm
  const bw = size / Math.round(spec.tile / (spec.cell ?? 0.25));
  const mortar = Math.max(4, size * 0.01);
  const r = rng(55);
  c.fillStyle = spec.accent ?? '#cfc6ba';
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#3a3a3a';
  b.fillRect(0, 0, size, size);
  const rows = Math.round(size / bh);
  const cols = Math.round(size / bw);
  for (let row = 0; row < rows; row++) {
    const offset = row % 2 === 0 ? 0 : bw / 2;
    for (let col = -1; col <= cols; col++) {
      const x = col * bw + offset + mortar / 2;
      const y = row * bh + mortar / 2;
      c.fillStyle = shade(def.color, (r() - 0.5) * 0.12);
      c.fillRect(x, y, bw - mortar, bh - mortar);
      b.fillStyle = '#9a9a9a';
      b.fillRect(x, y, bw - mortar, bh - mortar);
    }
  }
  speckle(c, size, 12000, '#000000', 0.06, 2, 56);
  speckle(c, size, 6000, '#ffffff', 0.07, 2, 57);
  speckle(b, size, 8000, '#000000', 0.25, 2, 58);
};

const stripes: Painter = (c, b, size, def) => {
  const n = 6; // stripes per tile
  const w = size / n;
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  c.fillStyle = def.surface.accent ?? shade(def.color, -0.1);
  for (let i = 0; i < n; i += 2) c.fillRect(i * w, 0, w, size);
  // Thin pin stripe inside the light band.
  c.fillStyle = rgba(def.surface.accent ?? '#000000', 0.35);
  for (let i = 1; i < n; i += 2) c.fillRect(i * w + w / 2 - 2, 0, 4, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  speckle(c, size, 8000, '#000000', 0.03, 2, 61);
  speckle(b, size, 8000, '#000000', 0.12, 2, 62);
};

const damask: Painter = (c, b, size, def) => {
  const accent = def.surface.accent ?? shade(def.color, -0.15);
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  const motif = (cx: number, cy: number, s: number) => {
    c.save();
    c.translate(cx, cy);
    c.fillStyle = rgba(accent, 0.9);
    c.strokeStyle = rgba(accent, 0.9);
    c.lineWidth = 3;
    // Central lozenge
    c.beginPath();
    c.moveTo(0, -s * 0.5);
    c.quadraticCurveTo(s * 0.22, -s * 0.22, 0, 0);
    c.quadraticCurveTo(-s * 0.22, -s * 0.22, 0, -s * 0.5);
    c.fill();
    c.beginPath();
    c.moveTo(0, s * 0.5);
    c.quadraticCurveTo(s * 0.22, s * 0.22, 0, 0);
    c.quadraticCurveTo(-s * 0.22, s * 0.22, 0, s * 0.5);
    c.fill();
    // Side scrolls
    for (const dir of [-1, 1]) {
      c.beginPath();
      c.moveTo(0, 0);
      c.bezierCurveTo(
        dir * s * 0.25,
        -s * 0.3,
        dir * s * 0.55,
        -s * 0.15,
        dir * s * 0.45,
        s * 0.05,
      );
      c.bezierCurveTo(dir * s * 0.4, s * 0.2, dir * s * 0.2, s * 0.15, dir * s * 0.15, 0);
      c.stroke();
      c.beginPath();
      c.arc(dir * s * 0.45, s * 0.08, s * 0.05, 0, Math.PI * 2);
      c.fill();
    }
    // Small dots around
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      c.beginPath();
      c.arc(Math.cos(a) * s * 0.62, Math.sin(a) * s * 0.62, s * 0.025, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  };
  const half = size / 2;
  wrapped(c, size, () => {
    motif(half / 2, half / 2, half * 0.7);
    motif(half + half / 2, half + half / 2, half * 0.7);
    motif(half + half / 2, half / 2, half * 0.42);
    motif(half / 2, half + half / 2, half * 0.42);
  });
  speckle(c, size, 6000, '#000000', 0.03, 2, 71);
};

const geometric: Painter = (c, b, size, def) => {
  const accent = def.surface.accent ?? shade(def.color, 0.2);
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  // Hexagon lattice: 4 columns × (rows) so it wraps.
  const cols = 4;
  const w = size / cols; // hex width
  const h = w / Math.sqrt(3); // side length
  const rowH = h * 1.5;
  const rows = Math.round(size / rowH);
  const rh = size / rows;
  c.strokeStyle = rgba(accent, 0.85);
  c.lineWidth = 3;
  wrapped(c, size, () => {
    for (let row = -1; row <= rows; row++)
      for (let col = -1; col <= cols; col++) {
        const cx = col * w + (row % 2 === 0 ? 0 : w / 2);
        const cy = row * rh;
        c.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = Math.PI / 6 + (k * Math.PI) / 3;
          const x = cx + Math.cos(a) * (h * 0.96);
          const y = cy + Math.sin(a) * (h * 0.96) * (rh / rowH);
          if (k === 0) c.moveTo(x, y);
          else c.lineTo(x, y);
        }
        c.closePath();
        c.stroke();
      }
  });
  speckle(c, size, 8000, '#000000', 0.04, 2, 81);
};

const floral: Painter = (c, b, size, def) => {
  const accent = def.surface.accent ?? shade(def.color, -0.2);
  const leaf = shade(accent, -0.25);
  const r = rng(91);
  c.fillStyle = def.color;
  c.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  const flower = (x: number, y: number, s: number, rot: number) => {
    c.save();
    c.translate(x, y);
    c.rotate(rot);
    // Stem + leaves
    c.strokeStyle = rgba(leaf, 0.8);
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(0, s * 0.2);
    c.quadraticCurveTo(s * 0.2, s * 0.8, -s * 0.1, s * 1.4);
    c.stroke();
    c.fillStyle = rgba(leaf, 0.75);
    for (const [ox, oy, a] of [
      [s * 0.12, s * 0.7, -0.6],
      [-s * 0.05, s * 1.05, 0.8],
    ] as const) {
      c.save();
      c.translate(ox, oy);
      c.rotate(a);
      c.beginPath();
      c.ellipse(0, 0, s * 0.28, s * 0.11, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
    // Petals
    c.fillStyle = rgba(accent, 0.85);
    for (let k = 0; k < 6; k++) {
      c.save();
      c.rotate((k * Math.PI) / 3);
      c.beginPath();
      c.ellipse(0, -s * 0.26, s * 0.13, s * 0.26, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
    c.fillStyle = rgba('#f5e6b8', 0.95);
    c.beginPath();
    c.arc(0, 0, s * 0.11, 0, Math.PI * 2);
    c.fill();
    c.restore();
  };
  const cells = 3;
  const cell = size / cells;
  wrapped(c, size, () => {
    for (let i = 0; i < cells; i++)
      for (let j = 0; j < cells; j++) {
        const x = i * cell + cell * (0.3 + r() * 0.4);
        const y = j * cell + cell * (0.25 + r() * 0.4);
        flower(x, y, cell * (0.22 + r() * 0.08), (r() - 0.5) * 1.2);
      }
  });
  speckle(c, size, 6000, '#000000', 0.03, 2, 92);
};

const PAINTERS: Record<MaterialDef['surface']['kind'], Painter> = {
  planks,
  herringbone,
  tiles,
  marble,
  carpet,
  concrete,
  paint,
  brick,
  stripes,
  damask,
  geometric,
  floral,
};

const BUMP_SCALE: Record<MaterialDef['surface']['kind'], number> = {
  planks: 0.6,
  herringbone: 0.6,
  tiles: 0.5,
  marble: 0.15,
  carpet: 0.35,
  concrete: 0.3,
  paint: 0.08,
  brick: 0.9,
  stripes: 0.1,
  damask: 0.08,
  geometric: 0.08,
  floral: 0.08,
};

function paintSurface(
  def: MaterialDef,
  size: number,
): { color: HTMLCanvasElement; bump: HTMLCanvasElement } {
  const color = document.createElement('canvas');
  const bump = document.createElement('canvas');
  color.width = color.height = size;
  bump.width = bump.height = size;
  PAINTERS[def.surface.kind](textureContext(color)!, textureContext(bump)!, size, def);
  return { color, bump };
}

/** Colour + bump maps for a material key (cached). */
export function surfaceMaps(key: string): SurfaceMaps {
  const hit = cache.get(key);
  if (hit) return hit;
  const def = materialByKey(key);
  const { color, bump } = paintSurface(def, SIZE);
  const map = new CanvasTexture(color);
  map.colorSpace = SRGBColorSpace;
  map.wrapS = map.wrapT = RepeatWrapping;
  map.anisotropy = 8;
  map.repeat.set(1 / def.surface.tile, 1 / def.surface.tile);
  const bumpMap = new CanvasTexture(bump);
  bumpMap.wrapS = bumpMap.wrapT = RepeatWrapping;
  bumpMap.anisotropy = 8;
  bumpMap.repeat.copy(map.repeat);
  const maps: SurfaceMaps = {
    map,
    bumpMap,
    bumpScale: BUMP_SCALE[def.surface.kind] * 0.01,
    repeat: 1 / def.surface.tile,
  };
  cache.set(key, maps);
  return maps;
}

/** The swatch preview if it was already made, without painting anything. */
export function cachedSurfacePreview(key: string): string | undefined {
  return previewCache.get(key);
}

/**
 * Small data URL of the same surface for swatches in the panel (cached). JPEG on purpose: these
 * textures are noise, which PNG encodes slowly (about half the cost of a preview) into ~150 KB each.
 */
export function surfacePreviewUrl(key: string): string {
  const hit = previewCache.get(key);
  if (hit) return hit;
  const { color } = paintSurface(materialByKey(key), 256);
  const url = color.toDataURL('image/jpeg', 0.85);
  previewCache.set(key, url);
  return url;
}
