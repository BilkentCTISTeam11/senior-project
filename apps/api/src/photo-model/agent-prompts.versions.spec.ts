import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentSystemPrompt, agentTools, GATE_TEXT, reviewerTaskText, reviewerTools, revisionOpeningTexts, TEXT } from './agent-prompts';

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
