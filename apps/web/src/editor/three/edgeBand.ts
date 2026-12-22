import type { Material, WebGLProgramParametersWithUniforms } from 'three';

/**
 * CV3-09r-2: the edge band of cabinet panels, drawn in the fragment shader. No extra triangles, no extra draw call, no texture.
 *
 * Every carcass and front face carries `aEdge` = (u, v, width, height) in metres (engine `MeshData.edge`): its position inside the flat
 * face and the face extent. The distance to the nearest face edge is then `min(u, width - u, v, height - v)`. Near an edge the diffuse
 * colour gets a slightly lighter, rounded-looking band (the edge banding strip), preceded by a hair of shade just inside it (the
 * softened corner). A thin face (the 18 mm side of a panel) is all band. The band is anti-aliased with `fwidth` and fades out when it
 * would be thinner than a pixel, so far away it simply is not there instead of shimmering.
 *
 * Every number is baked into the GLSL (no uniforms), so all banded cabinet materials share one compiled program (the cache key below
 * names the version). The Render view's tracer never sees any of this: it gets plain materials built from colour, map and roughness.
 */
export const EDGE_BAND = {
  /** Width of the lighter band on a large face, metres (edge banding strip plus the hint of a rounded corner). */
  width: 0.0018,
  /** Band colour: `colour * gain + add` (a lighter edge; on near-white it adds only a little, on dark finishes it reads as a pale edge). */
  gain: 1.16,
  add: 0.035,
  /** Width of the soft shade just inside the band, and how much it darkens (fraction). */
  roundWidth: 0.0013,
  roundDark: 0.07,
  /** A face thinner than this (metres) is an edge face: all band. */
  thinFace: 0.03,
  /** Metres per pixel at which the band starts to fade, and at which it is gone (about 2.5 m and 7 m from the camera). */
  fadeNear: 0.0025,
  fadeFar: 0.007,
} as const;

/** Part of the program cache key: bump when the GLSL below changes. */
export const EDGE_BAND_PROGRAM_KEY = 'edge-band-v1';

const f = (n: number) => n.toFixed(5);

const VERTEX_DECLARATIONS = 'attribute vec4 aEdge;\nvarying vec4 vEdge;\n';

const FRAGMENT_DECLARATIONS = 'varying vec4 vEdge;\n';

/** After `color_fragment`: `diffuseColor` already holds the map, the material colour and the baked occlusion. */
export const EDGE_BAND_GLSL = `float edgeD = min( min( vEdge.x, vEdge.z - vEdge.x ), min( vEdge.y, vEdge.w - vEdge.y ) );
float edgePx = max( fwidth( edgeD ), 0.00001 );
if ( vEdge.z > 0.0 ) {
	float edgeCover = clamp( ( ${f(EDGE_BAND.width)} - edgeD ) / edgePx + 0.5, 0.0, 1.0 ) * ( 1.0 - smoothstep( ${f(EDGE_BAND.fadeNear)}, ${f(EDGE_BAND.fadeFar)}, edgePx ) );
	float edgeThin = step( min( vEdge.z, vEdge.w ), ${f(EDGE_BAND.thinFace)} );
	float edgeRound = ( 1.0 - clamp( ( edgeD - ${f(EDGE_BAND.width)} ) / ${f(EDGE_BAND.roundWidth)}, 0.0, 1.0 ) ) * ( 1.0 - edgeCover ) * ( 1.0 - smoothstep( ${f(EDGE_BAND.fadeNear)}, ${f(EDGE_BAND.fadeFar)}, edgePx ) );
	diffuseColor.rgb *= 1.0 - ${f(EDGE_BAND.roundDark)} * edgeRound * ( 1.0 - edgeThin );
	diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * ${f(EDGE_BAND.gain)} + ${f(EDGE_BAND.add)}, max( edgeCover, edgeThin ) );
}
`;

const MAIN = 'void main() {';
const BEGIN_VERTEX = '#include <begin_vertex>';
const COLOR_FRAGMENT = '#include <color_fragment>';

/** Splice the band into a program's shader sources; false (sources untouched) when an anchor is absent. */
export function patchEdgeBandShader(shader: Pick<WebGLProgramParametersWithUniforms, 'vertexShader' | 'fragmentShader'>): boolean {
  if (!shader.vertexShader.includes(MAIN) || !shader.vertexShader.includes(BEGIN_VERTEX) || !shader.fragmentShader.includes(COLOR_FRAGMENT)) return false;
  shader.vertexShader = shader.vertexShader.replace(MAIN, `${VERTEX_DECLARATIONS}${MAIN}`).replace(BEGIN_VERTEX, `${BEGIN_VERTEX}\nvEdge = aEdge;`);
  shader.fragmentShader = FRAGMENT_DECLARATIONS + shader.fragmentShader.replace(COLOR_FRAGMENT, `${COLOR_FRAGMENT}\n${EDGE_BAND_GLSL}`);
  return true;
}

/**
 * Give a material the edge band. Every material made this way shares one program (the key is constant); its geometry must carry
 * `aEdge` (`toGeometry(mesh, ..., true)`), otherwise the attribute reads whatever the last draw left in the generic slot.
 */
export function applyEdgeBand(material: Material): void {
  material.onBeforeCompile = (parameters) => {
    patchEdgeBandShader(parameters);
  };
  material.customProgramCacheKey = () => EDGE_BAND_PROGRAM_KEY;
  (material.userData as Record<string, unknown>).edgeBand = true;
}
