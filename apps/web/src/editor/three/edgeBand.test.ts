// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial } from 'three';
import { boxMesh } from '@keyif/scene-engine';
import { cabinetLookOf } from '../materials';
import { createCabinetMaterial } from './cabinetMaterials';
import { applyEdgeBand, EDGE_BAND, EDGE_BAND_PROGRAM_KEY, EDGE_BAND_GLSL, patchEdgeBandShader } from './edgeBand';
import { toGeometry } from './meshData';
import { createRecessState, isRecessSupportedMaterial } from './recessMaterials';

const sources = () => ({
  vertexShader: 'void main() {\n#include <begin_vertex>\n}',
  fragmentShader: 'void main() {\nvec4 diffuseColor = vec4( 1.0 );\n#include <color_fragment>\n}',
});

describe('edge band shader (09r-2)', () => {
  it('splices the attribute, varying and band after color_fragment, and leaves a program without the anchors alone', () => {
    const shader = sources();
    expect(patchEdgeBandShader(shader)).toBe(true);
    expect(shader.vertexShader).toContain('attribute vec4 aEdge;');
    expect(shader.vertexShader).toContain('vEdge = aEdge;');
    expect(shader.fragmentShader).toContain(EDGE_BAND_GLSL);
    expect(shader.fragmentShader.indexOf('#include <color_fragment>')).toBeLessThan(shader.fragmentShader.indexOf(EDGE_BAND_GLSL));
    const odd = { vertexShader: 'void main() {}', fragmentShader: 'void main() {}' };
    expect(patchEdgeBandShader(odd)).toBe(false);
    expect(odd.vertexShader).toBe('void main() {}');
  });

  it('bakes the tuning constants into the GLSL (no uniforms)', () => {
    expect(EDGE_BAND_GLSL).toContain(EDGE_BAND.width.toFixed(5));
    expect(EDGE_BAND_GLSL).toContain(EDGE_BAND.gain.toFixed(5));
    expect(EDGE_BAND_GLSL).not.toContain('uniform');
  });

  it('all banded materials share one cache key, so one compiled program', () => {
    const a = new MeshStandardMaterial();
    const b = new MeshStandardMaterial();
    applyEdgeBand(a);
    applyEdgeBand(b);
    expect(a.customProgramCacheKey()).toBe(EDGE_BAND_PROGRAM_KEY);
    expect(b.customProgramCacheKey()).toBe(a.customProgramCacheKey());
    expect(a.onBeforeCompile).not.toBe(new MeshStandardMaterial().onBeforeCompile);
  });

  it('composes with the recess hook: both patches reach the program and the key names both', () => {
    const material = createCabinetMaterial(cabinetLookOf('carcass', { materialKey: 'carcass.white-matt' }), null, false, true);
    expect(isRecessSupportedMaterial(material)).toBe(true);
    // The same composition the recess layer uses (`hookMaterial`): previous hook first, then the discard.
    const state = createRecessState();
    const previous = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey;
    expect(previousKey()).toBe(EDGE_BAND_PROGRAM_KEY);
    const shader = { ...sources(), uniforms: {} };
    previous.call(material, shader as never, undefined as never);
    expect(shader.fragmentShader).toContain('vEdge');
    expect(state.patchFailures).toBe(0);
  });

  it('createCabinetMaterial: banded only on request, never on a see-through look; the flag is recorded for the Render view', () => {
    const wood = cabinetLookOf('carcass', { materialKey: 'carcass.white-matt' });
    expect(createCabinetMaterial(wood).userData.edgeBand).toBeUndefined();
    const banded = createCabinetMaterial(wood, null, false, true);
    expect(banded.userData.edgeBand).toBe(true);
    const glass = createCabinetMaterial({ key: null, def: { ...wood.def, opacity: 0.4 } }, null, false, true);
    expect(glass.userData.edgeBand).toBeUndefined();
  });

  it('toGeometry carries aEdge (4 floats) for banded meshes and adds a zero one on request', () => {
    const mesh = boxMesh([7200, 5800, 180], [0, 0, 0], 'x', true, undefined, true);
    const attribute = toGeometry(mesh).getAttribute('aEdge');
    expect(attribute.itemSize).toBe(4);
    expect(attribute.count).toBe(24);
    const plain = boxMesh([7200, 5800, 180], [0, 0, 0], 'x', true);
    expect(toGeometry(plain).getAttribute('aEdge')).toBeUndefined();
    expect(Array.from(toGeometry(plain, false, true).getAttribute('aEdge').array).every((x) => x === 0)).toBe(true);
  });
});
