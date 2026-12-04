import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial, ShaderLib, UniformsUtils } from 'three';
import type { Part } from '@keyif/scene-engine';
import { LED_GLOW, applyLedGlow, ledGlowCells, patchLedGlowShader, setLedGlow } from './ledGlow';

// 0.1 mm units: a floor panel, a shelf at 1.4 m and a top panel at 2 m; one bay with a strip under the top and one under the shelf.
const part = (key: string, role: Part['role'], size: [number, number, number], position: [number, number, number], kind: Part['kind'] = 'PANEL'): Part =>
  ({ key, role, kind, visible: true, sizeMm: size, thicknessAxis: 'y', positionMm: position, slot: kind === 'PANEL' ? 'carcass' : 'metal', grainAlongLength: null });
const panels = [part('bottom', 'BOTTOM', [8000, 5000, 180], [4000, 90, 2500]), part('shelf', 'SHELF', [8000, 5000, 180], [4000, 14_000, 2500]), part('top', 'TOP', [8000, 5000, 180], [4000, 19_910, 2500])];
const strips = [part('led-1', 'LED_STRIP', [7800, 160, 80], [4000, 19_780, 4000], 'HARDWARE'), part('led-2', 'LED_STRIP', [7800, 160, 80], [4000, 13_870, 4000], 'HARDWARE')];
const parts = (led: boolean) => (led ? [...panels, ...strips] : panels);

const compiled = (material: MeshStandardMaterial) => {
  const shader = { vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader, uniforms: UniformsUtils.clone(ShaderLib.standard.uniforms) };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
};

describe('ledGlow', () => {
  it('no strips, no cells', () => {
    expect(ledGlowCells(parts(false))).toEqual([]);
  });

  it('one cell per strip, ending at the first fixed panel under it', () => {
    const cells = ledGlowCells(parts(true));
    expect(cells).toHaveLength(2);
    const [upper, lower] = cells;
    for (const c of cells) {
      expect(c.floor).toBeLessThan(c.y);
      expect(c.ceiling).toBeGreaterThan(c.y);
      expect(c.x1).toBeGreaterThan(c.x0);
    }
    // The upper cell stops at the shelf, the lower one at the bottom panel.
    expect(upper!.floor).toBeCloseTo(1.409, 3);
    expect(lower!.floor).toBeCloseTo(0.018, 3);
  });

  it('patches the standard shader once and follows the switch by uniforms only', () => {
    const material = applyLedGlow(new MeshStandardMaterial());
    expect(applyLedGlow(material)).toBe(material);
    const shader = compiled(material);
    expect(shader.fragmentShader.match(/uGlowColour \*/g)).toHaveLength(1);
    const uniforms = shader.uniforms as unknown as Record<string, { value: number }>;
    setLedGlow(material, ledGlowCells(parts(true)), true);
    expect(uniforms.uGlowCount!.value).toBe(2);
    expect(uniforms.uGlowStrength!.value).toBe(LED_GLOW.strength);
    setLedGlow(material, ledGlowCells(parts(true)), false);
    expect(uniforms.uGlowStrength!.value).toBe(0);
    expect(material.version).toBe(0);
    material.dispose();
  });

  it('leaves unknown shader sources untouched', () => {
    const shader = { vertexShader: 'x', fragmentShader: 'y', uniforms: {} };
    expect(patchLedGlowShader(shader, {} as never)).toBe(false);
    expect(shader).toEqual({ vertexShader: 'x', fragmentShader: 'y', uniforms: {} });
  });
});
