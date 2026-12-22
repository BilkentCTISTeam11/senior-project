import { createHash } from 'node:crypto';
import { CAPTURE_PHOTO_SLOTS } from '@keyif/scene-schema';
import { PHOTO_VIEW_LINE, photoViewSuffix } from './photo-view-words';
import { describe, expect, it } from 'vitest';
import { AI_CONVERSE_LIMITS } from '../ai/ai.types';
import { SWATCH_MIN_REPEAT_MM } from './agent-finish';
import {
  AGENT_PRELUDE, PRELUDE_SIGNATURE_MAX_BYTES, agentOpeningText, agentSystemPrompt, agentTools, checksNowText, GATE_TEXT, REVIEWER_MAX_TURNS_SC4C, reviewerTaskText, reviewerTools, reviewResultText, revisionOpeningTexts,
  SC4B_TEXT, SC4C_COST_TEXT, SC4C_TEXT, SC4D_TEXT, SC4E_TEXT, SC4H_TEXT, TEXT, zoomText,
  SC5A_TEXT, SC5B_TEXT,
  SC5F_TEXT, SC5G_TEXT,
} from './agent-prompts';
import { AGENT_CLASSIFIER_BOXES_SCHEMA, AGENT_CLASSIFIER_BOXES_SYSTEM, AGENT_CLASSIFIER_SCHEMA, AGENT_CLASSIFIER_SYSTEM } from './agent-tier';
import { MEASURE_SC4C_TEXT, MEASURE_SC4D_TEXT, MEASURE_SC4E_TEXT, reviewerZoomsNeeded } from './agent-gates';

/**
 * OC-20 (architect review): the texts of prompt versions `sc-1` and `sc-2` stay byte for byte what they were at 7be932578
 * (the hashes were taken from that commit's `agent-prompts.ts` with these same inputs). A run enrolled with an older version
 * keeps its cached prefix and its record; a change to them must be a new prompt version, never an edit of an old one.
 */
const sizes = [{ width: 1536, height: 2048 }, { width: 1080, height: 1920 }, { width: 64, height: 64 }];
const product = { name: 'Sehpa "ceviz"', category: 'Sehpa', width: 0.64, depth: 0.64, height: 0.63 };
const sha = (value: unknown): string => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

const AT_7BE932578: Record<string, string> = {
  'sc-1 system': '2246c4377f76fd90995c6a8924cb7d01273c60ae4e448c43ee47cbec5a19c137',
  'sc-1 tools': '18426459f7c472aefe124d7a5936155b527f2f1fa38cd1603928d48a5cc8dded',
  'sc-1 reviewer tools': 'e862785a9375ee9d4fe33f74ccf4b1ea7e2d2a2854f1579c3a1b644cee46bb92',
  'sc-1 reviewer task': 'f1e019ba0731c6edfb63cdc2a7ee715229bea1c3faf780febe771639abd76be7',
  'sc-1 revision': '4c7304859263bb4456154104503c0c813765bfce0de22b964b52ecd60f0e338f',
  'sc-2 system': 'b00a419dfc4081ee7b1fea6c080c2b556cdd1518e03b7f69274d9c77515ec967',
  'sc-2 tools': '8fa4fa5a1b91e639ffa36782befb6e51216531167f245c82f3ac53dee5072a22',
  'sc-2 reviewer tools': '654c71a19011c7c6ecf20e941a01d332d9c15a16cbb262abefbee5941a07d991',
  'sc-2 reviewer task': 'f254c8a8de34b8c85ee1ede744b99439a82d87dec937152f5a24cbbb19451f2e',
  'sc-2 revision': '9b7ae716d38ac8b0faa0fc47b42318430db51eeed5ad2a49e5e1e0bf9d166828',
  text: 'cd5bb2fc9f467f01f706a0048ea4e1e40d3743fc4b61d8137188330ec6387e13',
};

describe('OC-20: the sc-1 and sc-2 texts are unchanged', () => {
  for (const sc2 of [false, true]) {
    const version = sc2 ? 'sc-2' : 'sc-1';
    it(`${version}: system prompt, tools, reviewer tools and task, revision texts`, () => {
      // With and without the new trailing arguments (sc3 false; a revision round).
      for (const revision of [false, true]) expect(sha(agentSystemPrompt('FORMA SPEC', sizes, 1024, sc2, false, revision))).toBe(AT_7BE932578[`${version} system`]);
      // OC-21c: the slots are read only by sc-3.
      expect(sha(agentSystemPrompt('FORMA SPEC', sizes, 1024, sc2, false, false, ['FRONT', 'SIDE', 'CLOSEUP']))).toBe(AT_7BE932578[`${version} system`]);
      expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, sc2, false))))).toBe(AT_7BE932578[`${version} tools`]);
      expect(sha(reviewerTools(sc2))).toBe(AT_7BE932578[`${version} reviewer tools`]);
      expect(sha([undefined, [], ['top']].map((onPurpose) => reviewerTaskText(product, onPurpose, sc2, null)))).toBe(AT_7BE932578[`${version} reviewer task`]);
      expect(sha(revisionOpeningTexts({ product, baseN: 1, previousSize: null, previews: true, language: 'python', source: 'print(1)', parts: null, summary: 's', swatches: [], evidence: [], request: 'r', sc2 })))
        .toBe(AT_7BE932578[`${version} revision`]);
    });
  }

  it('the tool result lines of 7be932578 (sc-3 only adds its own)', () => {
    const old = Object.fromEntries(Object.entries(TEXT).filter(([key]) => key !== 'oneMeasurePerTurn'));
    expect(sha(old)).toBe(AT_7BE932578.text);
  });
});

describe('OC-21c (sc-3): the close-up photos and the swatch size rule in the texts', () => {
  it('the system prompt marks a CLOSEUP photo close-up and states the rule; the finish tool states it', () => {
    const system = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, false, ['FRONT', 'CLOSEUP', 'SIDE']);
    expect(system).toContain('0: 1536x2048 (overview x2), 1: 1080x1920 (overview x1.9, close-up), 2: 64x64 (overview x1)');
    expect(system).toContain('Take a swatch from a close-up photo (marked close-up in the photo list) when one shows the material.');
    expect(system).toContain('at least 640 x 640 ORIGINAL pixels');
    expect(agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, false)).not.toContain('close-up)');
    const finish = agentTools(2, false, true, true).find((tool) => tool.name === 'finish')!;
    expect(finish.description).toContain('a region under 600 px on its shorter side, or one whose texture would be too small to show the grain, is refused');
  });

  it('the refusal lines name the region, the minimum and the close-up photos (none when the round has none)', () => {
    const region = { photo: 0, x0: 0, y0: 0, x1: 400, y1: 250 };
    expect(GATE_TEXT.swatchSmall('walnut', region, { region: 600, advised: 640 }, [9])).toBe('swatch of walnut: the region x 0..400, y 0..250 of photo 0 is under 600 px on its shorter side '
      + '(ORIGINAL pixels), too small to show the grain: take a region at least 640 x 640 px, from the close-up photo 9 if it shows the material');
    expect(GATE_TEXT.swatchSmall('walnut', region, { region: 600, advised: 640 }, [])).toMatch(/at least 640 x 640 px$/);
    expect(GATE_TEXT.swatchCoarse('oak', [8, 9])).toBe('swatch of oak: the texture made from it is too small to show the grain: take a larger flat region of the material, from the close-up photos 8, 9 if one shows the material');
  });
});

/**
 * OC-27 step 0.1: the `sc-3` texts are pinned as they are at 98ad9878f (the hashes were taken from that commit's
 * `agent-prompts.ts` with the inputs below). `sc-3` was edited in place before (OC-21..OC-23, the file's header); from here
 * on a change to any of these texts is a new prompt version, never an edit of `sc-3`.
 * Covered: the system prompt (first round and revision, with and without photo slots), the tools (1-3 checks, first round
 * and revision), the reviewer's tools and its part-by-part task, the revision opening (with the sc-3 hint, colours and
 * precision lines), the opening text with its extras, every `TEXT` line, every `GATE_TEXT` line at fixed arguments, and the
 * per-turn lines (`checksNowText`, `reviewResultText`, `zoomText`). Not covered here: texts built in other files (the
 * measurement table, the colour demands, the classifier's system prompt).
 */
const AT_98AD9878F_SC3: Record<string, string> = {
  system: 'eb71abbf68d1279d181ef6e5591e70c7e22baef4a0a4929c2e33b56860bdeea3',
  tools: 'ea07d7f4c11a6630092ab2e4f950e706be9705ca4f1fa7d2c53379d265a00af0',
  // The reviewer's tools take no sc-3 argument: they are sc-2's (AT_7BE932578['sc-2 reviewer tools']).
  'reviewer tools': '654c71a19011c7c6ecf20e941a01d332d9c15a16cbb262abefbee5941a07d991',
  'reviewer task': 'e4763be033872171976bc0c0c218336b654040bfa8b6104f6c48b53076f4bf95',
  revision: '398d1515ff6d650d8fb85990415bc8beecdf144d8697714d1064b33921290f97',
  opening: '030b76080583af02c13ae88501857e3730de7c441d877a6b0810d156d07b1f60',
  text: '8aabb3d607cb0d22d4860d189f1f2faec9d7d525dacecf411ea3f0b4b89857c6',
  gates: '9ed642a2cfe0122c9d15cbc1a773f0a7a20b5dcea618aff3bbd7e6ce4eda3742',
  turn: '97239132a1a0201bccc0cfafee347f7992ac3d6a00a5c510ebf2512a11ee7f0e',
};

const reviewerParts = {
  parts: [{ name: 'top', material: 'walnut', min: [-320, -320, 600], max: [320, 320, 630] }, { name: 'leg_fl', material: null, min: [-300, -300, 0], max: [-260, -260, 600] }],
  table: 'top: 640 x 640 x 30 (photos 0, 2)',
  thickness: [{ part: 'top', mm: 30, axis: 'z' }],
  code: ['top: 30 mm thick, table 22 mm'],
  widths: [{ part: 'leg_fl', x: [40, 28] as const, y: [40, 28] as const }],
};
const region = { photo: 2, x0: 100, y0: 200, x1: 900, y1: 1000 };

describe('OC-27 0.1: the sc-3 texts are unchanged', () => {
  it('system prompt, tools, reviewer tools and task, revision and opening texts', () => {
    expect(sha([false, true].flatMap((revision) => [[], ['FRONT', 'SIDE', 'CLOSEUP'], ['FRONT', null, 'CLOSEUP']].map((slots) => agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, slots)))))
      .toBe(AT_98AD9878F_SC3.system);
    expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true))))).toBe(AT_98AD9878F_SC3.tools);
    expect(sha(reviewerTools(true))).toBe(AT_98AD9878F_SC3['reviewer tools']);
    expect(sha([undefined, [], ['top']].flatMap((onPurpose) => [reviewerParts, { parts: reviewerParts.parts, table: null }].map((parts) => reviewerTaskText(product, onPurpose, true, parts)))))
      .toBe(AT_98AD9878F_SC3['reviewer task']);
    const base = { product, baseN: 1, previousSize: null, previews: true, language: 'python' as const, source: 'print(1)', parts: null, summary: 's', swatches: [], evidence: [], request: 'r', sc2: true };
    expect(sha([
      revisionOpeningTexts(base),
      revisionOpeningTexts({ ...base, precision: true, hint: 'koyu ceviz', colours: 'Exact colours the vendor gave: - legs: #222222', previousSize: { width: 0.6, depth: 0.6, height: 0.6 },
        parts: reviewerParts.parts, language: 'forma' }),
    ])).toBe(AT_98AD9878F_SC3.revision);
    expect(sha([agentOpeningText(product), agentOpeningText(product, { hint: 'koyu ceviz', colours: 'Exact colours the vendor gave: - legs: #222222' }), agentOpeningText(product, { hint: 'mat' })]))
      .toBe(AT_98AD9878F_SC3.opening);
  });

  it('every tool result line, gate line and per-turn line', () => {
    expect(sha(TEXT)).toBe(AT_98AD9878F_SC3.text);
    const lines = ['a: 1 mm', 'b: 2 mm'];
    expect(sha({
      measureFirst: GATE_TEXT.measureFirst, unitsMm: GATE_TEXT.unitsMm, checkFirst: GATE_TEXT.checkFirst, splitSolids: GATE_TEXT.splitSolids,
      verifyFirst: [GATE_TEXT.verifyFirst(1, 1), GATE_TEXT.verifyFirst(2, 3)],
      evidence: GATE_TEXT.evidence(['top', 'leg_fl']),
      noSwatch: [GATE_TEXT.noSwatch(['walnut']), GATE_TEXT.noSwatch(['walnut', 'fabric'])],
      measureRows: GATE_TEXT.measureRows(lines), thicknessRows: GATE_TEXT.thicknessRows(lines),
      stretch: GATE_TEXT.stretch('scale(1.05)'), stretchTable: GATE_TEXT.stretchTable(1.05),
      swatchSmall: [GATE_TEXT.swatchSmall('walnut', region, { region: 600, advised: 640 }, []), GATE_TEXT.swatchSmall('walnut', region, { region: 600, advised: 640 }, [9]),
        GATE_TEXT.swatchSmall('walnut', region, { region: 600, advised: 640 }, [8, 9])],
      swatchCoarse: [GATE_TEXT.swatchCoarse('oak', []), GATE_TEXT.swatchCoarse('oak', [9]), GATE_TEXT.swatchCoarse('oak', [8, 9])],
      symmetry: GATE_TEXT.symmetry(lines), taper: GATE_TEXT.taper(lines), colour: GATE_TEXT.colour(lines),
    })).toBe(AT_98AD9878F_SC3.gates);
    expect(sha([checksNowText(2), reviewResultText(1, '{"parts":[]}'), zoomText(region, { width: 1536, height: 2048 }, { x: 100, y: 200 })])).toBe(AT_98AD9878F_SC3.turn);
  });

  it('every GATE_TEXT key is in the pin above (a new gate line is added to it)', () => {
    expect(Object.keys(GATE_TEXT).sort()).toEqual(['checkFirst', 'colour', 'evidence', 'measureFirst', 'measureRows', 'noSwatch', 'splitSolids', 'stretch', 'stretchTable',
      'swatchCoarse', 'swatchSmall', 'symmetry', 'taper', 'thicknessRows', 'unitsMm', 'verifyFirst']);
  });
});

/**
 * OC-27 §4.2a correction 5: `sc-4a` is `sc-3` with `finish`'s colour regions. Its own texts are pinned here (hashes taken when
 * it was introduced, at the commit that adds this block); a later change to them is a new prompt version. `sc-3`'s pins above
 * hold with the new trailing argument at its default (false) and named false.
 */
const AT_SC4A: Record<string, string> = {
  tools: 'fc6c421fe32392f69d05780eb35d17627dec4ffb8f0acdebf89554fc0d56548d',
  revision: '2452ca864e33362137f254c1b993d70e411ff72121b08620d29e535c12a294fe',
};

describe('OC-27 §4.2a: the sc-4a texts', () => {
  it('sc-3 is unchanged with sc4a false; sc-4a\'s tools and revision opening are pinned; its system prompt and every other text is sc-3\'s', () => {
    expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, false))))).toBe(AT_98AD9878F_SC3.tools);
    expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true))))).toBe(AT_SC4A.tools);
    const base = { product, baseN: 1, previousSize: null, previews: true, language: 'python' as const, source: 'print(1)', parts: null, summary: 's', swatches: [], evidence: [], request: 'r', sc2: true };
    expect(sha([
      revisionOpeningTexts({ ...base, colourRegions: [] }),
      revisionOpeningTexts({ ...base, colourRegions: [{ material: 'walnut', photo: 2, x0: 400, y0: 1045, x1: 1120, y1: 1085 }] }),
    ])).toBe(AT_SC4A.revision);
    // Without colour regions (sc-3) the revision opening is sc-3's.
    expect(revisionOpeningTexts({ ...base, colourRegions: undefined })).toEqual(revisionOpeningTexts(base));
  });

  it('the finish tool states the colour regions and takes them, in first rounds and revisions; sc-3\'s does not', () => {
    for (const revision of [false, true]) {
      const finish = agentTools(3, revision, true, true, true).find((tool) => tool.name === 'finish')!;
      expect(finish.description).toContain('In colour_regions, for each material you give a swatch, give 1 to 3 patches of that material on overview photos (never a close-up photo)');
      expect(finish.description).toContain('Their colour is measured in code and becomes the swatch\'s colour on the model.');
      const properties = finish.input_schema.properties as Record<string, { items: { required: string[] } }>;
      expect(properties.colour_regions!.items.required).toEqual(['material', 'photo', 'x0', 'y0', 'x1', 'y1']);
      expect(finish.input_schema.required).not.toContain('colour_regions');
      const sc3 = agentTools(3, revision, true, true).find((tool) => tool.name === 'finish')!;
      expect(sc3.description).not.toContain('colour_regions');
      expect(sc3.input_schema.properties).not.toHaveProperty('colour_regions');
    }
    expect(revisionOpeningTexts({ product, baseN: 1, previousSize: null, previews: true, language: 'python', source: 'x', parts: null, summary: '', swatches: [], evidence: [], request: 'r', colourRegions: [{ material: 'walnut', photo: 2, x0: 1, y0: 2, x1: 3, y1: 4 }] })[2])
      .toContain('swatches []; evidence []; colour_regions [{"material":"walnut","photo":2,"x0":1,"y0":2,"x1":3,"y1":4}].');
  });
});

/**
 * OC-27 step 2 part 1: `sc-4b` is `sc-4a` with the construction texts (spec §5.0, architect review of step 2). Its own texts
 * are pinned here (hashes taken when they were made product-neutral, before any sc-4b run was enrolled); a later change to
 * them is a new prompt version (the next part bumps the letter). `sc-3`'s and `sc-4a`'s pins above hold with the new trailing arguments at their defaults and
 * named false.
 */
const AT_SC4B: Record<string, string> = {
  // Re-pinned (review of step 2; sc-4b was never enrolled): separate repeated parts never take the _<k> ending of pieces, and a
  // swept edge sinks into the soft part beneath it, never into a rigid one.
  system: '31c0cf058520cafa7fac6fe3e6f36d6d2be36ce4794cdc11831457942d5b71df',
  tools: 'd8c76e9973509991cd7434f293ca00bd8d64ef4da124d28ef97c5f30a799d438',
  'reviewer task': 'd795630c4627f65b855a116baba7dd89255f248923a9011f2389e8dd07b90a5f',
  text: '1242ddb9de788a5d5192e47b481b762cc47cbc64947cebdd50ebd8533277a30c',
};

describe('OC-27 step 2: the sc-4b texts', () => {
  const slotsList = [[], ['FRONT', 'SIDE', 'CLOSEUP'], ['FRONT', null, 'CLOSEUP']];
  it('sc-3 and sc-4a are unchanged with sc4b false; sc-4b\'s system prompt, tools, reviewer task and loop lines are pinned', () => {
    expect(sha([false, true].flatMap((revision) => slotsList.map((slots) => agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, slots, false))))).toBe(AT_98AD9878F_SC3.system);
    expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, false, false))))).toBe(AT_98AD9878F_SC3.tools);
    expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, false))))).toBe(AT_SC4A.tools);
    expect(sha([undefined, [], ['top']].flatMap((onPurpose) => [reviewerParts, { parts: reviewerParts.parts, table: null }].map((parts) => reviewerTaskText(product, onPurpose, true, parts, false)))))
      .toBe(AT_98AD9878F_SC3['reviewer task']);
    expect(sha([false, true].flatMap((revision) => slotsList.map((slots) => agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, slots, true))))).toBe(AT_SC4B.system);
    expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, true))))).toBe(AT_SC4B.tools);
    expect(sha([undefined, [], ['top']].flatMap((onPurpose) => [reviewerParts, { parts: reviewerParts.parts, table: null }].map((parts) => reviewerTaskText(product, onPurpose, true, parts, true)))))
      .toBe(AT_SC4B['reviewer task']);
    expect(sha({
      rendered: [SC4B_TEXT.rendered(['front', 'left', 'iso']), SC4B_TEXT.rendered([])], parts: SC4B_TEXT.parts, contact: SC4B_TEXT.contact, measureWithBuild: SC4B_TEXT.measureWithBuild,
      embeddedNone: SC4B_TEXT.embeddedNone, embeddedUnchecked: SC4B_TEXT.embeddedUnchecked, embedded: SC4B_TEXT.embedded(['a', 'b']),
      embeddedPart: SC4B_TEXT.embeddedPart('front_post_right', 'shell', 61.46, 'y', 517.25), sourceStub: SC4B_TEXT.sourceStub(3),
    })).toBe(AT_SC4B.text);
    expect(Object.keys(SC4B_TEXT).sort()).toEqual(['contact', 'embedded', 'embeddedNone', 'embeddedPart', 'embeddedUnchecked', 'measureWithBuild', 'parts', 'rendered', 'sourceStub']);
    // The existing lines are untouched: SC4B_TEXT is its own object.
    expect(sha(TEXT)).toBe(AT_98AD9878F_SC3.text);
  });

  it('the system prompt states the construction rules and drops "join with add()" and "touch or overlap"; the rest is sc-3\'s', () => {
    for (const revision of [false, true]) {
      const sc4b = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, [], true);
      const sc3 = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, [], false);
      expect(sc4b).toContain('pass segs=128 and write each section as 128\n  evenly spaced points');
      expect(sc4b).toContain('sweep(section, path, scale_end=1.0, twist=0.0, closed=false)');
      expect(sc4b).toContain('Sweep such a path\n  in separate pieces (rising straight runs, turns, level runs), named <part>_<k>.');
      expect(sc4b).toContain('names them <part>_1, <part>_2, ...');
      expect(sc4b).toContain('set one 0.5 mm back');
      // Review of step 2: separate repeated parts are named by place, never <part>_<k> (which would read as pieces of one part).
      expect(sc4b).toContain('Separate\n  parts that repeat never take the _<k> ending of pieces: name each by its place (drawer_top, drawer_mid, left_..., right_...).');
      expect(sc3).not.toContain('never take the _<k> ending');
      expect(sc4b).toContain('subsurf only on a swept or lofted primitive, at level 1');
      expect(sc4b).toContain('never crease=true');
      // Review of step 2: into the soft part beneath, never into a rigid one (the embedding probe would read the rigid part as inside it).
      expect(sc4b).toContain('A swept edge goes about 15 mm into the soft part beneath it');
      expect(sc4b).toContain('It never sinks into a rigid part: it rests against one.');
      expect(sc4b).toContain('a rigid part is never sunk inside a soft block');
      // Product-neutral (owner): no one product's parts in the rules.
      for (const word of ['armchair', ' arm ', 'arm\'s', 'post on', 'the back']) expect(sc4b.slice(sc4b.indexOf('Modelling rules'))).not.toContain(word);
      expect(sc4b).not.toContain('joined with add() into one solid');
      expect(sc4b).not.toContain('Parts touch or overlap where they join');
      expect(sc3).toContain('joined with add() into one solid');
      // Every sc-3 line that sc-4b does not replace is there, in order.
      const replaced = ['- Name every visible part', '  that overlap (e.g. rails', '3. Look at the renders', '- One build, check or finish per turn'];
      const kept = sc3.split('\n').filter((line) => !replaced.some((start) => line.startsWith(start)));
      const lines = sc4b.split('\n');
      let at = 0;
      for (const line of kept) {
        at = lines.indexOf(line, at);
        expect(at, line).toBeGreaterThanOrEqual(0);
      }
    }
    expect(agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, false, [], true)).toContain('(and at most one measure, never in the same turn as a build)');
    expect(agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, true, [], true)).toContain('- One build, check or finish per turn; any number of zooms.');
  });

  it('build says clay renders and no measure in its turn; measure says the build is not run; the first round\'s tools fit the JSON limit', () => {
    const tools = agentTools(3, false, true, true, true, true);
    expect(tools.find((tool) => tool.name === 'build')!.description).toContain('front/left/iso clay renders (every part in a light clay tone, one tone per material, edges drawn');
    expect(tools.find((tool) => tool.name === 'build')!.description).toContain('One build per turn, never in the same turn as measure.');
    const measure = tools.find((tool) => tool.name === 'measure')!;
    expect(measure.description).toContain('one measure per turn, never in the same turn as a build (that build is not run)');
    expect(measure.description).not.toContain('it may come with a build');
    expect(measure.input_schema).toEqual(agentTools(3, false, true, true, true, false).find((tool) => tool.name === 'measure')!.input_schema);
    expect(agentTools(3, false, true, true, true, false).find((tool) => tool.name === 'measure')!.description).toContain('(it may come with a build, which then sees it)');
    // Everything but build's and measure's descriptions is sc-4a's.
    const sc4a = agentTools(3, false, true, true, true, false);
    for (const name of ['zoom', 'check', 'finish']) expect(tools.find((tool) => tool.name === name)).toEqual(sc4a.find((tool) => tool.name === name));
    for (const checks of [1, 2, 3]) for (const revision of [false, true]) {
      expect(Buffer.byteLength(JSON.stringify(agentTools(checks, revision, true, true, true, true)), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
    }
  });

  it('the reviewer sees clay renders, is not asked about colour, and answers the joint questions', () => {
    const text = reviewerTaskText(product, undefined, true, reviewerParts, true);
    expect(text.startsWith('Photos of a real product, then clay renders of a 3D model of it: every part in a light clay tone, one tone per material')).toBe(true);
    expect(text).not.toContain('flat-shaded');
    expect(text).not.toContain('colour, and anything');
    expect(text).toContain('part count and position, and anything the model has');
    expect(text).toContain('Judge the JOINTS the product has');
    expect(text).toContain('is each rigid part (a wooden or metal frame member, post, rail or leg) a separate piece mounted against the face of the soft part it meets');
    expect(text).toContain('Does each rolled or rounded edge run into the part next to it with no step, ledge or slit');
    expect(text).toContain('Does each leg meet the body where the photos show, along the axis the photos show');
    for (const word of ['armchair', ' arm ', 'arm\'s', 'the back']) expect(text.slice(text.indexOf('Judge the JOINTS'))).not.toContain(word);
    expect(reviewerTaskText(product, undefined, true, reviewerParts, false)).toContain('colour, and anything');
  });
});

/**
 * OC-27 §5.0c: `sc-4c` is `sc-4b` with each part's shape in `measure`, the update form and "every flat part" reworded
 * (architect review of 5.0b/5.0c, items 1-5). Its own texts are pinned here (hashes taken when it was introduced, before any
 * sc-4c run was enrolled); a later change to them is a new prompt version. Every pin above holds with `sc4c` false.
 */
const AT_SC4C: Record<string, string> = {
  // Re-pinned with sc-4b's parts and sink rules (review of step 2; sc-4c was never enrolled). Re-pinned again with its own
  // construction rules (§5.0f: flat parts' simplest primitive, a roll that runs on from its wall; sc-4c is unreleased: only the
  // paid test runs used it, all finished).
  system: '93d1d68b43a090690669dcacba8f80d6862bf306c29d954b0f3a5815467ede24',
  // Re-pinned with the helper prelude's signatures in build (§5.0c B, 20 Dec; sc-4c was never enrolled before), and with the
  // update form's scale key, photo and known side (review of step 2). Re-pinned with the helpers' limits, the build rule for
  // declared shapes and finish's repeat rule (§5.0f). Re-pinned with OC-29's cost rules (unreleased): the update form on a refused
  // table, one check a round on a passing build, the colour region's face.
  tools: '7a0480f47de5b61e713626fc1874d13229b690a79013a80e3b973e3303f426bb',
  // The reviewer's shape questions (§5.0c C, architect item 7), added before any sc-4c run. Re-pinned with OC-29's zoom rule (its
  // number and the reviewer's turns, up front).
  'reviewer task': 'a4203e0a27f74faba80299f8de6fc458e0e314b5797963be79dde1f4f2fa7cee',
  // The form lines of a build (§5.0c C), added with them before any sc-4c run; re-pinned with formLimited (§5.0c B, item 3),
  // and with the held differences and the repeat note (§5.0f: form no longer says "never refused").
  text: 'e4b97970dc04b3a5e6330810d62a77abaa64c54ae2c579ae729f742fb8f0ac16',
  // OC-29: the cost rules' lines (`SC4C_COST_TEXT`) and measure's update texts, added before any run with them.
  costText: '347c13588249f6d041cbba2a0ddfc258e611bc2d8965d5fd0e8a99c34801125d',
};

describe('OC-27 §5.0c: the sc-4c texts', () => {
  const slotsList = [[], ['FRONT', 'SIDE', 'CLOSEUP'], ['FRONT', null, 'CLOSEUP']];
  const system = (sc4b: boolean, sc4c: boolean) => [false, true].flatMap((revision) => slotsList.map((slots) => agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, slots, sc4b, sc4c)));
  const tools = (sc4a: boolean, sc4b: boolean, sc4c: boolean) => [1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, sc4a, sc4b, sc4c)));

  it('sc-3, sc-4a and sc-4b are unchanged with sc4c false; sc-4c\'s system prompt and tools are pinned', () => {
    expect(sha(system(false, false))).toBe(AT_98AD9878F_SC3.system);
    expect(sha(system(true, false))).toBe(AT_SC4B.system);
    expect(sha(tools(false, false, false))).toBe(AT_98AD9878F_SC3.tools);
    expect(sha(tools(true, false, false))).toBe(AT_SC4A.tools);
    expect(sha(tools(true, true, false))).toBe(AT_SC4B.tools);
    expect(sha(system(true, true))).toBe(AT_SC4C.system);
    expect(sha(tools(true, true, true))).toBe(AT_SC4C.tools);
    const reviewer = (sc4b: boolean, sc4c: boolean) => [undefined, [], ['top']].flatMap((onPurpose) => [reviewerParts, { parts: reviewerParts.parts, table: null }]
      .map((parts) => reviewerTaskText(product, onPurpose, true, parts, sc4b, sc4c)));
    expect(sha(reviewer(true, false))).toBe(AT_SC4B['reviewer task']);
    expect(sha(reviewer(true, true))).toBe(AT_SC4C['reviewer task']);
  });

  it('the form lines are pinned; the older line sets are untouched', () => {
    expect(sha({
      form: SC4C_TEXT.form(['a', 'b']), formAxis: SC4C_TEXT.formAxis('leg_front_left', 41.26, 200.04, 5), formCrown: SC4C_TEXT.formCrown('seat', 'top', 0, 30),
      formEdge: SC4C_TEXT.formEdge('seat', 'front', 0, 40), formNotRead: SC4C_TEXT.formNotRead('back', 'top edge radius'), formOk: [SC4C_TEXT.formOk(1), SC4C_TEXT.formOk(3)], formUnreadable: SC4C_TEXT.formUnreadable,
      formLimited: SC4C_TEXT.formLimited('arm', 'crown (top)', 5, 12),
      formHeld: SC4C_TEXT.formHeld([SC4C_TEXT.formHeldPart('seat', 'crown (top)', 0, 10), SC4C_TEXT.formHeldPart('seat', 'sides edge radius', 21.9, 10)]),
      swatchRepeat: SC4C_TEXT.swatchRepeat('wood', 15.2, 40),
    })).toBe(AT_SC4C.text);
    expect(Object.keys(SC4C_TEXT).sort()).toEqual(['form', 'formAxis', 'formCrown', 'formEdge', 'formHeld', 'formHeldPart', 'formLimited', 'formNotRead', 'formOk', 'formUnreadable', 'swatchRepeat']);
    // OC-27 §5.0f: a clear difference in a declared crown or rounded edge is refused once at finish, so form no longer says it never is.
    expect(SC4C_TEXT.form(['x'])).not.toContain('never refused');
    expect(SC4C_TEXT.formHeld(['seat: crown (top) 0 mm, yours 10 mm'])).toContain('Build each with soft_block (crown, rounded edges) or bar (a rounded section), or a loft '
      + 'whose sections carry them where no helper fits its outline');
    expect(sha(TEXT)).toBe(AT_98AD9878F_SC3.text);
    expect(Object.keys(SC4B_TEXT).sort()).toEqual(['contact', 'embedded', 'embeddedNone', 'embeddedPart', 'embeddedUnchecked', 'measureWithBuild', 'parts', 'rendered', 'sourceStub']);
  });

  it('measure takes each part\'s shape, the profiles\' part and height and update; no list is required; build names the helpers; every other tool is sc-4b\'s', () => {
    const now = agentTools(3, false, true, true, true, true, true);
    const before = agentTools(3, false, true, true, true, true, false);
    expect(now.find((tool) => tool.name === 'zoom')).toEqual(before.find((tool) => tool.name === 'zoom'));
    // OC-29 C: one check a round, on a passing build (the number is no longer the tier's); its schema is sc-4b's.
    const checkNow = now.find((tool) => tool.name === 'check')!;
    expect(checkNow.input_schema).toEqual(before.find((tool) => tool.name === 'check')!.input_schema);
    expect(checkNow.description).toBe('Ask an independent reviewer to compare the photos with your LAST build and list differences. Once a round, on a build that passes the checks.');
    // OC-27 §5.0f: finish is sc-4b's with the repeat rule after it (its numbers are FINISH's, `SWATCH_MIN_REPEAT_MM`); OC-29: and
    // the colour region's face (product-neutral).
    const finishNow = now.find((tool) => tool.name === 'finish')!;
    const finishBefore = before.find((tool) => tool.name === 'finish')!;
    expect(finishNow.input_schema).toEqual(finishBefore.input_schema);
    expect(finishNow.description).toBe(`${finishBefore.description} width_mm is the real width the swatch region covers on the product: read it against the part it lies on. `
      + `A texture is never repeated finer than every ${SWATCH_MIN_REPEAT_MM.WOOD_LONG_AXIS} mm for wood or ${SWATCH_MIN_REPEAT_MM.FABRIC_VERTICAL} mm for fabric: a smaller width is raised to that.`
      + ' A colour region lies on a lit face of its material that faces up or toward the camera: never a recess, a shaded inner face or a highlight.');
    for (const word of ['seat', 'back', 'arm', 'cushion', 'top']) expect(finishNow.description.slice(finishBefore.description.length)).not.toContain(word);
    // build: sc-4b's description and schema, then the helpers' signatures (the prelude's, at most 600 bytes) and when to use them.
    const build = now.find((tool) => tool.name === 'build')!;
    const buildBefore = before.find((tool) => tool.name === 'build')!;
    expect(build.input_schema).toEqual(buildBefore.input_schema);
    expect(build.description.startsWith(buildBefore.description)).toBe(true);
    const helpers = build.description.slice(buildBefore.description.length);
    expect(helpers.startsWith(' A Python program has these helpers predefined:\nHelpers (Python; return forma text, mm):\nsoft_block(w,d,h,r=0,crown=0,')).toBe(true);
    const signature = helpers.slice(helpers.indexOf('Helpers ('), helpers.indexOf('\nA part your table'));
    // OC-27 §5.0f: the helpers' limits (566 bytes before them).
    expect(Buffer.byteLength(signature, 'utf8')).toBe(720);
    expect(Buffer.byteLength(signature, 'utf8')).toBeLessThanOrEqual(PRELUDE_SIGNATURE_MAX_BYTES);
    for (const name of ['soft_block(', 'bar(axis,section,taper=1)', 'roll(path,section)', 'named(name,shape,*ops)']) expect(signature).toContain(name);
    for (const limit of ['along 2-16 points', 'a list of forma lines (lines += named(...))', 'bend radius >= ~0.7 x its larger side', 'never turning back along its main axis',
      'bend radius >= 0.6 x its larger side']) expect(signature, limit).toContain(limit);
    expect(helpers).toContain('A part your table gives a crown, rounded edges or a bent or leaning axis is built to them, never as a plain box: soft_block for soft or '
      + 'upholstered blocks, bar for curved, leaning or splayed legs and rails, roll for rolled edges, or where no helper fits its outline a loft whose sections carry '
      + 'the crown and radii; zero radius and crown give a plain block.');
    expect(helpers).toContain('never reuse their names');
    // A revision round's build names them too (its program may be the base's, built with them).
    expect(agentTools(3, true, true, true, true, true, true).find((tool) => tool.name === 'build')!.description).toContain(signature);
    expect(AGENT_PRELUDE).toBe('p2');
    const measure = now.find((tool) => tool.name === 'measure')!;
    const schema = measure.input_schema as { properties: Record<string, { items?: { properties: Record<string, unknown>; required: string[] } }>; required?: string[] };
    expect(schema.required).toBeUndefined();
    expect(schema.properties.update).toEqual({ type: 'boolean' });
    expect(Object.keys(schema.properties.parts!.items!.properties)).toEqual(expect.arrayContaining(['axis', 'section', 'crown_mm', 'crown_face', 'edges']));
    expect(schema.properties.parts!.items!.properties.section).toEqual({ type: 'string', enum: ['rect', 'round', 'superellipse'] });
    expect(schema.properties.parts!.items!.properties.crown_face).toEqual({ type: 'string', enum: ['top', 'front', 'back', 'sides'] });
    expect(schema.properties.parts!.items!.required).toEqual(['part', 'top_width_mm', 'bottom_width_mm', 'height_mm', 'z0_mm', 'photos', 'taper', 'widths']);
    expect(schema.properties.profiles!.items!.properties).toHaveProperty('z_mm');
    expect(schema.properties.profiles!.items!.properties).toHaveProperty('part');
    // sc-4b's measure is untouched (sc-4c has its own object).
    expect((before.find((tool) => tool.name === 'measure')!.input_schema as { required: string[] }).required).toEqual(['scales', 'parts', 'profiles', 'thickness']);
    expect(measure.description).toContain('Each part\'s shape (give it for every part; straight, flat and sharp are answers too)');
    expect(measure.description).toContain('3 to 8 centreline points [x_mm, y_mm, z_mm] of a part that bends or leans');
    expect(measure.description).toContain('Zoom every soft edge and every leg before you build.');
    expect(measure.description).toContain('A shape value that does not read is left out with a line.');
    expect(measure.description).toContain('update: true changes your last table, accepted or refused: give only the rows that change');
    expect(measure.description).toContain('A profile may name its part and z_mm');
    expect(measure.description).toContain('never in the same turn as a build');
    expect(measure.description).not.toContain('every flat part');
    expect(measure.description).toContain('every seat, backrest or cushion (a soft one is not flat');
  });

  it('the reviewer of an sc-4c build asks each part\'s shape against its row and is told that piece joints in clay are not defects; product-neutral', () => {
    const now = reviewerTaskText(product, undefined, true, reviewerParts, true, true);
    const before = reviewerTaskText(product, undefined, true, reviewerParts, true, false);
    const answer = before.indexOf('\nFinal answer JSON only');
    expect(now.startsWith(before.slice(0, answer))).toBe(true);
    expect(now.endsWith(before.slice(answer))).toBe(true);
    const added = now.slice(answer, now.indexOf('\nFinal answer JSON only'));
    for (const question of ['is its axis straight or curved', 'are its faces flat or crowned', 'are its edges sharp or rounded', 'against its row of the builder\'s measurements',
      'shows a line where two pieces meet in the clay renders: that line is not a defect']) expect(added).toContain(question);
    for (const word of ['armchair', 'sofa', 'cushion', 'seat', 'back', 'arm ']) expect(added.toLowerCase()).not.toContain(word);
    // Without the part-by-part answer (sc-2) there is no shape question.
    expect(reviewerTaskText(product, undefined, true, null, true, true)).not.toContain('SHAPE');
  });

  it('OC-29: the reviewer is told up front how many zooms its answer needs (one per part, at most 8: the loop\'s own number) and its turns; the cost lines are pinned', () => {
    const text = reviewerTaskText(product, undefined, true, reviewerParts, true, true);
    const need = reviewerZoomsNeeded(reviewerParts.parts.length);
    expect(text).toContain(`\nZoom at least ${need} region${need === 1 ? '' : 's'} before your final answer (one per part above), and ask for them together: up to 12 zooms fit in one turn. `
      + `An answer after fewer zooms, or without a verdict for every part, is asked again. You have at most ${REVIEWER_MAX_TURNS_SC4C} turns in all.\nFinal answer JSON only`);
    const many = { ...reviewerParts, parts: Array.from({ length: 12 }, (_v, i) => ({ ...reviewerParts.parts[0]!, name: `p${i}` })) };
    expect(reviewerTaskText(product, undefined, true, many, true, true)).toContain(`Zoom at least ${reviewerZoomsNeeded(12)} regions before`);
    expect(reviewerZoomsNeeded(12)).toBe(8);
    expect(reviewerTaskText(product, undefined, true, reviewerParts, true, false)).not.toContain('turns in all');
    expect(sha({
      contextNearlyFull: SC4C_COST_TEXT.contextNearlyFull, checkPassing: SC4C_COST_TEXT.checkPassing, reviewerLastTurn: SC4C_COST_TEXT.reviewerLastTurn,
      zoomStatus: [SC4C_COST_TEXT.zoomStatus(9, [8, 0, 2, 3], 10, 3), SC4C_COST_TEXT.zoomStatus(10, [0, 2], 10, 3), SC4C_COST_TEXT.zoomStatus(4, [1], 8, 3), SC4C_COST_TEXT.zoomStatus(0, [], 6, 1)],
      kept: MEASURE_SC4C_TEXT.kept, updateNone: MEASURE_SC4C_TEXT.updateNone,
    })).toBe(AT_SC4C.costText);
    expect(SC4C_COST_TEXT.zoomStatus(9, [8, 0, 2, 3], 10, 3)).toBe('Zooms so far: 9, in photos 0, 2, 3, 8. The first build needs at least 10 zooms in at least 3 different photos, '
      + 'asked for in earlier turns: zoom 1 more (give each zoom its part) before you build.');
    expect(Object.keys(SC4C_COST_TEXT).sort()).toEqual(['checkPassing', 'contextNearlyFull', 'reviewerLastTurn', 'zoomStatus']);
    // The older line sets are untouched.
    expect(sha(TEXT)).toBe(AT_98AD9878F_SC3.text);
  });

  it('the first round\'s tools fit the JSON limit (12,288 bytes) and each description the client\'s 4,000 characters', () => {
    for (const checks of [1, 2, 3]) for (const revision of [false, true]) {
      const list = agentTools(checks, revision, true, true, true, true, true);
      expect(Buffer.byteLength(JSON.stringify(list), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
      for (const tool of list) expect(tool.description.length, tool.name).toBeLessThanOrEqual(4000);
    }
    // Measured when sc-4c was introduced: sc-4b 8,422 bytes, sc-4c 10,133; with the helpers in build (§5.0c B) 10,953; with the
    // update form's scale key (photo and known side, review of step 2) 10,968; with the helpers' limits, the declared-shape rule
    // and finish's repeat rule (§5.0f) 11,556; with OC-29's update wording, check text and colour region face 11,745 (any checks).
    expect(Buffer.byteLength(JSON.stringify(agentTools(3, false, true, true, true, true, true)), 'utf8')).toBe(11_745);
    expect(Buffer.byteLength(JSON.stringify(agentTools(1, false, true, true, true, true, true)), 'utf8')).toBe(11_745);
  });

  it('the system prompt: seats and cushions are not called flat; a first round asks every part\'s shape and the zooms of soft edges and legs; product-neutral', () => {
    for (const revision of [false, true]) {
      const now = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, [], true, true);
      const before = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, [], true, false);
      expect(now).not.toContain('every flat part');
      expect(now).toContain('- Thickness: measure the thickness of every board or panel (top board, apron or skirt, shelf, panel) and of every seat,\n  backrest or cushion (a soft one is not flat)');
      expect(before).toContain('every flat part (top board, apron or skirt, shelf, seat, backrest, panel, cushion)');
      for (const word of ['armchair', ' arm ', 'arm\'s', 'post on', 'the back']) expect(now.slice(now.indexOf('Modelling rules'))).not.toContain(word);
      // Every sc-4b line that sc-4c does not replace is there, in order (§5.0f: the soft-parts opening, the loft sentence and the
      // sink rule are reworded; the flat-parts rule is new).
      const replaced = ['   each flat part\'s thickness', '- Thickness: measure', '- Soft and curved parts', '  curves, never carved from a box.', '  (default 24, at most 128)',
        '  evenly spaced points. sweep(', '- A swept edge goes about 15 mm', '  its end starts 0.5 mm behind'];
      const kept = before.split('\n').filter((line) => !replaced.some((start) => line.startsWith(start)));
      const lines = now.split('\n');
      let at = 0;
      for (const line of kept) {
        at = lines.indexOf(line, at);
        expect(at, line).toBeGreaterThanOrEqual(0);
      }
    }
    const first = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, false, [], true, true);
    expect(first).toContain('each part\'s shape: axis, section, crown and rounded edges).');
    expect(first).toContain('- Shape: soft and curved parts are rarely boxes. Before the first build, zoom every soft or rounded edge');
    expect(first).toContain('Straight, flat (rect, crown 0) and\n  sharp (radius 0) are answers: give them too.');
    // A revision has no measure: no shape rule.
    expect(agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, true, [], true, true)).not.toContain('- Shape:');
  });
});

describe('OC-27 §5.0f: sc-4c\'s construction rules after paid run 1', () => {
  it('flat and straight-sided parts take the simplest primitive; loft, sweep and the helpers are for curved forms; a roll runs on from its wall; product-neutral; sc-4b unchanged', () => {
    for (const revision of [false, true]) {
      const now = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, [], true, true);
      const sc4b = agentSystemPrompt('FORMA SPEC', sizes, 1024, true, true, revision, [], true, false);
      const rules = now.slice(now.indexOf('Modelling rules'), now.indexOf('- Materials with'));
      expect(rules).toContain('- Flat and straight-sided parts (boards, tops, shelves, panels, aprons, plinths, straight legs and rails) take the simplest\n  primitive: box, or extrude2d');
      expect(rules).toContain('A ring of such panels is pieces <part>_1, <part>_2, ... overlapping at the corners.');
      expect(rules).toContain('a loft of its two 4-corner outlines with segs=128. Never loft a thin\n  part (a board, top or panel) and never cut a loft');
      expect(rules).toContain('are built with the helpers, or swept or\n  lofted along your traced curves');
      expect(rules).toContain('for a curved outline pass segs=128');
      expect(rules).toContain('is as wide as that part\'s wall where they meet, so its sides run on from the wall\'s faces');
      expect(rules).not.toContain('A swept edge goes about 15 mm');
      for (const word of ['armchair', 'sofa', 'sehpa', 'coffee', 'seat', 'cushion,', ' arm ', 'scallop pattern']) expect(rules.replace('cushions,', '')).not.toContain(word);
      expect(sc4b).toContain('- A swept edge goes about 15 mm into the soft part beneath it');
      expect(sc4b).not.toContain('Flat and straight-sided parts');
    }
  });
});

/**
 * OC-27 §5.0g: `sc-4d` is `sc-4c` with the joints in `measure` (its own tool object), the joint lines of a build and the
 * reviewer's JOINT_UNMET questions; lines only (architect review). Pinned when introduced, before any sc-4d run; every sc-4c
 * pin above holds with `sc4d` false.
 */
const AT_SC4D: Record<string, string> = {
  tools: 'ed588b6d363e68718bfc5aabedb6ec796386bc0bdf6329afd552de10eb717e61',
  // Re-pinned with measure's "no joints yet" line and the "through" line (reviews of §5.0g; sc-4d never enrolled).
  text: 'd06efea16eaf013cef87c30c9582b1741da22aaf5c9ce629134cc948807614ed',
  'reviewer task': '2800ea8fd8f9d66ba7955f8f7c16e5ce06cfd190ac52260f11821c0a06086a2d',
};

describe('OC-27 §5.0g: the sc-4d texts', () => {
  const tools = (sc4d: boolean, lean: boolean) => [1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, true, true, lean, sc4d)));

  it('sc-4c\'s tools are unchanged with sc4d false; sc-4d differs only in measure (the joints), within the tools\' byte cap', () => {
    expect(sha(tools(false, false))).toBe(AT_SC4C.tools);
    expect(sha([...tools(true, false), ...tools(true, true)])).toBe(AT_SC4D.tools);
    for (const lean of [false, true]) for (const checks of [0, 1, 2, 3]) for (const revision of [false, true]) {
      const d = agentTools(checks, revision, true, true, true, true, true, lean, true);
      const c = agentTools(checks, revision, true, true, true, true, true, lean, false);
      expect(Buffer.byteLength(JSON.stringify(d), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
      for (const tool of c.filter((each) => each.name !== 'measure')) expect(d.find((each) => each.name === tool.name)).toEqual(tool);
    }
    const measure = agentTools(3, false, true, true, true, true, true, false, true).find((tool) => tool.name === 'measure')!;
    expect(Object.keys((measure.input_schema as { properties: object }).properties)).toContain('joints');
    expect(measure.description).toContain('joints (up to 16)');
    // A revision round has no measure: nothing changes there.
    expect(agentTools(3, true, true, true, true, true, true, false, true)).toEqual(agentTools(3, true, true, true, true, true, true, false, false));
  });

  it('the joint lines and measure\'s joint answers are pinned; product-neutral', () => {
    const text = {
      joints: SC4D_TEXT.joints(['a', 'b'], 3, 1), none: SC4D_TEXT.joints([], 5, 0), missing: SC4D_TEXT.missing('x mounted_on y (front)', ['x']),
      gap: SC4D_TEXT.gap('j', 'leg', 'body', 20, 'z300'), inside: SC4D_TEXT.inside('j', 'post', 'arm', 44.6, 'z500'), through: SC4D_TEXT.through('j', 'leg', 'top', 90, '0,0'), proud: SC4D_TEXT.proud('j', 'post', 'arm', 43.9, 'z400'),
      behind: SC4D_TEXT.behind('j', 'seat', 'post', 24, 'z260'), step: SC4D_TEXT.step('j', 'roll', 'wall', 17.7, '0°'), unreadable: SC4D_TEXT.unreadable,
      reviewer: SC4D_TEXT.reviewer(['a', 'b']), dropped: MEASURE_SC4D_TEXT.jointsDropped(['x']), accepted: MEASURE_SC4D_TEXT.joints(7), noJoints: MEASURE_SC4D_TEXT.none,
    };
    expect(sha(text)).toBe(AT_SC4D.text);
    for (const line of Object.values(text)) for (const word of ['armchair', 'sofa', 'sehpa', 'Must be fixed', 'refuse']) expect(line).not.toContain(word);
  });

  it('the reviewer is asked about the joints not met only when there are some (sc-4c\'s task is unchanged without them)', () => {
    const joints = ['front_post_left flush_with shell (front): front_post_left\'s face stands 43.9 mm proud of shell\'s (at z400)'];
    expect(reviewerTaskText(product, undefined, true, { ...reviewerParts, joints: [] }, true, true)).toBe(reviewerTaskText(product, undefined, true, reviewerParts, true, true));
    const asked = reviewerTaskText(product, undefined, true, { ...reviewerParts, joints }, true, true);
    expect(asked).toContain('JOINT_UNMET');
    expect(asked).toContain(joints[0]);
    expect(sha(asked)).toBe(AT_SC4D['reviewer task']);
  });
});

/**
 * OC-27 D (spec §5.0h, owner option 1): `sc-4e` is `sc-4d` with marks in `measure` (its own tool object), the front photo's
 * camera solved from them and the build's outline over the front photo once for the agent and for the reviewer. Pinned when
 * introduced, before any sc-4e run; every sc-4d pin above holds with `sc4e` false.
 */
const AT_SC4E: Record<string, string> = {
  // Re-pinned by §5.0i: measure's marks text trimmed from 4 095 to 3 988 characters (the envelope's 4 000; sc-4e was unreleased
  // and could not start a round; batch 1 ran it on the test stack with a local cap patch). Was a411a757….
  tools: '1b5b1f65fc779fc22bda0431d554d63c4ffde6e6658019fe7de968b30d66b880',
  text: '149f14f934b117c8a3319885134d330ec9f4934f4ac3f2209d9dc7fc38a5d7b9',
};

describe('OC-27 §5.0h: the sc-4e texts', () => {
  const tools = (sc4e: boolean, lean: boolean) => [1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, true, true, lean, true, sc4e)));

  it('sc-4d\'s tools are unchanged with sc4e false; sc-4e differs only in measure (the marks), within the raised byte cap', () => {
    expect(sha([...tools(false, false), ...tools(false, true)])).toBe(AT_SC4D.tools);
    expect(sha([...tools(true, false), ...tools(true, true)])).toBe(AT_SC4E.tools);
    let largest = 0;
    for (const lean of [false, true]) for (const checks of [0, 1, 2, 3, 4]) for (const revision of [false, true]) {
      const e = agentTools(checks, revision, true, true, true, true, true, lean, true, true);
      const d = agentTools(checks, revision, true, true, true, true, true, lean, true, false);
      largest = Math.max(largest, Buffer.byteLength(JSON.stringify(e), 'utf8'));
      for (const tool of d.filter((each) => each.name !== 'measure')) expect(e.find((each) => each.name === tool.name)).toEqual(tool);
    }
    expect(largest).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
    expect(largest).toBeGreaterThan(12_288);
    const measure = agentTools(3, false, true, true, true, true, true, false, true, true).find((tool) => tool.name === 'measure')!;
    expect(Object.keys((measure.input_schema as { properties: object }).properties)).toEqual(expect.arrayContaining(['joints', 'marks']));
    expect(measure.description).toContain('marks (up to 24)');
    // sc4e without sc4d (an impossible combination) keeps sc-4c's measure; a revision has no measure.
    expect(agentTools(3, false, true, true, true, true, true, false, false, true)).toEqual(agentTools(3, false, true, true, true, true, true, false, false, false));
    expect(agentTools(3, true, true, true, true, true, true, false, true, true)).toEqual(agentTools(3, true, true, true, true, true, true, false, true, false));
  });

  it('the outline lines and measure\'s mark answers are pinned; product-neutral, never a refusal', () => {
    const text = {
      agent: SC4E_TEXT.agent(0, 8.2), agentNone: SC4E_TEXT.agentNone('it could not be drawn'), reviewer: SC4E_TEXT.reviewer(0, 8.2),
      fitted: MEASURE_SC4E_TEXT.fitted(0, 9, 8.2), notFitted: MEASURE_SC4E_TEXT.notFitted('why'), none: MEASURE_SC4E_TEXT.none, dropped: MEASURE_SC4E_TEXT.marksDropped(['x']),
    };
    expect(sha(text)).toBe(AT_SC4E.text);
    for (const line of Object.values(text)) for (const word of ['armchair', 'sofa', 'sehpa', 'Must be fixed', 'refuse']) expect(line).not.toContain(word);
  });
});

/**
 * OC-27 §5.0i: every tool list the agent or the reviewer can be sent, in every version and flag combination (impossible ones
 * too), fits the converse envelope: each description within `maxToolDescriptionChars` (sc-4e's measure was 4 095 and could not
 * start a round) and the whole list within `maxToolsJsonBytes`. A new version flag of `agentTools` is added to `AGENT_TOOL_FLAGS`.
 */
const AGENT_TOOL_FLAGS = 10;
describe('OC-27 §5.0i: every version\'s tools fit the converse envelope', () => {
  it('each tool description is within the envelope\'s cap and each tool list within its byte cap', () => {
    const lists: { label: string; tools: ReturnType<typeof agentTools> }[] = [];
    for (let mask = 0; mask < 1 << AGENT_TOOL_FLAGS; mask++) {
      const flags = Array.from({ length: AGENT_TOOL_FLAGS }, (_, bit) => (mask & (1 << bit)) !== 0);
      const [revision, sc2, sc3, sc4a, sc4b, sc4c, lean, sc4d, sc4e, sc4f] = flags as [boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean];
      for (const checks of [0, 1, 2, 3, 4]) lists.push({ label: `checks ${checks} flags ${flags.map(Number).join('')}`, tools: agentTools(checks, revision, sc2, sc3, sc4a, sc4b, sc4c, lean, sc4d, sc4e, sc4f) });
    }
    for (const sc2 of [false, true]) lists.push({ label: `reviewer ${sc2}`, tools: reviewerTools(sc2) });
    for (const { label, tools } of lists) {
      for (const tool of tools) expect(tool.description.length, `${label} ${tool.name}`).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolDescriptionChars);
      expect(Buffer.byteLength(JSON.stringify(tools), 'utf8'), label).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
    }
  });
});

/**
 * OC-27 §5.0i: `sc-4f` is `sc-4e` with the swatch size rule for overview photos in `finish` (first rounds); every sc-4e pin
 * holds with `sc4f` false. Pinned when introduced, before any sc-4f run.
 */
const AT_SC4F: Record<string, string> = {
  tools: '0d5a3991c872c27d7cd118d5f374a07dd055bb15932387d91cf35a36bbfabd68',
  reviewer: '66dd75a768fc5f6bcb436ba4e3a3a5d52bf2c1cd261dfa32df450e0779868319',
};

describe('OC-30 step 0: the sc-4f tools and reviewer text', () => {
  const tools = (sc4f: boolean, lean: boolean) => [1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, true, true, lean, true, true, sc4f)));

  it('sc-4e\'s tools are unchanged with sc4f false; sc-4f differs only in a first round\'s measure (the trim kind)', () => {
    expect(sha([...tools(false, false), ...tools(false, true)])).toBe(AT_SC4E.tools);
    expect(sha([...tools(true, false), ...tools(true, true)])).toBe(AT_SC4F.tools);
    for (const lean of [false, true]) for (const checks of [0, 1, 2, 3]) for (const revision of [false, true]) {
      const f = agentTools(checks, revision, true, true, true, true, true, lean, true, true, true);
      const e = agentTools(checks, revision, true, true, true, true, true, lean, true, true, false);
      for (const tool of e.filter((each) => each.name !== 'measure' || revision)) expect(f.find((each) => each.name === tool.name)).toEqual(tool);
      const measure = f.find((each) => each.name === 'measure');
      if (!revision) {
        expect(measure!.description).toBe(e.find((each) => each.name === 'measure')!.description);
        expect(JSON.stringify(measure!.input_schema)).toContain('"cushion","other","trim"');
      }
    }
  });

  it('the sc-4f reviewer text asks each difference\'s kind; sc-4e\'s is unchanged', () => {
    const text = (sc4f: boolean) => [undefined, [], ['top']].flatMap((onPurpose) => [reviewerParts, { parts: reviewerParts.parts, table: null }].map((parts) => reviewerTaskText(product, onPurpose, true, parts, true, true, sc4f)));
    expect(text(false)).toEqual([undefined, [], ['top']].flatMap((onPurpose) => [reviewerParts, { parts: reviewerParts.parts, table: null }].map((parts) => reviewerTaskText(product, onPurpose, true, parts, true, true))));
    expect(sha(text(true))).toBe(AT_SC4F.reviewer);
    expect(text(true)[0]).toContain('"kind":"structure|size|detail"');
    expect(text(false)[0]).not.toContain('kind');
  });
});

/** OC-30 step 2: `sc-4h` is `sc-4f` with material selection: its own `finish` and two places of the system prompt. Pinned before any sc-4h run. */
const AT_SC4H = { tools: '2615d7519266fd8e605190e7f0e97d603bee2a229cceee22f57b3f2ed9abc138', system: '493b0d1f7bf0e8b04b8428778ca79c4eeebb6588b4186269f223968a9119acf5', text: '213e6f4ce40b2768be6a623b97325c62d5ed34abe702a05cfed61aec06653756' };
describe('OC-30 step 2: the sc-4h tools and texts', () => {
  const tools = (materials: boolean) => [1, 2, 3].flatMap((checks) => [false, true].flatMap((revision) => [false, true].map((lean) => agentTools(checks, revision, true, true, true, true, true, lean, true, true, true, materials))));
  const system = (materials: boolean) => [false, true].map((revision) => agentSystemPrompt('SPEC', sizes, 1024, true, true, revision, ['FRONT', 'CLOSEUP', null], true, true, false, materials));

  it('sc-4f is unchanged without it; with it only finish\'s description differs, shorter, and every tool fits the envelope', () => {
    expect(sha([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, true, true, false, true, true, true))).concat([1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, true, true, true, true, true, true)))))).toBe(AT_SC4F.tools);
    const before = tools(false), after = tools(true);
    after.forEach((list, i) => {
      for (const tool of list) {
        const old = before[i]!.find((each) => each.name === tool.name)!;
        expect(tool.input_schema).toEqual(old.input_schema);
        if (tool.name === 'finish') expect(tool.description.length).toBeLessThan(old.description.length);
        else expect(tool.description).toBe(old.description);
        expect(tool.description.length).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolDescriptionChars);
      }
      expect(Buffer.byteLength(JSON.stringify(list), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
    });
    expect(sha(after)).toBe(AT_SC4H.tools);
  });
  it('the system prompt names the family words and asks for regions, not swatches', () => {
    for (const text of system(true)) {
      expect(text).toContain('Name each material by what it is');
      expect(text).toContain('finish, with colour regions for every material');
      expect(text).not.toContain('with swatches for patterned materials');
    }
    for (const text of system(false)) expect(text).not.toContain('Name each material by what it is');
    expect(sha(system(true))).toBe(AT_SC4H.system);
    expect(sha([SC4H_TEXT.region(['oak'], ['x']), SC4H_TEXT.region(['oak', 'white'], []), SC4H_TEXT.family(['white']), SC4H_TEXT.family(['a', 'b']), SC4H_TEXT.swatchBox('rug', true), SC4H_TEXT.swatchBox('rug', false)])).toBe(AT_SC4H.text);
  });
});

/**
 * OC-30 integration: `sc-5e` has no text of its own: its tools and system prompt are sc-4h's (`AT_SC4H`), its build lines sc-5a's
 * (`AT_SC5A`); the loop's test compares its requests with theirs. Here: the envelope it is sent in.
 */
describe('OC-30 integration: the sc-5e envelope', () => {
  it('every tool description and the tools\' JSON are within the provider\'s limits, in every tier, first round and revision, lean or not', () => {
    const lists = [0, 1, 2, 3].flatMap((checks) => [false, true].flatMap((revision) => [false, true].map((lean) => agentTools(checks, revision, true, true, true, true, true, lean, true, true, true, true))));
    expect(Math.max(...lists.flatMap((list) => list.map((tool) => tool.description.length)))).toBeLessThanOrEqual(4000);
    expect(AI_CONVERSE_LIMITS.maxToolDescriptionChars).toBeLessThanOrEqual(4000);
    expect(Math.max(...lists.map((list) => Buffer.byteLength(JSON.stringify(list), 'utf8')))).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
  });
});

/** OC-30 step 6: sc-5f's own texts (the classifier's boxes, the crop's label, the off-product line); and its own `finish` (step 6b); its system prompt is sc-5e's. */
const AT_SC5F = { tools: 'c1069079cab695f5043b93ef9d2cf1dc5c712683a1cc1d601aab81cf617a0b2d',
  text: '761a8e8dda58bee17ce11911f3be6410c4ed12a817b0f11d6000ee2fc27bf30a', classifier: '18b53ec55bd739b123fda8bc7ffcdf556756f79dfc527d38a43c439efb17da62' };

describe('OC-30 step 6: the sc-5f texts', () => {
  it('step 6b: only finish differs from sc-5e\'s tools: the patch out of the sheen, its part and the grain; within the limits', () => {
    const tools = (grain: boolean) => [0, 1, 2, 3].flatMap((checks) => [false, true].flatMap((revision) => [false, true].map((lean) => agentTools(checks, revision, true, true, true, true, true, lean, true, true, true, true, grain))));
    const before = tools(false), after = tools(true);
    after.forEach((list, i) => {
      for (const tool of list) {
        if (tool.name !== 'finish') expect(tool).toEqual(before[i]!.find((each) => each.name === tool.name));
        expect(tool.description.length).toBeLessThanOrEqual(4000);
      }
      const finish = list.find((tool) => tool.name === 'finish')!;
      expect(finish.description).toContain('In part, name the part the patch is on.');
      expect(finish.description.includes('vertical grain')).toBe(finish.description.includes('say it in plain'));
      expect(JSON.stringify(finish.input_schema)).toContain('"part":{"type":"string"}');
      expect(Buffer.byteLength(JSON.stringify(list), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
    });
    expect(sha(after)).toBe(AT_SC5F.tools);
  });
  it('are pinned; the classifier without boxes is every earlier version\'s', () => {
    expect(sha([SC5F_TEXT.offProduct('oak', [1]), SC5F_TEXT.offProduct('oak', [0, 2]), SC5F_TEXT.crop('x')])).toBe(AT_SC5F.text);
    expect(sha([AGENT_CLASSIFIER_SYSTEM, AGENT_CLASSIFIER_SCHEMA, AGENT_CLASSIFIER_BOXES_SYSTEM, AGENT_CLASSIFIER_BOXES_SCHEMA])).toBe(AT_SC5F.classifier);
  });
});

/** OC-33: sc-5g's zoom tool, its system prompt, its lines and its reviewer's turns; every other tool is sc-5f's. */
const AT_SC5G = { tools: '0f5d5db73c253deb7a49c7d6c2bd6d695c944a5dc74aaf7005303d1e059f953e', system: '566ec8fe90adaea0714d3d6acb584676698cb6a5174f6f81fec3675a79809ab1', text: '4c78fdd0e7bf74db0e1be3fac40b68700c3a5a6b8c570e94ec99ab412b0c0772', reviewer: '6f372496d8042b7aa12c35cc2e6c1c9d7f31a26daddc918a16e6a58d9a51bbeb' };

describe('OC-33: the sc-5g texts', () => {
  const tools = (control: boolean) => [0, 1, 2, 3].flatMap((checks) => [false, true].map((revision) => agentTools(checks, revision, true, true, true, true, true, false, true, true, true, true, true, control)));
  const system = (control: boolean) => [false, true].map((revision) => agentSystemPrompt('SPEC', sizes, 1024, true, true, revision, ['FRONT', 'CLOSEUP', null], true, true, false, true, control));

  it('only zoom, and build with its edits, differ from sc-5f\'s tools, within the limits', () => {
    const before = tools(false), after = tools(true);
    after.forEach((list, i) => {
      for (const tool of list) {
        if (tool.name === 'build') { expect(tool.description).toContain('edits instead of code'); expect(tool.input_schema).toMatchObject({ required: ['language'] }); }
        else if (tool.name !== 'zoom') expect(tool).toEqual(before[i]!.find((each) => each.name === tool.name));
        expect(tool.description.length).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolDescriptionChars);
      }
      expect(Buffer.byteLength(JSON.stringify(list), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
    });
    expect(sha(after)).toBe(AT_SC5G.tools);
  });
  it('the system prompt is sc-5f\'s without the run control, and pinned with it', () => {
    expect(sha([false, true].map((revision) => agentSystemPrompt('SPEC', sizes, 1024, true, true, revision, ['FRONT', 'CLOSEUP', null], true, true, false, true)))).toBe(AT_SC4H.system);
    expect(sha(system(false))).toBe(AT_SC4H.system);
    const [first, revision] = system(true);
    expect(first).toContain('You have 3 zoom turns and 18 regions before measure');
    expect(revision).not.toContain('before measure');
    for (const text of [first!, revision!]) { expect(text).toContain('It is not a calculator'); expect(text).toContain('one flat pane'); expect(text).not.toContain('undefined'); }
    expect(sha(system(true))).toBe(AT_SC5G.system);
  });
  it('the lines and the reviewer\'s turns are pinned; without turns the reviewer\'s text is sc-4f\'s', () => {
    expect(sha([SC5G_TEXT.zoomsLeft(8, 2), SC5G_TEXT.zoomsLeft(1, 1), ...Object.values(SC5G_TEXT).filter((text) => typeof text === 'string')])).toBe(AT_SC5G.text);
    const text = (turns?: 1 | 2) => reviewerTaskText(product, undefined, true, reviewerParts, true, true, true, turns);
    expect(text()).toContain('at most 4 turns');
    for (const turns of [1, 2] as const) expect(text(turns)).not.toContain('at most 4 turns');
    expect(sha([text(1), text(2)])).toBe(AT_SC5G.reviewer);
  });
});

/** OC-40: sc-5h is sc-5g with each photo's view in the photo list; its tools, lines and reviewer are sc-5g's (the same flags). */
const AT_SC5H = { system: 'a198aee7b287ac30e1f332bf6938c565ae69082884bbc24ad303ad225b4c53d6' };

describe('OC-40: the sc-5h system prompt', () => {
  const slots = ['FRONT', 'SIDE_LEFT', 'TOP', 'CLOSEUP', null];
  const all = slots.map(() => sizes[0]!);
  const system = (views: boolean, list: (string | null)[] = slots) => [false, true].map((revision) => agentSystemPrompt('SPEC', all, 1024, true, true, revision, list, true, true, false, true, true, views));

  it('differs from sc-5g only in the photo list and the line under it', () => {
    system(true).forEach((text, index) => {
      const before = system(false)[index]!.split('\n'), after = text.split('\n');
      const added = after.filter((line) => !before.includes(line)), gone = before.filter((line) => !after.includes(line));
      expect(gone).toHaveLength(1);
      expect(added).toHaveLength(3);
      for (const word of [', front)', ', left side)', ', top, from above)', ', close-up)']) expect(added[0]).toContain(word);
      expect(added[0]!.replace(/, (front|left side|top, from above)\)/g, ')')).toBe(gone[0]);
      expect(added.slice(1).join('\n')).toBe(PHOTO_VIEW_LINE);
    });
  });
  it('names every stored view, the older ones too; a photo without a view is listed without a word', () => {
    for (const slot of CAPTURE_PHOTO_SLOTS) expect(photoViewSuffix(slot), slot).toMatch(/^, [a-z]/);
    expect(new Set(CAPTURE_PHOTO_SLOTS.map(photoViewSuffix)).size).toBe(CAPTURE_PHOTO_SLOTS.length);
    for (const junk of [null, undefined, '', 'LEFT', 'constructor']) expect(photoViewSuffix(junk)).toBe('');
  });
  it('is pinned', () => expect(sha(system(true))).toBe(AT_SC5H.system));
});

/** OC-30 step 4: the sc-5a line texts (V1), product-neutral; sc-5a's tools and reviewer text are sc-4f's (the same flags). */
const AT_SC5A = { text: 'aabc414de110091c505bee3299774422f64ea7233caa916b36f119ee019f6c94' };

describe('OC-30 step 4: the sc-5a V1 texts', () => {
  it('are pinned', () => {
    const texts = [
      SC5A_TEXT.header(0), SC5A_TEXT.header(2), SC5A_TEXT.unread, SC5A_TEXT.under('display', 'body', 0.5, 'front'), SC5A_TEXT.inside('core', 'body'), SC5A_TEXT.became('core', 2),
      SC5A_TEXT.offCentre(30), SC5A_TEXT.twins('arm_left', 'arm_right', 15, '-400,0,300', 3.5), SC5A_TEXT.drift(2, { removed: 'rib', hidden: 'display' }),
    ];
    expect(sha(texts)).toBe(AT_SC5A.text);
    expect(texts.join(' ')).not.toContain('Must be fixed');
  });
});

/** OC-30 step 5: the sc-5b line texts (the closed-question review); the catalogue's own pin is in `review-questions.spec.ts`. */
const AT_SC5B = { text: 'd47a33d376e60c22b4eab8f447369f79d0d7125e04544b1aa83284589304b9a6' };

describe('OC-30 step 5: the sc-5b review texts', () => {
  it('are pinned and never say "must be fixed"', () => {
    const line = SC5B_TEXT.contradiction('back lean', [1, 2], 'clear (about 9 to 15)', "the build's back is upright", ['backrest']);
    const texts = [
      line, SC5B_TEXT.contradiction('leg count', [], '4', 'the build stands on 3 separate feet', []), SC5B_TEXT.notCompared([]), SC5B_TEXT.notCompared(['top: 30 mm']),
      SC5B_TEXT.result(1, { lines: [line], more: 2, agree: 1, unread: ['leg count'], cannotTell: ['back plan'], unanswered: ['side lean'], code: ['top: 30 mm'] }), SC5B_TEXT.result(1, { lines: [], more: 0, agree: 12, unread: [], cannotTell: [], code: [] }),
      SC5B_TEXT.later({ fresh: [line], more: 3, still: ['side lean'], solved: ['seat height'] }), SC5B_TEXT.later({ fresh: [], still: [], solved: ['seat height'] }),
    ];
    expect(sha(texts)).toBe(AT_SC5B.text);
    expect(texts.join(' ')).not.toMatch(/must be fixed/i);
  });
});
