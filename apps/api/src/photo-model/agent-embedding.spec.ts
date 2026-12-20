import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { photoModelSculptReportSchema } from '@keyif/jobs/photo-model';
import { describe, expect, it } from 'vitest';
import { boxesGlb, type GlbPart } from './__fixtures__/oc21-glb';
import { glbMaterialColours } from './agent-colour';
import { EMBED_PIECE_SINK_MM, EMBED_TOLERANCE_MM, embeddingProbe, partMaterialClasses } from './agent-embedding';
import { materialClassOf } from './material-class';

/** Classes from the parts' materials, as the loop reads them (no metallic factor unless given). */
const classesOf = (parts: readonly GlbPart[], metallic: Record<string, number> = {}) =>
  partMaterialClasses({ parts: parts.map((part) => ({ name: part.name, material: part.material })) } as never, Object.entries(metallic).map(([name, value]) => ({ name, metallic: value })));
const probe = (parts: readonly GlbPart[], metallic: Record<string, number> = {}) => embeddingProbe(boxesGlb(parts), classesOf(parts, metallic));

/** An upholstered arm block 120 mm wide, its front at y -350, from z 250 to 600. */
const ARM: GlbPart = { name: 'arm', material: 'chenille', boxes: [{ min: [265, -350, 250], max: [385, 300, 600] }] };

describe('OC-27 step 2 (sc-4b): the plan-free embedding probe', () => {
  it('a rigid post inside a soft block (b1-b5\'s corner post) is embedded by how far it would move out; the line and height are named', () => {
    // The post 60 x 55 at the arm's front corner, inside the block (whose front lies 4 mm in front of the post's; the post
    // stands 15 mm proud of its side, as b5's did at mid-height).
    const post: GlbPart = { name: 'front_post', material: 'walnut', boxes: [{ min: [340, -346, 0], max: [400, -291, 598] }] };
    const result = probe([ARM, post]);
    expect(result).toMatchObject({ checked: true, embedded: [{ part: 'front_post', soft: 'arm', axis: 'y' }] });
    const [found] = (result as { embedded: { depthMm: number; z: number }[] }).embedded;
    // Out along y: from the block's front (-350) to the post's back face (-291).
    expect(found!.depthMm).toBeCloseTo(59, 0);
    expect(found!.z).toBeGreaterThan(250);
  });

  it('a post mounted against the block\'s face, or in a notch of it, is not embedded; nor is an overlap within the joint tolerance', () => {
    const against: GlbPart = { name: 'post', material: 'oak', boxes: [{ min: [322, -405, 0], max: [382, -350, 598] }] };
    expect(probe([ARM, against])).toEqual({ checked: true, embedded: [] });
    // In a notch: the block made of two boxes that leave the post's corner free.
    const notched: GlbPart = { name: 'arm', material: 'velvet', boxes: [{ min: [265, -291, 250], max: [385, 300, 600] }, { min: [265, -350, 250], max: [322, -291, 600] }] };
    const post: GlbPart = { name: 'post', material: 'oak', boxes: [{ min: [322, -350, 0], max: [385, -291, 598] }] };
    expect(probe([notched, post])).toEqual({ checked: true, embedded: [] });
    const sunk: GlbPart = { name: 'post', material: 'oak', boxes: [{ min: [322, -400, 0], max: [382, -350 + EMBED_TOLERANCE_MM - 1, 598] }] };
    expect(probe([ARM, sunk])).toEqual({ checked: true, embedded: [] });
  });

  it('a leg sunk into the body from below is not held (invisible, vertical lines are not read); a soft panel inside a rigid ring is not embedded', () => {
    const leg: GlbPart = { name: 'leg', material: 'beech', boxes: [{ min: [200, 100, 0], max: [235, 135, 280] }] };
    const body: GlbPart = { name: 'body', material: 'fabric', boxes: [{ min: [-385, -350, 250], max: [385, 350, 600] }] };
    expect(probe([body, leg])).toEqual({ checked: true, embedded: [] });
    // The same leg flush with the body's back face: along y the body's back lies in its box, but it leaves the body sooner downwards.
    const flush: GlbPart = { name: 'leg', material: 'beech', boxes: [{ min: [200, 300, 0], max: [250, 350, 280] }] };
    expect(probe([body, flush])).toEqual({ checked: true, embedded: [] });
    // A board lying over the body's front edge, sunk 10 mm into its top: read inside the overlap (its own centre is past the edge).
    const board: GlbPart = { name: 'board', material: 'oak', boxes: [{ min: [-100, -400, 590], max: [100, -330, 610] }] };
    const front: GlbPart = { name: 'body', material: 'fabric', boxes: [{ min: [-385, -350, 250], max: [385, 350, 600] }] };
    expect(probe([front, board])).toEqual({ checked: true, embedded: [] });
    // A wooden seat frame (a ring of four rails) with an upholstered panel in it, sunk 3 mm under each rail.
    const ring: GlbPart = { name: 'frame', material: 'oak', boxes: [
      { min: [-250, -250, 400], max: [250, -220, 440] }, { min: [-250, 220, 400], max: [250, 250, 440] },
      { min: [-250, -220, 400], max: [-220, 220, 440] }, { min: [220, -220, 400], max: [250, 220, 440] },
    ] };
    const panel: GlbPart = { name: 'panel', material: 'upholstery', boxes: [{ min: [-223, -223, 405], max: [223, 223, 450] }] };
    expect(probe([ring, panel])).toEqual({ checked: true, embedded: [] });
  });

  it('classes come from the materials, never the part names: metal by name or metallic factor, stone and glass rigid, fabric, leather and foam soft', () => {
    for (const name of ['walnut', 'Ceviz', 'brushed steel', 'aluminium', 'marble', 'cam', 'glass top', 'MDF lacquer']) expect(materialClassOf(name), name).toBe('rigid');
    for (const name of ['chenille', 'Kumaş', 'boucle', 'leather', 'deri', 'seat_foam', 'kadife']) expect(materialClassOf(name), name).toBe('soft');
    for (const name of ['beige', 'gold velvet', '', 'paint']) expect(materialClassOf(name), name).toBeNull();
    expect(materialClassOf(null)).toBeNull();
    expect(materialClassOf('dark', 0.95)).toBe('rigid');
    // A metal fitting named only by its colour, inside the block's front corner, is held through its metallic factor.
    const cap: GlbPart = { name: 'cap', material: 'dark', boxes: [{ min: [345, -350, 500], max: [385, -288, 560] }] };
    expect(probe([ARM, cap])).toEqual({ checked: false });
    const parts = [ARM, cap];
    const glb = boxesGlb(parts, [{ name: 'dark', metallic: 1 }]);
    const classes = partMaterialClasses({ parts: parts.map((part) => ({ name: part.name, material: part.material })) } as never, glbMaterialColours(glb));
    expect(embeddingProbe(glb, classes)).toMatchObject({ checked: true, embedded: [{ part: 'cap', soft: 'arm' }] });
  });

  it('review of step 2: a seat pad swept in pieces, set into the frame rails by up to 20 mm, is not held; deeper, or as one part, it is; a post 50 mm inside a pieced block still is', () => {
    const rails: GlbPart = { name: 'frame', material: 'oak', boxes: [
      { min: [-250, -250, 400], max: [250, -220, 440] }, { min: [-250, 220, 400], max: [250, 250, 440] },
      { min: [-250, -220, 400], max: [-220, 220, 440] }, { min: [220, -220, 400], max: [250, 220, 440] },
    ] };
    /** The pad in two pieces meeting at x 10, its edges `sink` mm into the rails (their inner faces at ±220). */
    const pad = (sink: number): GlbPart[] => [
      { name: 'pad_1', material: 'fabric', boxes: [{ min: [-220 - sink, -220 - sink, 405], max: [10, 220 + sink, 450] }] },
      { name: 'pad_2', material: 'fabric', boxes: [{ min: [10, -220 - sink, 405], max: [220 + sink, 220 + sink, 450] }] },
    ];
    const pieces = new Set(['pad_1', 'pad_2']);
    const embeddedOf = (parts: GlbPart[], given: ReadonlySet<string>) => embeddingProbe(boxesGlb(parts), classesOf(parts), given) as { checked: true; embedded: { part: string; soft: string; depthMm: number }[] };
    expect(EMBED_PIECE_SINK_MM).toBe(20);
    expect(embeddedOf([rails, ...pad(14)], pieces)).toEqual({ checked: true, embedded: [] });
    expect(embeddedOf([rails, ...pad(20)], pieces)).toEqual({ checked: true, embedded: [] });
    // Without the pieces named (as before, and for a pad that is one part) the rails read as inside the pad.
    expect(embeddedOf([rails, ...pad(14)], new Set()).embedded).toMatchObject([{ part: 'frame', depthMm: 14 }]);
    expect(embeddedOf([rails, { ...pad(14)[0]!, name: 'pad', boxes: [{ min: [-234, -234, 405], max: [234, 234, 450] }] }], pieces).embedded).toMatchObject([{ part: 'frame', soft: 'pad', depthMm: 14 }]);
    // Deeper than the prompt's sink allows: held, pieces or not.
    expect(embeddedOf([rails, ...pad(26)], pieces).embedded).toMatchObject([{ part: 'frame', depthMm: 26 }]);
    // A post 50 mm inside an upholstered block built in two pieces is held.
    const block: GlbPart[] = [
      { name: 'arm_1', material: 'chenille', boxes: [{ min: [265, -350, 250], max: [385, 0, 600] }] },
      { name: 'arm_2', material: 'chenille', boxes: [{ min: [265, 0, 250], max: [385, 300, 600] }] },
    ];
    const post: GlbPart = { name: 'front_post', material: 'walnut', boxes: [{ min: [340, -346, 0], max: [400, -300, 598] }] };
    expect(embeddedOf([...block, post], new Set(['arm_1', 'arm_2'])).embedded).toMatchObject([{ part: 'front_post', soft: 'arm_1', depthMm: 50 }]);
  });

  it('nothing is measured without a rigid and a soft part; a file that cannot be read gives null', () => {
    expect(probe([ARM])).toEqual({ checked: false });
    expect(probe([{ ...ARM, material: 'beige' }, { name: 'post', material: 'oak', boxes: [{ min: [0, 0, 0], max: [10, 10, 10] }] }])).toEqual({ checked: false });
    expect(embeddingProbe(Buffer.from('nope'), new Map())).toBeNull();
    expect(embeddingProbe(null, new Map())).toBeNull();
  });
});

/**
 * The calibration on the armchair run's own builds (OC27_REFINISH_PACK, as the re-finish test): b1-b5's stored out.glb each
 * put both front posts more than 50 mm inside the shell. The hand-built target and its controls (spike §5) read none; they
 * are not in the pack.
 */
const pack = process.env.OC27_REFINISH_PACK;
const builds = pack && existsSync(join(pack, 'runs')) ? readdirSync(join(pack, 'runs')).flatMap((run) => {
  const dir = join(pack, 'runs', run, 'builds');
  return existsSync(dir) ? readdirSync(dir).flatMap((b) => readdirSync(join(dir, b)).filter((w) => existsSync(join(dir, b, w, 'out.glb'))).map((w) => ({ build: b, dir: join(dir, b, w) }))) : [];
}) : [];
describe.skipIf(builds.length === 0)('OC-27 step 2: the probe on the armchair run\'s builds (OC27_REFINISH_PACK)', () => {
  it('b1-b5: both front posts embedded by more than 50 mm', () => {
    for (const { build, dir } of builds) {
      const glb = readFileSync(join(dir, 'out.glb'));
      const report = photoModelSculptReportSchema.parse(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')));
      const result = embeddingProbe(glb, partMaterialClasses(report, glbMaterialColours(glb)));
      expect(result?.checked, build).toBe(true);
      const posts = (result as { embedded: { part: string; depthMm: number }[] }).embedded.filter((entry) => /post/.test(entry.part));
      expect(posts.map((entry) => entry.part).sort(), build).toEqual(['front_post_left', 'front_post_right']);
      for (const entry of posts) expect(entry.depthMm, `${build} ${entry.part}`).toBeGreaterThan(50);
    }
  });
});
