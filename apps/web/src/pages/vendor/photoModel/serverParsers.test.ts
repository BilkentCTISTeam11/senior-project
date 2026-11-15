import { beforeAll, describe, expect, it } from 'vitest';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';
import { adminCheckSourcesOf, adminFrameReasonOf, adminPhotoModelOf } from '../../admin/model/photoModelAdmin';
import {
  acceptBodyOf, acceptRequirementsOf, checkIsTeam, PHOTO_MODEL_CHECK_SOURCES, PHOTO_MODEL_FRAME_REASONS, photoModelOf,
} from '../../../vendor/photoModel.api';
import { checkRowSentence, type PhotoModelText } from './photoModelText';
import { MODEL_OUTCOME_REASONS } from './PhotoModelRunCard';
import { cleanSentence, roundInput, type RoundDraft } from './roundDraft';
// The sources that write check rows, as text (read, never run): the package's table and every photo-model module of the API.
import checksTableSource from '../../../../../../packages/photo-model/src/checks/table.ts?raw';

// Review of bee8df2b (m6): every folder under photo-model, not only its top; never a spec, and never the test fixtures
// (`__fixtures__` writes rows of its own for tests, not rows a version can carry).
const photoModelSources = import.meta.glob<string>(
  ['../../../../../api/src/photo-model/**/*.ts', '!../../../../../api/src/photo-model/**/*.spec.ts', '!../../../../../api/src/photo-model/**/__fixtures__/**'],
  { query: '?raw', import: 'default', eager: true },
);

/**
 * The server's own pure modules (`apps/api/src/photo-model/correction.ts`, `accept-rules.ts`, `vendor-projection.ts`: no
 * Nest, no database): the bodies this page builds must pass them unchanged, and what the page computes must be what they
 * compute. Loaded at run time by a path relative to THIS file (not the working directory), so the web's type check (which
 * cannot compile the API's sources) does not follow it; vitest resolves it like any module.
 */
type AcceptRequirements = { fails: string[]; answered: { code: string; questionId: string }[]; uncheckedLayers: string[] };
type ServerModules = {
  cleanSentence: (value: unknown) => string | null;
  parseAnswer: (question: { kind: string; options: readonly string[] }, value: unknown) => unknown;
  parseCorrectionRound: (value: unknown, context: { frameCount: number }) => { ok: true; points: { text: string }[] } | { ok: false; code: string };
  acceptRequirements: (checks: unknown, versionId: string, questions: readonly Record<string, unknown>[]) => AcceptRequirements;
  parseAcceptBody: (body: unknown, requirements: AcceptRequirements) => { ok: true; body: { confirmations: string[]; comparedLayers: string[] } } | { ok: false; code: string };
  missingForAccept: (requirements: AcceptRequirements, body: { confirmations: string[]; comparedLayers: string[] }) => { unconfirmed: string[]; unticked: string[] };
  vendorCheckAction: (row: { code: string; layer: string; level: string; question: boolean; reshoot: boolean }) => string;
  vendorChecksOf: (checks: unknown) => { code: string; layer: string; level: string; question: boolean; reshoot: boolean; action: string; reason?: string; sources?: string[] }[];
  /** Part 8 review: the closed lists of a row's `reason` and `sources`, and how the projection reads them from a row's detail. */
  VENDOR_FRAME_REASONS: readonly string[];
  VENDOR_CHECK_SOURCES: readonly string[];
  vendorFrameReasonOf: (detail: unknown) => string;
  vendorCheckSourcesOf: (code: string, detail: unknown) => string[];
  VENDOR_RUN_REASONS: readonly string[];
  /** Rule 23 (a): the reason of a turned-down model from its cause (`turned-down.ts`); MODEL_TURNED_DOWN for none. */
  turnedDownReasonOf: (cause: 'TEAM' | 'CHECKS' | 'CONSENT_GONE' | null) => string;
  /** `@keyif/photo-model`'s builder issue codes (`checks/table.ts`), which the API's TEAM rule reads. */
  BUILDER_ISSUE_LEVEL: Readonly<Record<string, unknown>>;
  /** The same module's calibration switches: a check held back gives a FLAG where it would FAIL. */
  CHECK_CALIBRATED: Readonly<Record<string, unknown>>;
};
let server: ServerModules;
const apiModule = (name: string) => new URL(`../../../../../api/src/photo-model/${name}.ts`, import.meta.url).href;
const checksTable = new URL('../../../../../../packages/photo-model/src/checks/table.ts', import.meta.url).href;
beforeAll(async () => {
  const [correction, accept, projection, table] = await Promise.all([...['correction', 'accept-rules', 'vendor-projection'].map(apiModule), checksTable].map((path) => import(/* @vite-ignore */ path)));
  server = { ...correction, ...accept, ...projection, BUILDER_ISSUE_LEVEL: table.BUILDER_ISSUE_LEVEL, CHECK_CALIBRATED: table.CHECK_CALIBRATED } as ServerModules;
});

const V1 = '55555555-5555-4555-8555-555555555555';
const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.25 };

/** The body `useSendCorrection` sends for an input (`photoModel.api.ts`: empty marks and counts left out). */
const wireBody = (draft: Pick<RoundDraft, 'layer' | 'points'>) => {
  const input = roundInput(draft, V1)!;
  return {
    layer: input.layer,
    baseVersionId: input.baseVersionId,
    points: input.points.map((point) => ({
      text: point.text,
      ...(point.photo ? { photo: point.photo } : {}),
      ...(point.render ? { render: point.render } : {}),
      ...(point.counts ? { counts: point.counts } : {}),
    })),
  };
};

describe('the web-built bodies through the server\'s own parsers (review request)', () => {
  it('a correction round with a photo mark (with its set id), a render mark on the base and counts is accepted as built; the set id is never sent', () => {
    const body = wireBody({
      layer: 'PARTS',
      points: [
        { text: '  Üç çubuk  küçük halkada birleşiyor. ', photo: { index: 1, rect, setId: 'set-1' }, render: { versionId: V1, view: 'front', rect }, counts: { BARS_AT_MARK: '3' } },
        { text: 'Minder havada duruyor.', photo: null, render: null, counts: { CUSHIONS: '1' } },
      ],
    });
    const { baseVersionId, ...round } = body;
    expect(baseVersionId).toBe(V1);
    expect(round.points[0]!.photo).toEqual({ index: 1, rect });
    const parsed = server.parseCorrectionRound(round, { frameCount: 3 });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.points.map((point) => point.text)).toEqual(['Üç çubuk küçük halkada birleşiyor.', 'Minder havada duruyor.']);
  });

  it('the page cleans a sentence exactly as the server stores it', () => {
    const samples = ['a\u0007b', 'x​y‍z', 'l‮r', `${String.fromCodePoint(0xe0041)}t`, ' many   spaces ', 'emoji 👍🏽'];
    for (const sample of samples) expect(cleanSentence(sample), JSON.stringify(sample)).toBe(server.cleanSentence(sample) ?? '');
  });

  it('every answer kind the page sends fits the server\'s parseAnswer', () => {
    expect(server.parseAnswer({ kind: 'YES_NO', options: [] }, { yes: false })).toEqual({ yes: false });
    expect(server.parseAnswer({ kind: 'COUNT', options: [] }, { count: 3 })).toEqual({ count: 3 });
    expect(server.parseAnswer({ kind: 'CHOICE', options: ['Me‍tal', 'Wood'] }, { choice: 'Me‍tal' })).toEqual({ choice: 'Me‍tal' });
    expect(server.parseAnswer({ kind: 'TEXT', options: [] }, { text: cleanSentence(' A crossbar. ') })).toEqual({ text: 'A crossbar.' });
  });
});

describe('the accept step against the server\'s own accept rules (review of f25b24c6, tests)', () => {
  const CHECKS = [
    { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false },
    { code: 'PART_FLOATS', layer: 'structure', level: 'FAIL', question: true, reshoot: false },
    { code: 'PATTERN_DIRECTION', layer: 'materials', level: 'FAIL', question: true, reshoot: false },
    { code: 'PATTERN_SEAM', layer: 'materials', level: 'FAIL', question: false, reshoot: false },
    { code: 'GLB_VALIDATION', layer: 'file', level: 'NOT_CHECKED', question: false, reshoot: false },
    { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false },
  ];
  // The answered questions of version V1 as the server stores them, and as the vendor projection shows them in a round.
  const QUESTIONS = [
    { id: 'q1', versionId: V1, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', status: 'ANSWERED', answer: { yes: true } },
    // A TEXT answer to a CHECK question: states nothing a code can hold against the row.
    { id: 'q2', versionId: V1, source: 'CHECK', code: 'PART_FLOATS', kind: 'TEXT', status: 'ANSWERED', answer: { text: 'It is fixed with a screw.' } },
    // A MODEL question that happens to share a code: not the check's own question.
    { id: 'q3', versionId: V1, source: 'MODEL', code: 'PATTERN_DIRECTION', kind: 'YES_NO', status: 'ANSWERED', answer: { yes: true } },
  ];
  const run = () => photoModelOf({
    run: {
      id: 'run-1', status: 'READY', canCancel: true, inReview: false, questions: [],
      // The version as the vendor projection sends it (`vendorChecksOf`, `vendorVersionOf`'s unchecked layers).
      versions: [{ id: V1, n: 1, origin: 'FIRST', checks: server.vendorChecksOf(CHECKS), uncheckedLayers: [...new Set(server.vendorChecksOf(CHECKS).filter((row) => row.level === 'NOT_CHECKED').map((row) => row.layer))], renders: [], glbPath: null }],
      rounds: [{
        id: 'r', origin: 'ANSWER', layer: null, baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: null, versionN: null, points: [],
        answers: [
          { questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes: true }, text: null },
          { questionId: 'q2', code: 'PART_FLOATS', kind: 'TEXT', answer: { text: 'It is fixed with a screw.' }, text: null },
          { questionId: 'q3', code: 'PATTERN_DIRECTION', kind: 'YES_NO', answer: { yes: true }, text: 'Is the stripe direction right?' },
        ],
      }],
    },
  }).run!;

  it('TEXT answers and MODEL questions are not counted: the page asks for exactly what the server would miss', () => {
    const page = acceptRequirementsOf(run(), run().versions[0]!);
    const serverSide = server.acceptRequirements(CHECKS, V1, QUESTIONS);
    // A GLB_VALIDATION row that is NOT_CHECKED reads OK on a rendered version: neither side asks a tick for its layer.
    expect(serverSide.uncheckedLayers).toEqual(['detail']);
    expect(page.answered).toEqual(serverSide.answered.map((entry) => entry.code));
    expect(page.confirm.map((entry) => entry.code)).toEqual(serverSide.fails.filter((code) => !serverSide.answered.some((entry) => entry.code === code)));
    expect(page.confirm.map((entry) => entry.code)).toEqual(['PART_FLOATS', 'PATTERN_DIRECTION', 'PATTERN_SEAM']);
  });

  it('the body the page sends for everything ticked passes parseAcceptBody and leaves nothing missing', () => {
    const page = acceptRequirementsOf(run(), run().versions[0]!);
    const requirements = server.acceptRequirements(CHECKS, V1, QUESTIONS);
    expect(page.layers).toEqual(requirements.uncheckedLayers);
    // What the vendor ticks: every line the step shows.
    const body = acceptBodyOf({ confirmed: page.confirm.map((entry) => entry.code), compared: page.layers });
    const parsed = server.parseAcceptBody(body, requirements);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(server.missingForAccept(requirements, parsed.body)).toMatchObject({ unconfirmed: [], unticked: [] });
    // Without a confirmation the server misses exactly that code.
    const short = server.parseAcceptBody(acceptBodyOf({ confirmed: ['PART_FLOATS', 'PATTERN_DIRECTION'], compared: ['detail'] }), requirements);
    expect(short.ok && server.missingForAccept(requirements, short.body)).toMatchObject({ unconfirmed: ['PATTERN_SEAM'], unticked: [] });
    // With the word of each tick shown ("accept as it is" for a fault of ours), as the page sends it.
    const words = acceptBodyOf({ confirmed: page.confirm.map((entry) => entry.code), asIs: page.confirm.filter((entry) => entry.team).map((entry) => entry.code), compared: page.layers });
    expect(words.confirmations).toEqual({ PART_FLOATS: 'PRODUCT_IS_LIKE_THIS', PATTERN_DIRECTION: 'ACCEPTED_AS_IS', PATTERN_SEAM: 'ACCEPTED_AS_IS' });
    const withWords = server.parseAcceptBody(words, requirements);
    expect(withWords.ok).toBe(true);
    if (withWords.ok) expect(server.missingForAccept(requirements, withWords.body)).toMatchObject({ unconfirmed: [], unticked: [] });
  });

  it('which codes are "accept as it is" (TEAM) is what the server records as ACCEPTED_AS_IS, when it says', () => {
    const page = acceptRequirementsOf(run(), run().versions[0]!);
    const requirements = server.acceptRequirements(CHECKS, V1, QUESTIONS) as AcceptRequirements & { team?: string[] };
    expect(page.confirm.filter((entry) => entry.team).map((entry) => entry.code)).toEqual(['PATTERN_DIRECTION', 'PATTERN_SEAM']);
    // The API's list (work in progress at the time of writing): the same codes among those still to confirm.
    if (Array.isArray(requirements.team)) expect(page.confirm.filter((entry) => entry.team).map((entry) => entry.code)).toEqual(requirements.team.filter((code) => page.confirm.some((entry) => entry.code === code)));
  });

  it('part 8: COUNT_DIFFERS and FRAME_END_LOOSE (question: true, no question opened) are lines the page asks to confirm, as the server requires', () => {
    const rows = [
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false },
      { code: 'FRAME_END_LOOSE', layer: 'frame', level: 'FAIL', question: true, reshoot: false },
      { code: 'PARTS_REMOVED', layer: 'structure', level: 'FAIL', question: false, reshoot: false },
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false },
    ];
    const views = server.vendorChecksOf(rows);
    expect(views.map((row) => row.action)).toEqual(['CORRECT', 'CORRECT', 'CORRECT', 'NONE']);
    const framed = photoModelOf({
      run: {
        id: 'run-1', status: 'READY', canCancel: true, inReview: false, questions: [], rounds: [],
        versions: [{ id: V1, n: 2, origin: 'CORRECTION', layer: 'FRAME', checks: views, uncheckedLayers: [...new Set(views.filter((row) => row.level === 'NOT_CHECKED').map((row) => row.layer))], renders: [], glbPath: null }],
      },
    }).run!;
    const page = acceptRequirementsOf(framed, framed.versions[0]!);
    const requirements = server.acceptRequirements(rows, V1, []);
    expect(page.confirm.map((entry) => entry.code)).toEqual(requirements.fails);
    expect(page.confirm).toEqual([{ code: 'COUNT_DIFFERS', team: false }, { code: 'FRAME_END_LOOSE', team: false }, { code: 'PARTS_REMOVED', team: false }]);
    expect(page.layers).toEqual(requirements.uncheckedLayers);
    // Everything ticked: nothing missing, so no 409 PHOTO_MODEL_ACCEPT_INCOMPLETE.
    const parsed = server.parseAcceptBody(acceptBodyOf({ confirmed: page.confirm.map((entry) => entry.code), compared: page.layers }), requirements);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(server.missingForAccept(requirements, parsed.body)).toMatchObject({ unconfirmed: [], unticked: [] });
    // And each line has its own sentence, not the numbered neutral one.
    for (const { code } of page.confirm) {
      expect((en.vendorPhotoModel.version.checks.FAIL as Record<string, string>)[code], `en ${code}`).toBeTruthy();
      expect((tr.vendorPhotoModel.version.checks.FAIL as Record<string, string>)[code], `tr ${code}`).toBeTruthy();
    }
  });

  it('the body has exactly the two documented maps with explicit values', () => {
    expect(acceptBodyOf({ confirmed: ['PARTS_INTERSECT'], compared: ['detail'] })).toEqual({ confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } });
  });

  it('checkIsTeam (the derived TEAM of a row without an action) is the server\'s vendorCheckAction === TEAM', () => {
    // Every builder issue code the package has (a code added there later fails here instead of reading as the vendor's).
    const builder = Object.keys(server.BUILDER_ISSUE_LEVEL);
    expect(builder.length).toBeGreaterThan(10);
    const codes = [
      ...builder, 'PATTERN_SEAM', 'PATTERN_DIRECTION', 'PARTS_INTERSECT', 'PART_FLOATS', 'SIZE_MISMATCH', 'COLOUR_DIFFERS', 'GLB_VALIDATION', 'CHANGED_OUTSIDE_LAYER',
      // Part 8's rows.
      'COUNT_DIFFERS', 'FRAME_END_LOOSE', 'FRAME_UNMEASURED', 'COUNTS_UNCHECKED', 'PARTS_REMOVED',
    ];
    for (const code of codes) {
      for (const layer of ['structure', 'materials', 'file', 'size', 'frame', 'counts']) {
        for (const level of ['FAIL', 'FLAG', 'OK', 'NOT_CHECKED']) {
          for (const reshoot of [false, true]) {
            const row = { code, layer, level, question: code !== 'PATTERN_SEAM', reshoot };
            expect(checkIsTeam(row), JSON.stringify(row)).toBe(server.vendorCheckAction(row) === 'TEAM');
          }
        }
      }
    }
  });

  it('every reason the API can send has its own sentence in tr and en (the model-outcome reasons included)', () => {
    for (const reason of server.VENDOR_RUN_REASONS) {
      expect((en.vendorPhotoModel.run.reason as Record<string, string>)[reason], `en ${reason}`).toBeTruthy();
      expect((tr.vendorPhotoModel.run.reason as Record<string, string>)[reason], `tr ${reason}`).toBeTruthy();
    }
    expect(server.VENDOR_RUN_REASONS).toEqual(expect.arrayContaining([
      'MODEL_APPROVED', 'MODEL_TURNED_DOWN', 'MODEL_NOT_PROCESSED', 'MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE',
    ]));
  });

  it('every check code the API can emit has a vendor sentence in tr and en for each level it can take (OC-00 rule 19)', () => {
    // The codes, read from the sources that write check rows (the API has no runtime list; `CheckCode` is a type): the
    // package's table (`row('CODE'`, and the builder's codes from `BUILDER_ISSUE_LEVEL`), and the API's own rows
    // (`code: 'CODE', layer:` in any photo-model module, `ROUND_CHANGE_CODES`). A code added there and not below fails here.
    const scraped = new Set<string>();
    for (const match of checksTableSource.matchAll(/\brow\('([A-Z][A-Z0-9_]+)'/g)) scraped.add(match[1]!);
    const apiFiles = Object.entries(photoModelSources).filter(([path]) => !path.endsWith('.spec.ts'));
    expect(apiFiles.length).toBeGreaterThan(20);
    for (const [, source] of apiFiles) {
      for (const match of source.matchAll(/\bcode: '([A-Z][A-Z0-9_]+)', layer:/g)) scraped.add(match[1]!);
      const list = /ROUND_CHANGE_CODES = \[([^\]]*)\]/.exec(source)?.[1];
      for (const match of list?.matchAll(/'([A-Z][A-Z0-9_]+)'/g) ?? []) scraped.add(match[1]!);
    }
    expect([...scraped]).toEqual(expect.arrayContaining(['COUNT_DIFFERS', 'COUNTS_UNCHECKED', 'PARTS_REMOVED', 'CHANGED_OUTSIDE_LAYER', 'FRAME_END_LOOSE', 'FRAME_UNMEASURED']));

    const EMITTED = emittedCodes();
    expect([...scraped].filter((code) => !EMITTED[code]), 'a code the API writes that this test (and the page) does not know').toEqual([]);

    // Part 8 review (item 7): a new LEVEL of a known code fails here too. The levels each code is written with, read from the
    // same sources, must be among the levels the map below holds (PARTS_REMOVED as a FLAG without a sentence would fail).
    const writtenLevels = scrapedLevels();
    for (const [code, level] of [['PARTS_REMOVED', 'FLAG'], ['PARTS_REMOVED', 'FAIL'], ['COUNT_DIFFERS', 'FAIL'], ['SWATCH_TOO_SMALL', 'FLAG'], ['FRAME_UNMEASURED', 'NOT_CHECKED'], ['COUNTS_UNCHECKED', 'NOT_CHECKED']] as const) {
      expect(writtenLevels.get(code), `the scraper reads ${code} ${level}`).toContain(level);
    }
    // Review of bee8df2b (m6): the rows the reviewer found unread are read now (a level held in a variable, the frame layer's
    // `unmeasured()`), and a pattern that stops matching in a file cannot go unseen: each file gives at least the pairs it
    // gives today. Raise a floor when a file writes more; lower one only with the file's change in view.
    for (const [code, level] of [['PARTS_INTERSECT', 'FAIL'], ['PART_FLOATS', 'FAIL'], ['SIZE_MISMATCH', 'FLAG'], ['COLOUR_DIFFERS', 'FAIL'], ['COLOUR_DIFFERS', 'FLAG'], ['PATTERN_DIRECTION', 'FAIL']] as const) {
      expect(writtenLevels.get(code), `the scraper reads ${code} ${level}`).toContain(level);
    }
    const pairsByFile = scrapedPairsByFile();
    expect([...(pairsByFile.get('frame-layer.ts') ?? [])], 'frame-layer.ts unmeasured()').toContain('FRAME_UNMEASURED NOT_CHECKED');
    // Counted at 7f612a16 (COUNT_DIFFERS FLAG in frame-layer.ts and among the correctable FLAGs of vendor-projection.ts).
    const FLOOR: Readonly<Record<string, number>> = { 'table.ts': 38, 'frame-layer.ts': 7, 'round-checks.ts': 4, 'round-input.ts': 1, 'vendor-projection.ts': 6 };
    const counted = Object.fromEntries([...pairsByFile].map(([file, pairs]) => [file, pairs.size]));
    for (const [file, floor] of Object.entries(FLOOR)) expect(counted[file] ?? 0, `pairs read from ${file}`).toBeGreaterThanOrEqual(floor);
    const unknownLevels = [...writtenLevels].flatMap(([code, levels]) => [...levels].filter((level) => level !== 'OK' && !EMITTED[code]?.levels.includes(level as Level)).map((level) => `${code} ${level}`));
    expect(unknownLevels, 'a level the API writes for a code that this test (and the page) does not know').toEqual([]);

    expect(missingSentences(EMITTED, { en, tr })).toEqual([]);
    // Part 8's own rows each have their own sentence (not only the layer's name).
    for (const [level, code] of [['FAIL', 'COUNT_DIFFERS'], ['FLAG', 'COUNT_DIFFERS'], ['FAIL', 'FRAME_END_LOOSE'], ['FAIL', 'PARTS_REMOVED'], ['FLAG', 'PARTS_REMOVED'], ['NOT_CHECKED', 'FRAME_UNMEASURED'], ['NOT_CHECKED', 'COUNTS_UNCHECKED']] as const) {
      expect(sentence(en, level, code), `en ${level}.${code}`).toBeTruthy();
      expect(sentence(tr, level, code), `tr ${level}.${code}`).toBeTruthy();
    }
    // The check is not vacuous: a locale without the FLAG's sentence is reported.
    const withoutFlag = structuredClone(en) as typeof en;
    delete (withoutFlag.vendorPhotoModel.version.checks.FLAG as Record<string, string>).PARTS_REMOVED;
    expect(missingSentences(EMITTED, { en: withoutFlag })).toEqual(['en FLAG.PARTS_REMOVED']);
  });

  it('part 8 review: every reason and source the API can send is a word the page knows, with its own sentence in tr and en', () => {
    expect([...PHOTO_MODEL_FRAME_REASONS]).toEqual([...server.VENDOR_FRAME_REASONS]);
    expect([...PHOTO_MODEL_CHECK_SOURCES]).toEqual([...server.VENDOR_CHECK_SOURCES]);
    for (const [name, locale] of [['en', en], ['tr', tr]] as const) {
      const text = textOf(locale);
      const base = sentence(locale, 'NOT_CHECKED', 'FRAME_UNMEASURED');
      const reasons = locale.vendorPhotoModel.version.checks.reason.FRAME_UNMEASURED;
      // Review of bee8df2b (m1): the base (no reason, or one this build does not know) is the "not measured" sentence, without
      // a scan hint; the reasons that know no more than that read it too.
      expect(base).toBe(reasons.OTHER);
      const generic: readonly string[] = ['FRAME_LAYER_FAILED', 'BUDGET', 'PRODUCT_LIMIT', 'NOT_MEASURED'];
      for (const reason of PHOTO_MODEL_FRAME_REASONS) {
        const own = checkRowSentence(text, { code: 'FRAME_UNMEASURED', level: 'NOT_CHECKED', reason });
        expect(own, `${name} ${reason}`).toBeTruthy();
        if (generic.includes(reason)) expect(own, `${name} ${reason}`).toBe(base);
        else expect(own, `${name} ${reason}: its own sentence, not the generic one`).not.toBe(base);
      }
      // Review of bee8df2b (M2): NO_SCAN and SCAN_UNUSABLE each have their own sentence, and only they speak of a scan to come
      // (each its own last sentence); no other reason, and not the base, carries either hint.
      expect(checkRowSentence(text, { code: 'FRAME_UNMEASURED', level: 'NOT_CHECKED', reason: 'NO_SCAN' })).toBe(reasons.NO_SCAN);
      expect(checkRowSentence(text, { code: 'FRAME_UNMEASURED', level: 'NOT_CHECKED', reason: 'SCAN_UNUSABLE' })).toBe(reasons.SCAN_UNUSABLE);
      expect(reasons.NO_SCAN).not.toBe(reasons.SCAN_UNUSABLE);
      const hints = [reasons.NO_SCAN, reasons.SCAN_UNUSABLE].map((own) => own.split('. ').at(-1)!);
      for (const reason of PHOTO_MODEL_FRAME_REASONS) {
        const own = checkRowSentence(text, { code: 'FRAME_UNMEASURED', level: 'NOT_CHECKED', reason })!;
        expect(hints.some((hint) => own.includes(hint)), `${name} ${reason}`).toBe(reason === 'NO_SCAN' || reason === 'SCAN_UNUSABLE');
      }
      expect(hints.some((hint) => base!.includes(hint)), `${name} base`).toBe(false);
      const counts = (sources?: string[]) => checkRowSentence(text, { code: 'COUNT_DIFFERS', level: 'FAIL', sources });
      expect(counts(['STATED'])).toBe((locale.vendorPhotoModel.version.checks.source.COUNT_DIFFERS as Record<string, string>).STATED);
      expect(counts(['SCAN'])).toBe((locale.vendorPhotoModel.version.checks.source.COUNT_DIFFERS as Record<string, string>).SCAN);
      // Both, or none sent: the sentence that is true for either.
      expect(counts(['STATED', 'SCAN'])).toBe(sentence(locale, 'FAIL', 'COUNT_DIFFERS'));
      expect(counts()).toBe(sentence(locale, 'FAIL', 'COUNT_DIFFERS'));
      expect(new Set([counts(['STATED']), counts(['SCAN']), counts()]).size).toBe(3);
      // The FLAG (a scan foot nothing stands on): its own sentence with SCAN, none sent or none known; a STATED it never carries
      // today still reads the stated count's sentence first, never the foot's alone.
      const flag = (sources?: string[]) => checkRowSentence(text, { code: 'COUNT_DIFFERS', level: 'FLAG', sources });
      const stated = (locale.vendorPhotoModel.version.checks.source.COUNT_DIFFERS as Record<string, string>).STATED!;
      for (const sources of [['SCAN'], undefined, []]) expect(flag(sources), `${name} FLAG ${JSON.stringify(sources)}`).toBe(sentence(locale, 'FLAG', 'COUNT_DIFFERS'));
      expect(flag(['STATED'])).toBe(stated);
      expect(flag(['STATED', 'SCAN'])).toBe(`${stated} ${sentence(locale, 'FLAG', 'COUNT_DIFFERS')}`);
      expect(sentence(locale, 'FLAG', 'COUNT_DIFFERS')).not.toBe(counts(['SCAN']));
      const parts = (level: string, sources?: string[]) => checkRowSentence(text, { code: 'PARTS_REMOVED', level, sources });
      expect(parts('FAIL', ['PARTS'])).toBe(sentence(locale, 'FAIL', 'PARTS_REMOVED'));
      expect(parts('FAIL', ['FRAME_BARS'])).toBe(locale.vendorPhotoModel.version.checks.source.PARTS_REMOVED.FRAME_BARS);
      expect(parts('FAIL', ['PARTS', 'FRAME_BARS'])).toBe(`${sentence(locale, 'FAIL', 'PARTS_REMOVED')} ${locale.vendorPhotoModel.version.checks.source.PARTS_REMOVED.FRAME_BARS}`);
      expect(parts('FAIL', ['PARTS', 'FRAME_BARS_DRAFTED'])).toBe(`${sentence(locale, 'FAIL', 'PARTS_REMOVED')} ${sentence(locale, 'FLAG', 'PARTS_REMOVED')}`);
      expect(parts('FLAG', ['FRAME_BARS_DRAFTED'])).toBe(sentence(locale, 'FLAG', 'PARTS_REMOVED'));
      expect(parts('FLAG')).toBe(sentence(locale, 'FLAG', 'PARTS_REMOVED'));
      expect(parts('FAIL')).toBe(sentence(locale, 'FAIL', 'PARTS_REMOVED'));
      // Review of bee8df2b (m2): sources sent, none known: the neutral line at either level, not "a part is missing".
      expect(parts('FAIL', [])).toBe(locale.vendorPhotoModel.version.checks.source.PARTS_REMOVED.UNKNOWN);
      expect(parts('FLAG', [])).toBe(locale.vendorPhotoModel.version.checks.source.PARTS_REMOVED.UNKNOWN);
      expect(parts('FAIL', [])).not.toBe(sentence(locale, 'FAIL', 'PARTS_REMOVED'));
      expect(textOf(locale)('version.ranAsParts')).toBeTruthy();
      expect(textOf(locale)('history.ranAsPartsFailed')).toBeTruthy();
    }
  });

  it('part 8 review: rows with real details through the server\'s projection and the page\'s parser read the sentence of what they found', () => {
    const rows = [
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, detail: { count: 1, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 4 }, { key: 'LEGS', source: 'VENDOR', stated: 3, built: 4 }] } },
      { code: 'PARTS_REMOVED', layer: 'structure', level: 'FLAG', question: false, reshoot: false, detail: { count: 0, parts: [], frameBars: { before: 9, after: 7, drafted: true } } },
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, detail: { outcome: 'UNMEASURED', frameLayer: 'FEET_UNMATCHED' } },
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'OK', question: false, reshoot: false, detail: { count: 0, counted: [] } },
    ];
    const projected = server.vendorChecksOf(rows);
    expect(projected.map((row) => [row.reason, row.sources])).toEqual([[undefined, ['STATED']], [undefined, ['FRAME_BARS_DRAFTED']], ['FEET_UNMATCHED', undefined], [undefined, undefined]]);
    // The PARTS_REMOVED FLAG is the vendor's to correct (CORRECTABLE_FLAGS).
    expect(projected[1]!.action).toBe('CORRECT');
    const version = photoModelOf({ run: { id: 'r', status: 'READY', questions: [], rounds: [], versions: [{ id: V1, n: 1, origin: 'FIRST', checks: projected, renders: [], glbPath: null }] } }).run!.versions[0]!;
    const text = textOf(en);
    const checks = en.vendorPhotoModel.version.checks;
    expect(version.checks.map((row) => checkRowSentence(text, row))).toEqual([checks.source.COUNT_DIFFERS.STATED, checks.FLAG.PARTS_REMOVED, checks.reason.FRAME_UNMEASURED.FEET_UNMATCHED, null]);
  });

  it('second review of part 8: a COUNT_DIFFERS FLAG (a scan foot nothing stands on) through the server: SCAN, correctable, its own sentence, not a line to confirm', () => {
    // As `withFrameRows` writes it: the stated count holds (or none was stated), one foot is missed.
    const rows = [
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FLAG', question: false, reshoot: false, detail: { count: 1, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 3, missed: ['F2'] }, { key: 'LEGS', source: 'VENDOR', stated: 4, built: 4 }] } },
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FLAG', question: false, reshoot: false, detail: { count: 1, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 3, missed: ['F2'] }] } },
      // A stated mismatch is a FAIL, with the missed foot too when there is one.
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, detail: { count: 2, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 3, missed: ['F2'] }, { key: 'LEGS', source: 'VENDOR', stated: 3, built: 2 }] } },
    ];
    const projected = server.vendorChecksOf(rows);
    expect(projected.map((row) => [row.level, row.action, row.sources])).toEqual([['FLAG', 'CORRECT', ['SCAN']], ['FLAG', 'CORRECT', ['SCAN']], ['FAIL', 'CORRECT', ['STATED', 'SCAN']]]);
    const run = photoModelOf({ run: { id: 'r', status: 'READY', questions: [], rounds: [], versions: [{ id: V1, n: 1, origin: 'FIRST', checks: projected, uncheckedLayers: [], renders: [], glbPath: null }] } }).run!;
    const checks = en.vendorPhotoModel.version.checks;
    expect(run.versions[0]!.checks.map((row) => checkRowSentence(textOf(en), row))).toEqual([checks.FLAG.COUNT_DIFFERS, checks.FLAG.COUNT_DIFFERS, checks.FAIL.COUNT_DIFFERS]);
    // Only the FAIL is a line of the accept step, on both sides.
    expect(acceptRequirementsOf(run, run.versions[0]!).confirm.map((entry) => entry.code)).toEqual(['COUNT_DIFFERS']);
    expect(server.acceptRequirements(rows.slice(0, 2), V1, []).fails).toEqual([]);
  });

  it('part 8 review: the parser keeps reason, sources and ranAs only as closed words on the rows that carry them', () => {
    const row = (extra: Record<string, unknown>) => ({ code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, ...extra });
    const run = photoModelOf({
      run: {
        id: 'r', status: 'READY', questions: [], rounds: [],
        versions: [
          { id: V1, n: 3, origin: 'CORRECTION', layer: 'FRAME', ranAs: 'PARTS', renders: [], glbPath: null, checks: [
            row({ sources: ['SCAN', 'WHAT'] }),
            row({ sources: ['WHAT'] }),
            row({ sources: 'SCAN' }),
            row({ level: 'OK', sources: ['SCAN'] }),
            row({ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', reason: 'NO_SCAN', sources: ['SCAN'] }),
            row({ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', reason: 'SOMETHING_NEW' }),
            row({ code: 'FRAME_UNMEASURED', layer: 'frame', level: 'OK', reason: 'NO_SCAN' }),
          ] },
          { id: '66666666-6666-4666-8666-666666666666', n: 2, origin: 'CORRECTION', layer: 'FRAME', ranAs: 'SURFACE', renders: [], glbPath: null, checks: [] },
          { id: '77777777-7777-4777-8777-777777777777', n: 1, origin: 'FIRST', layer: null, ranAs: 'PARTS', renders: [], glbPath: null, checks: [] },
        ],
      },
    }).run!;
    expect(run.versions.map((version) => version.ranAs)).toEqual(['PARTS', undefined, undefined]);
    // A list sent with no known word is an empty list (review of bee8df2b, m2); a value that is not a list is absent.
    expect(run.versions[0]!.checks.map((check) => [check.reason, check.sources])).toEqual([
      [undefined, ['SCAN']], [undefined, []], [undefined, undefined], [undefined, undefined],
      ['NO_SCAN', undefined], [undefined, undefined], [undefined, undefined],
    ]);
  });

  it('review of bee8df2b: a round of layer FRAME keeps its ranAs as a closed word; any other round, word or value has none', () => {
    let next = 0;
    const round = (extra: Record<string, unknown>) => ({ id: `round-${(next += 1)}`, origin: 'CORRECTION', layer: 'FRAME', baseVersionId: V1, createdAt: null, state: 'DONE', versionId: null, versionN: null, points: [], answers: [], ...extra });
    const rounds = photoModelOf({
      run: {
        id: 'r', status: 'READY', questions: [], versions: [],
        rounds: [round({ ranAs: 'PARTS' }), round({ ranAs: 'FRAME' }), round({ ranAs: null }), round({ ranAs: 'SURFACE' }), round({ layer: 'PARTS', ranAs: 'PARTS' }), round({})],
      },
    }).run!.rounds;
    expect(rounds.map((entry) => entry.ranAs)).toEqual(['PARTS', 'FRAME', undefined, undefined, undefined, undefined]);
  });

  it('part 8 review: the admin card reads a row\'s reason and sources from its raw detail exactly as the vendor projection does', () => {
    // Every stored word the projection maps, read from its own source, and words it does not know.
    const projection = Object.entries(photoModelSources).find(([path]) => path.endsWith('/vendor-projection.ts'))![1];
    const map = /const FRAME_REASON[^=]*= \{([^}]*)\}/.exec(projection)?.[1] ?? '';
    const stored = [...map.matchAll(/\b([A-Z][A-Z0-9_]+):/g)].map((match) => match[1]!);
    expect(stored.length).toBeGreaterThan(10);
    const details: unknown[] = [
      null, 'NO_SCAN', {}, { reason: 'NOT_RUN' }, { frameLayer: 42, reason: 'FEW_FEET' }, { frameLayer: 'UNKNOWN_WORD' },
      ...stored.flatMap((word) => [{ frameLayer: word }, { reason: word }]),
    ];
    // Review of bee8df2b (m7): a name of Object.prototype is not a stored word, on either side. The API reads its table as an
    // own property (`ownEntryOf`, since 7f612a16; against vendor-projection.ts at bee8df2b, whose
    // `FRAME_REASON[value] || …` answers the function, this comparison FAILS until that fix lands).
    const prototypeNames = ['toString', '__proto__', 'constructor', 'hasOwnProperty', 'valueOf'];
    details.push(...prototypeNames.flatMap((word) => [{ frameLayer: word }, { reason: word }]));
    for (const detail of details) expect(adminFrameReasonOf(detail), JSON.stringify(detail)).toBe(server.vendorFrameReasonOf(detail));
    for (const word of prototypeNames) expect(adminFrameReasonOf({ frameLayer: word }), word).toBe('NOT_MEASURED');
    const sourceDetails: unknown[] = [
      null, {}, { count: 2 }, { count: 0, frameBars: { before: 5, after: 4 } }, { count: 1, frameBars: { drafted: true } }, { frameBars: 'x' },
      { counted: [{ source: 'VENDOR', stated: 4, built: 4 }, { source: 'SCAN', scanFeet: 4, built: 3 }] },
      { counted: [{ source: 'SCAN', scanFeet: 4, built: 5 }, { source: 'VENDOR', stated: 3, built: 4 }, 'x', null] },
      { counted: [{ source: 'SCAN', scanFeet: '4', built: 3 }, { source: 'VENDOR', stated: '3', built: 4 }] }, { counted: 'x' },
    ];
    for (const code of ['COUNT_DIFFERS', 'PARTS_REMOVED', 'SIZE_MISMATCH']) {
      for (const detail of sourceDetails) expect(adminCheckSourcesOf(code, detail), `${code} ${JSON.stringify(detail)}`).toEqual(server.vendorCheckSourcesOf(code, detail));
    }
  });

  it('review of bee8df2b: the admin card reads the reason, sources and ranAs the API sends before its own reading of the detail', () => {
    const scanDetail = { count: 1, counted: [{ key: 'LEGS', source: 'SCAN', scanFeet: 4, built: 3 }] };
    const checks = [
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', reason: 'NO_SCAN', detail: { frameLayer: 'FEW_FEET' } },
      { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', detail: { frameLayer: 'FEW_FEET' } },
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', sources: ['STATED'], detail: scanDetail },
      { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', detail: scanDetail },
      { code: 'PARTS_REMOVED', layer: 'structure', level: 'FAIL', sources: ['A_NEW_WORD'], detail: { count: 2 } },
    ];
    const block = adminPhotoModelOf({
      run: {}, acceptedVersion: { id: V1, n: 2, layer: 'FRAME', ranAs: 'PARTS', checks },
      versions: [{ id: V1, n: 2, layer: 'FRAME', ranAs: 'PARTS' }, { id: '66666666-6666-4666-8666-666666666666', n: 1, layer: null, ranAs: 'PARTS' }],
      rounds: [{ id: 'r', origin: 'CORRECTION', layer: 'FRAME', ranAs: 'PARTS', state: 'DONE', points: [], answers: [] }],
    }, V1)!;
    expect(block.accepted.checks.map((row) => [row.reason, row.sources])).toEqual([
      ['NO_SCAN', undefined], ['SCAN_UNUSABLE', undefined], [undefined, ['STATED']], [undefined, ['SCAN']], [undefined, []],
    ]);
    expect([block.accepted.ranAs, ...block.versions.map((version) => version.ranAs)]).toEqual(['PARTS', 'PARTS', undefined]);
    expect(block.rounds.map((round) => round.ranAs)).toEqual(['PARTS']);
  });

  it('OC-00 rule 23 (a): every reason the server derives for a turned-down model is a reason of the list, with its own sentence, and the page reads it as a model outcome', () => {
    const derived = [server.turnedDownReasonOf('TEAM'), server.turnedDownReasonOf('CHECKS'), server.turnedDownReasonOf('CONSENT_GONE'), server.turnedDownReasonOf(null)];
    expect(derived).toEqual(['MODEL_TURNED_DOWN_BY_TEAM', 'MODEL_TURNED_DOWN_BY_CHECKS', 'MODEL_TURNED_DOWN_CONSENT_GONE', 'MODEL_TURNED_DOWN']);
    for (const reason of derived) {
      expect(server.VENDOR_RUN_REASONS).toContain(reason);
      expect(MODEL_OUTCOME_REASONS).toContain(reason);
      expect((en.vendorPhotoModel.run.reason as Record<string, string>)[reason], `en ${reason}`).toBeTruthy();
      expect((tr.vendorPhotoModel.run.reason as Record<string, string>)[reason], `tr ${reason}`).toBeTruthy();
    }
  });
});

// ── The code-coverage map (OC-00 rule 19) and its readers ────────────────────────────────────────────────────────────

type Level = 'FAIL' | 'FLAG' | 'NOT_CHECKED';
type Emitted = Record<string, { layer: string; levels: Level[]; question?: boolean; reshoot?: boolean }>;
type Locale = typeof en | typeof tr;

/** A locale as the page's text function (no interpolation is needed for the sentences read here). */
function textOf(locale: Locale): PhotoModelText {
  return (key: string) => {
    let node: unknown = locale.vendorPhotoModel;
    for (const part of key.split('.')) node = node !== null && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined;
    return typeof node === 'string' ? node : null;
  };
}
function sentence(locale: Locale, level: string, code: string): string | undefined {
  return (locale.vendorPhotoModel.version.checks as unknown as Record<string, Record<string, string> | undefined>)[level]?.[code];
}

/**
 * The levels each code is written with, read from the sources that write check rows (never run): the package's `row('CODE',
 * 'layer', <level>`, the API's `row('CODE', <level>` (round checks), its row literals (`code: 'CODE', layer: …, level: <level>`),
 * a row a frame-layer rule rewrites (`if (row.code === 'CODE') { … level: <level> … }`), and the projection's correctable FLAGs.
 * Every quoted level word of the level's expression counts.
 */
function scrapedLevels(): Map<string, Set<string>> {
  const levels = new Map<string, Set<string>>();
  for (const pairs of scrapedPairsByFile().values()) {
    for (const pair of pairs) {
      const [code, level] = pair.split(' ') as [string, string];
      if (!levels.has(code)) levels.set(code, new Set());
      levels.get(code)!.add(level);
    }
  }
  return levels;
}

/** The text of the arrow function `const <name> = (…) => { … }` in `source` (its braces matched), or '' when there is none. */
function arrowBody(source: string, name: string): string {
  const start = new RegExp(`\\bconst ${name} = \\([^)]*\\)[^=]*=> \\{`).exec(source);
  if (!start) return '';
  let depth = 0;
  for (let index = start.index + start[0].length - 1; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}' && (depth -= 1) === 0) return source.slice(start.index, index + 1);
  }
  return '';
}

/**
 * The (code, level) pairs each source writes, as `CODE LEVEL`, by file (the package's table under `table.ts`). Review of
 * bee8df2b (m6), what is read beyond the literals:
 *  - a level held in a variable (`row('CODE', 'layer', level, …`): the calibrated finding (`const { level } = finding('CODE'`,
 *    whose helper must read `on ? 'FAIL' : 'FLAG'`) is the level `CHECK_CALIBRATED` gives that code today; any other variable,
 *    the quoted levels of its `const <name> … = …;` before the row (COLOUR_DIFFERS, PATTERN_DIRECTION).
 *  - a frame-layer rule that rewrites a row through a helper (`row.code === 'CODE') return helper(row)`): the levels the helper
 *    writes (`unmeasured()`).
 * What still rests on the hand-written map (`emittedCodes`): the builder's codes (`row(code, 'structure',
 * BUILDER_ISSUE_LEVEL[code]`, read from that table at run time), the GLB validator's codes (`row(code, 'file', 'FAIL'`: the
 * validator's own list, which no source here names; every one is a TEAM FAIL), the layer and the question/reshoot flags of each
 * code, the SILENT_FLAGS, and any row a source writes in a shape none of these patterns reads (the floor of pairs per file
 * below catches a pattern that stops matching, not a new shape).
 */
function scrapedPairsByFile(): Map<string, Set<string>> {
  const byFile = new Map<string, Set<string>>();
  const add = (file: string, code: string, expression: string) => {
    if (!byFile.has(file)) byFile.set(file, new Set());
    for (const match of expression.matchAll(/'(FAIL|FLAG|OK|NOT_CHECKED)'/g)) byFile.get(file)!.add(`${code} ${match[1]!}`);
  };
  const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
  /** The levels a variable `name` holds at `index` of `source`, as an expression of quoted levels. */
  const variable = (source: string, index: number, code: string, name: string): string => {
    const before = source.slice(Math.max(0, index - 400), index);
    if (new RegExp(`\\bconst \\{ ${name}\\b[^}]*\\} = finding\\('${code}'`).test(before)) {
      // `finding` is `on ? 'FAIL' : 'FLAG'` with `on` the code's calibration switch (`CHECK_CALIBRATED`, no override in the API).
      expect(arrowBody(source, 'finding'), 'table.ts finding() reads FAIL when calibrated, else FLAG').toMatch(/on \? 'FAIL' : 'FLAG'/);
      return server.CHECK_CALIBRATED[code] === true ? "'FAIL'" : "'FLAG'";
    }
    const declarations = [...before.matchAll(new RegExp(`\\bconst ${name}\\b[^=]*=([^;]*);`, 'g'))];
    return declarations.at(-1)?.[1] ?? '';
  };
  const literalRows = (file: string, source: string, pattern: RegExp) => {
    for (const match of source.matchAll(pattern)) {
      const expression = match[2]!.trim();
      add(file, match[1]!, IDENTIFIER.test(expression) ? variable(source, match.index!, match[1]!, expression) : expression);
    }
  };
  literalRows('table.ts', checksTableSource, /\brow\('([A-Z][A-Z0-9_]+)', '[a-z]+', ([^,]*),/g);
  for (const [path, source] of Object.entries(photoModelSources)) {
    const file = path.slice(path.indexOf('/photo-model/') + '/photo-model/'.length);
    if (!byFile.has(file)) byFile.set(file, new Set());
    literalRows(file, source, /\brow\('([A-Z][A-Z0-9_]+)', ([^,]*),/g);
    literalRows(file, source, /\bcode: '([A-Z][A-Z0-9_]+)', layer: [^,]+, level: ([^,]*),/g);
    for (const match of source.matchAll(/\brow\.code === '([A-Z][A-Z0-9_]+)'\) (?:\{|return)/g)) {
      const rest = source.slice(match.index! + match[0].length);
      const end = Math.min(...[rest.search(/\brow\.code === /), rest.indexOf('return row;')].filter((index) => index >= 0), rest.length);
      const rule = rest.slice(0, end);
      for (const level of rule.matchAll(/\blevel: ([^,}]*)/g)) add(file, match[1]!, level[1]!);
      // A rule that hands the row to a helper (`return unmeasured(row)`): the levels the helper writes.
      const helper = /^\s*([a-z][A-Za-z0-9]*)\(row\)/.exec(rule)?.[1];
      if (helper) for (const level of arrowBody(source, helper).matchAll(/\blevel: ([^,}]*)/g)) add(file, match[1]!, level[1]!);
    }
    const correctable = /const CORRECTABLE_FLAGS[^=]*= \[([^\]]*)\]/.exec(source)?.[1];
    for (const code of correctable?.matchAll(/'([A-Z][A-Z0-9_]+)'/g) ?? []) add(file, code[1]!, "'FLAG'");
  }
  return byFile;
}

/** What each code can be, as the table and the API write it (OK says nothing on the page and is left out). */
function emittedCodes(): Emitted {
  // A finding of a check that `CHECK_CALIBRATED` still holds back is a FLAG; once calibrated, a FAIL (`table.ts` `finding`).
  const finding = (code: string): Level[] => (server.CHECK_CALIBRATED[code] === true ? ['FAIL'] : ['FAIL', 'FLAG']);
  const EMITTED: Emitted = {
      SIZE_UNCHECKED: { layer: 'size', levels: ['NOT_CHECKED'] },
      SIZE_MISMATCH: { layer: 'size', levels: finding('SIZE_MISMATCH'), question: true },
      BUILDER: { layer: 'structure', levels: [] },
      PARTS_INTERSECT: { layer: 'structure', levels: [...finding('PARTS_INTERSECT'), 'NOT_CHECKED'], question: true },
      PART_FLOATS: { layer: 'structure', levels: [...finding('PART_FLOATS'), 'NOT_CHECKED'], question: true },
      FRAME_END_LOOSE: { layer: 'frame', levels: ['FAIL', 'NOT_CHECKED'], question: true },
      FRAME_UNMEASURED: { layer: 'frame', levels: ['NOT_CHECKED'] },
      DETAIL_UNCHECKED: { layer: 'detail', levels: ['NOT_CHECKED'] },
      COLOUR_DIFFERS: { layer: 'materials', levels: ['FAIL', 'FLAG', 'NOT_CHECKED'] },
      SWATCH_USED: { layer: 'materials', levels: [] },
      SWATCH_OFF: { layer: 'materials', levels: ['NOT_CHECKED'] },
      SWATCH_TOO_SMALL: { layer: 'materials', levels: ['FLAG'], reshoot: true },
      SWATCH_NO_PHOTO: { layer: 'materials', levels: ['FLAG'] },
      SWATCH_ON_REFLECTIVE: { layer: 'materials', levels: ['FLAG'] },
      PATTERN_DIRECTION: { layer: 'materials', levels: ['FAIL', 'FLAG', 'NOT_CHECKED'], question: true },
      PATTERN_SCALE: { layer: 'materials', levels: ['FLAG', 'NOT_CHECKED'], question: true },
      PATTERN_SEAM: { layer: 'materials', levels: ['FAIL', 'NOT_CHECKED'] },
      // A validator's code is written as its own FAIL row of the file layer (always TEAM, below).
      GLB_VALIDATION: { layer: 'file', levels: ['NOT_CHECKED'] },
      SLOT_MISSING: { layer: 'photos', levels: ['FLAG'], reshoot: true },
      // Part 8 review (M2): a FLAG too, when the frame measured from the scan has fewer pieces than the drafted one.
      PARTS_REMOVED: { layer: 'structure', levels: ['FAIL', 'FLAG'] },
      CHANGED_OUTSIDE_LAYER: { layer: 'structure', levels: ['FAIL'] },
      COUNTS_UNCHECKED: { layer: 'counts', levels: ['NOT_CHECKED'] },
      // Second review of part 8: a FLAG when a scan foot has nothing on it and the stated count (if any) holds.
      COUNT_DIFFERS: { layer: 'counts', levels: ['FAIL', 'FLAG'] },
  };
  for (const [code, level] of Object.entries(server.BUILDER_ISSUE_LEVEL)) {
    if (level === 'FAIL' || level === 'FLAG') EMITTED[code] ??= { layer: 'structure', levels: [level] };
  }
  return EMITTED;
}

/** The sentences the map asks for that a locale does not have (`<locale> <level>.<code>`, or a layer's name). */
function missingSentences(emitted: Emitted, locales: Partial<Record<'en' | 'tr', Locale>>): string[] {
  // FLAGs that need nothing of the vendor and say nothing on the page by design: the builder repaired the model itself
  // (a part written twice is built once; a photo on a reflective material, a swatch on one, is left off).
  const SILENT_FLAGS = ['DUPLICATE_PART', 'PHOTO_ON_REFLECTIVE', 'SWATCH_ON_REFLECTIVE'];
  const layerName = (locale: Locale, layer: string) => (locale.vendorPhotoModel.version.layer as Record<string, string>)[layer];
  const missing: string[] = [];
  for (const [code, { layer, levels, question = false, reshoot = false }] of Object.entries(emitted)) {
    for (const [name, locale] of Object.entries(locales)) {
      if (!layerName(locale, layer)) missing.push(`${name} version.layer.${layer}`);
      for (const level of levels) {
        const own = sentence(locale, level, code);
        // A FAIL that is our own code's fault (TEAM) reads "our team looks at it"; every other FAIL is the vendor's and has its sentence.
        if (level === 'FAIL' && !own && server.vendorCheckAction({ code, layer, level, question, reshoot }) !== 'TEAM') missing.push(`${name} FAIL.${code}`);
        if (level === 'FLAG' && !own && !SILENT_FLAGS.includes(code)) missing.push(`${name} FLAG.${code}`);
        // A NOT_CHECKED row is named at least by its layer among what nothing checked.
        if (level === 'NOT_CHECKED' && !own && !layerName(locale, layer)) missing.push(`${name} NOT_CHECKED.${code}`);
      }
    }
  }
  return missing;
}
