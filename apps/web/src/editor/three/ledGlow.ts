/**
 * The soft light of a storage item's LED strips (owner feedback: a strip must not look like a bare bright bar). No light, geometry, texture
 * or draw call: the carcass material adds a warm emissive term in its fragment shader, from the strip down over the cell it lights (the
 * ceiling, both sides, the back and the panel under it), falling off smoothly. So it is not pickable and cannot z-fight, and the Render view
 * (which lights from the strips themselves) never runs the patch. The "Gizli LED" switch is one uniform.
 *
 * A bookcase can hold far more strips than uniforms allow (one per shelf cell), and the cells of one bay never overlap, so the strips
 * are grouped into columns (one per bay) whose cells sit, sorted by height, in a small float texture: a fragment finds the one cell it
 * lies in by bisection, so the cost does not grow with the strip count and no strip is ever dropped.
 */
import { Color, DataTexture, FloatType, type Material, type MeshStandardMaterial, RGBAFormat, Vector4, type WebGLProgramParametersWithUniforms } from 'three';
import { partsToMeshSet, type Part } from '@keyif/scene-engine';
import { STORAGE_BAYS_MAX, STORAGE_ZONES_MAX } from '@keyif/scene-schema';
import { LED_LOOK } from './ledLook';

/** Columns (bays) and lit cells per column the glow holds: the schema's own maxima (a shelf zone has at most 9 cells). */
export const LED_GLOW_COLUMNS = STORAGE_BAYS_MAX;
export const LED_GLOW_ROWS = STORAGE_ZONES_MAX * 9;
/** Bisection steps that cover `LED_GLOW_ROWS`. */
const STEPS = Math.ceil(Math.log2(LED_GLOW_ROWS + 1));
/** The tuning of the glow: strength, the half-strength distance, and where it has faded out (m). */
export const LED_GLOW = { strength: 1.1, soft: 0.2, reach: 0.85 } as const;

/** One lit cell in module space (m): the strip's x span, underside height and centre depth, and the floor and ceiling of what it lights. */
export interface LedGlowCell {
  x0: number;
  x1: number;
  y: number;
  z: number;
  floor: number;
  ceiling: number;
}

type Box = { min: [number, number, number]; max: [number, number, number] };

function boxOf(parts: readonly Part[], part: Part): Box | null {
  const box: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const data of Object.values(partsToMeshSet(parts, (p) => p === part).meshes))
    for (let i = 0; i < data.positions.length; i++) {
      const k = i % 3;
      box.min[k] = Math.min(box.min[k]!, data.positions[i]!);
      box.max[k] = Math.max(box.max[k]!, data.positions[i]!);
    }
  return box.min[0] <= box.max[0] ? box : null;
}

/** The lit cell of every `LED_STRIP` part: it ends at the first fixed horizontal panel under the strip. */
export function ledGlowCells(parts: readonly Part[]): LedGlowCell[] {
  const strips = parts.filter((p) => p.role === 'LED_STRIP');
  if (!strips.length) return [];
  const panels = parts.filter((p) => p.thicknessAxis === 'y' && p.group === undefined && p.kind !== 'HARDWARE').flatMap((p) => boxOf(parts, p) ?? []);
  return strips.flatMap((strip) => {
    const b = boxOf(parts, strip);
    if (!b) return [];
    const mid = (b.min[0] + b.max[0]) / 2;
    const below = panels.filter((p) => p.min[0] <= mid && p.max[0] >= mid && p.max[1] < b.min[1] - 0.02).map((p) => p.max[1]);
    return [{ x0: b.min[0], x1: b.max[0], y: b.min[1], z: (b.min[2] + b.max[2]) / 2, floor: below.length ? Math.max(...below) : b.min[1] - LED_GLOW.reach, ceiling: b.max[1] }];
  });
}

type GlowUniforms = { uGlowCol: { value: Vector4[] }; uGlowCells: { value: DataTexture }; uGlowCount: { value: number }; uGlowStrength: { value: number }; uGlowColour: { value: Color } };
const glowUniforms = new WeakMap<Material, GlowUniforms>();

export const LED_GLOW_PROGRAM_KEY = 'cv3-led-glow';

const f = (n: number) => n.toFixed(4);
const VERTEX_DECL = 'varying vec3 vGlowPos;\nvarying vec3 vGlowNormal;\n';
const FRAGMENT_DECL = `uniform vec4 uGlowCol[ ${LED_GLOW_COLUMNS} ];\nuniform highp sampler2D uGlowCells;\nuniform int uGlowCount;\nuniform float uGlowStrength;\nuniform vec3 uGlowColour;\n${VERTEX_DECL}`;
/** col = (x0, x1, z, cells), texel (row, column) = (floor, ceiling, strip underside). The sides sit 10 mm past the strip ends: 12 mm of margin reaches them and no further. */
const FRAGMENT_GLSL = `if ( uGlowStrength > 0.0 ) {
  vec3 glowN = normalize( vGlowNormal );
  vec3 p = vGlowPos;
  float glow = 0.0;
  for ( int i = 0; i < ${LED_GLOW_COLUMNS}; i ++ ) {
    if ( i >= uGlowCount ) break;
    vec4 col = uGlowCol[ i ];
    if ( p.x < col.x - 0.012 || p.x > col.y + 0.012 ) continue;
    int count = int( col.w );
    int lo = 0;
    int hi = count;
    for ( int s = 0; s < ${STEPS}; s ++ ) {
      if ( lo >= hi ) break;
      int mid = ( lo + hi ) / 2;
      if ( texelFetch( uGlowCells, ivec2( mid, i ), 0 ).y + 0.001 < p.y ) lo = mid + 1; else hi = mid;
    }
    if ( lo >= count ) continue;
    vec3 cell = texelFetch( uGlowCells, ivec2( lo, i ), 0 ).xyz;
    if ( p.y < cell.x - 0.002 ) continue;
    vec3 toStrip = vec3( clamp( p.x, col.x, col.y ), cell.z, col.z ) - p;
    float r = length( toStrip );
    float fall = 1.0 / ( 1.0 + r * r / ${f(LED_GLOW.soft * LED_GLOW.soft)} ) * ( 1.0 - smoothstep( ${f(LED_GLOW.reach * 0.4)}, ${f(LED_GLOW.reach)}, r ) );
    float facing = clamp( dot( glowN, toStrip / max( r, 0.0001 ) ) * 0.6 + 0.4, 0.0, 1.0 );
    float ends = mix( 0.65, 1.0, smoothstep( -0.01, 0.12, min( p.x - col.x, col.y - p.x ) ) );
    glow = max( glow, fall * facing * ends );
  }
  totalEmissiveRadiance += uGlowColour * ( diffuseColor.rgb * 0.85 + 0.03 ) * ( glow * uGlowStrength );
}
`;

const MAIN = 'void main() {';
const BEGIN_VERTEX = '#include <begin_vertex>';
const EMISSIVE_FRAGMENT = '#include <emissivemap_fragment>';

/** Splice the glow into a program's sources; false (sources untouched) when an anchor is absent. */
export function patchLedGlowShader(shader: Pick<WebGLProgramParametersWithUniforms, 'vertexShader' | 'fragmentShader' | 'uniforms'>, uniforms: GlowUniforms): boolean {
  if (!shader.vertexShader.includes(MAIN) || !shader.vertexShader.includes(BEGIN_VERTEX) || !shader.fragmentShader.includes(MAIN) || !shader.fragmentShader.includes(EMISSIVE_FRAGMENT)) return false;
  shader.vertexShader = shader.vertexShader.replace(MAIN, `${VERTEX_DECL}${MAIN}`).replace(BEGIN_VERTEX, `${BEGIN_VERTEX}\nvGlowPos = transformed;\nvGlowNormal = objectNormal;`);
  shader.fragmentShader = shader.fragmentShader.replace(MAIN, `${FRAGMENT_DECL}${MAIN}`).replace(EMISSIVE_FRAGMENT, `${EMISSIVE_FRAGMENT}\n${FRAGMENT_GLSL}`);
  Object.assign(shader.uniforms, uniforms);
  return true;
}

/** Wraps the (fresh, unshared) carcass material's compile hook with the glow; dark until `setLedGlow`. */
export function applyLedGlow(material: MeshStandardMaterial): MeshStandardMaterial {
  if (glowUniforms.has(material)) return material;
  const cells = new DataTexture(new Float32Array(LED_GLOW_ROWS * LED_GLOW_COLUMNS * 4), LED_GLOW_ROWS, LED_GLOW_COLUMNS, RGBAFormat, FloatType);
  cells.needsUpdate = true;
  material.addEventListener('dispose', () => cells.dispose());
  const uniforms: GlowUniforms = { uGlowCol: { value: Array.from({ length: LED_GLOW_COLUMNS }, () => new Vector4()) }, uGlowCells: { value: cells }, uGlowCount: { value: 0 }, uGlowStrength: { value: 0 }, uGlowColour: { value: new Color(LED_LOOK.emissive) } };
  glowUniforms.set(material, uniforms);
  const previousCompile = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = (parameters, renderer) => {
    previousCompile.call(material, parameters, renderer);
    patchLedGlowShader(parameters, uniforms);
  };
  material.customProgramCacheKey = () => {
    const current = material.onBeforeCompile;
    material.onBeforeCompile = previousCompile;
    try {
      return `${previousKey.call(material)}|${LED_GLOW_PROGRAM_KEY}`;
    } finally {
      material.onBeforeCompile = current;
    }
  };
  return material;
}

/** The cells grouped by strip span (one column per bay), each column bottom to top. */
export function ledGlowColumns(cells: readonly LedGlowCell[]): LedGlowCell[][] {
  const columns = new Map<string, LedGlowCell[]>();
  for (const c of cells) {
    const key = `${c.x0.toFixed(3)}|${c.x1.toFixed(3)}|${c.z.toFixed(3)}`;
    columns.set(key, [...(columns.get(key) ?? []), c]);
  }
  return [...columns.values()].map((column) => column.sort((a, b) => a.ceiling - b.ceiling));
}

/** The cells a patched material glows in, and the switch. Uniforms and one small texture, no recompile. */
export function setLedGlow(material: Material, cells: readonly LedGlowCell[], on: boolean): void {
  const uniforms = glowUniforms.get(material);
  if (!uniforms) return;
  const texture = uniforms.uGlowCells.value;
  const data = texture.image.data as Float32Array;
  const columns = ledGlowColumns(cells).slice(0, LED_GLOW_COLUMNS);
  columns.forEach((column, i) => {
    const rows = column.slice(0, LED_GLOW_ROWS);
    const first = rows[0]!;
    uniforms.uGlowCol.value[i]!.set(first.x0, first.x1, first.z, rows.length);
    rows.forEach((c, row) => data.set([c.floor, c.ceiling, c.y, 0], (i * LED_GLOW_ROWS + row) * 4));
  });
  texture.needsUpdate = true;
  uniforms.uGlowCount.value = columns.length;
  uniforms.uGlowStrength.value = on && columns.length ? LED_GLOW.strength : 0;
}

/**
 * S7-07d: the switch only (the "Gizli LED" switch AND the bake gate), for cells already set by `setLedGlow`: one uniform, the cell
 * texture is not re-uploaded. No glow without cells.
 */
export function setLedGlowStrength(material: Material, on: boolean): void {
  const uniforms = glowUniforms.get(material);
  if (!uniforms) return;
  uniforms.uGlowStrength.value = on && uniforms.uGlowCount.value > 0 ? LED_GLOW.strength : 0;
}
