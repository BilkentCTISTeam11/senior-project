import { describe, expect, it } from 'vitest';
import { boxesGlb, type GlbPart } from './__fixtures__/oc21-glb';
import { glbPartMeshes } from './agent-thickness';
import { glbTransparentParts, partVisibility, VISIBILITY_VIEWS } from './agent-visibility';

const part = (name: string, min: [number, number, number], max: [number, number, number], material = 'white'): GlbPart => ({ name, material, boxes: [{ min, max }] });
/** A box body 588 wide, its front at y -278 (an appliance, a cabinet). */
const BODY = part('body', [-294, -278, 0], [294, 308, 822]);
const read = (parts: readonly GlbPart[]) => {
  const glb = boxesGlb(parts);
  return partVisibility(glbPartMeshes(glb)!, glbTransparentParts(glb))!;
};
const sight = (parts: readonly GlbPart[], name: string) => read(parts).parts.find((entry) => entry.part === name)!;

describe('OC-30 step 4 (sc-5a): which parts of a build can be seen', () => {
  it('draws 14 views: the 6 axes and the 8 diagonals', () => {
    expect(VISIBILITY_VIEWS).toHaveLength(14);
    expect(new Set(VISIBILITY_VIEWS.map((view) => view.name)).size).toBe(14);
  });

  it('a panel 0.5 mm behind the body\'s front face is hidden, just under the body, from the front (batch 1\'s M09 display)', () => {
    const display = sight([BODY, part('display', [110, -277.5, 663], [280, -274.5, 753], 'black')], 'display');
    expect(display.visiblePx).toBe(0);
    expect(display.coverPx).toBeGreaterThan(100);
    expect(display.under).toMatchObject({ view: 'front', share: 1, medianMm: 0.5, over: 'body' });
  });

  it('the same panel 0.5 mm proud, or flush with the face, is seen', () => {
    expect(sight([BODY, part('display', [110, -278.5, 663], [280, -275.5, 753], 'black')], 'display').visiblePx).toBeGreaterThan(0);
    // Flush: the panel's face is the body's (a draw-order tie), drawn before or after the body.
    expect(sight([BODY, part('display', [110, -278, 663], [280, -275, 753], 'black')], 'display').visiblePx).toBeGreaterThan(0);
    expect(sight([part('display', [110, -278, 663], [280, -275, 753], 'black'), BODY], 'display').visiblePx).toBeGreaterThan(0);
  });

  it('glass does not hide what lies behind it, and is seen itself', () => {
    const glass = part('door_glass', [-200, -320, 100], [200, -300, 500], 'glass');
    // The drum stands 0.5 mm proud of the body's front, inside the pane.
    const drum = part('drum', [-150, -300.5, 150], [150, -299, 450], 'steel');
    const parts = [part('body', [-294, -300, 0], [294, 308, 822]), glass, drum];
    expect(glbTransparentParts(boxesGlb(parts))).toEqual(new Set(['door_glass']));
    expect(sight(parts, 'drum').visiblePx).toBeGreaterThan(0);
    expect(sight(parts, 'door_glass').visiblePx).toBeGreaterThan(0);
    // The same pane in an opaque material hides the drum.
    const opaque = [parts[0]!, { ...glass, material: 'grey' }, drum];
    expect(sight(opaque, 'drum').visiblePx).toBe(0);
  });

  it('a part deep inside another is hidden, and not just under its face', () => {
    const core = sight([BODY, part('core', [-100, -100, 300], [100, 100, 500], 'steel')], 'core');
    expect(core.visiblePx).toBe(0);
    expect(core.under?.share).toBe(0);
  });

  it('only a see-through word names glass: lacquer or clearcoat does not', () => {
    const parts = [part('a', [0, 0, 0], [10, 10, 10], 'clear_glass'), part('b', [20, 0, 0], [30, 10, 10], 'clearcoat_oak'), part('c', [40, 0, 0], [50, 10, 10], 'lacquer')];
    expect(glbTransparentParts(boxesGlb(parts))).toEqual(new Set(['a']));
  });
});
