import { describe, expect, it } from 'vitest';
import { MeshStandardMaterial, ShaderLib, UniformsUtils } from 'three';
import type { Part } from '@keyif/scene-engine';
import { LED_GLOW, LED_GLOW_COLUMNS, LED_GLOW_ROWS, applyLedGlow, ledGlowCells, ledGlowColumns, patchLedGlowShader, setLedGlow, setLedGlowStrength } from './ledGlow';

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
    expect(uniforms.uGlowCount!.value).toBe(1); // one column (bay) of two cells
    expect(uniforms.uGlowStrength!.value).toBe(LED_GLOW.strength);
    setLedGlow(material, ledGlowCells(parts(true)), false);
    expect(uniforms.uGlowStrength!.value).toBe(0);
    expect(material.version).toBe(0);
    material.dispose();
  });

  it('S7-07d: the strength-only setter flips the switch AND the bake gate without re-uploading the cell texture; no cells, no glow', () => {
    const material = applyLedGlow(new MeshStandardMaterial());
    const uniforms = compiled(material).uniforms as unknown as Record<string, { value: { version: number } & number }>;
    setLedGlow(material, ledGlowCells(parts(true)), false);
    const texture = uniforms.uGlowCells!.value as unknown as { version: number };
    const version = texture.version;
    setLedGlowStrength(material, true);
    expect(uniforms.uGlowStrength!.value).toBe(LED_GLOW.strength);
    setLedGlowStrength(material, false);
    expect(uniforms.uGlowStrength!.value).toBe(0);
    expect(texture.version).toBe(version);
    setLedGlow(material, [], false);
    setLedGlowStrength(material, true);
    expect(uniforms.uGlowStrength!.value).toBe(0);
    expect(material.version).toBe(0);
    material.dispose();
  });

  it('drops no strip of the largest bookcase: every bay is a column, sorted by height in the cell texture', () => {
    const cells = Array.from({ length: LED_GLOW_COLUMNS }, (_, bay) => Array.from({ length: LED_GLOW_ROWS }, (__, k) => ({ x0: bay, x1: bay + 0.5, y: k + 0.5, z: 0.1, floor: k, ceiling: k + 0.5 })).reverse()).flat();
    const columns = ledGlowColumns(cells);
    expect(columns.map((c) => c.length)).toEqual(Array(LED_GLOW_COLUMNS).fill(LED_GLOW_ROWS));
    const material = applyLedGlow(new MeshStandardMaterial());
    const uniforms = compiled(material).uniforms as unknown as { uGlowCol: { value: { w: number }[] }; uGlowCells: { value: { image: { data: Float32Array } } } };
    setLedGlow(material, cells, true);
    expect(uniforms.uGlowCol.value.map((v) => v.w)).toEqual(Array(LED_GLOW_COLUMNS).fill(LED_GLOW_ROWS));
    const data = uniforms.uGlowCells.value.image.data;
    expect([data[0], data[1], data[4], data[data.length - 4]]).toEqual([0, 0.5, 1, LED_GLOW_ROWS - 1]);
    material.dispose();
  });

  it('leaves unknown shader sources untouched', () => {
    const shader = { vertexShader: 'x', fragmentShader: 'y', uniforms: {} };
    expect(patchLedGlowShader(shader, {} as never)).toBe(false);
    expect(shader).toEqual({ vertexShader: 'x', fragmentShader: 'y', uniforms: {} });
  });
});
