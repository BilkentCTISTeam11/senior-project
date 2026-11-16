import { describe, expect, it } from 'vitest';
import { frameProfileGeometry, validateFrameProfile, validateCeilingAreas } from '@keyif/scene-engine';
import type { CeilingFrame, FrameStep, Vec2 } from '@keyif/scene-schema';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { frameRowFromFrame, listDraftFromRoom, parseFrameRow, parseLists, toWire, wireShapes, type FrameRow } from './areaListDraft';
import { frameProfileEnabled, frameProfileLocked } from './areaListGate';
import { DEFAULT_DOUBLE, DEFAULT_SALON, fieldsFromProfile, frameIssueKey, profileFromFields, switchSection } from './frameProfileDraft';

const step = (run: number, drop: number): FrameStep => ({ run, drop });
const frameOf = (profile: FrameStep[]): CeilingFrame => ({ width: profile.reduce((s, e) => s + e.run, 0), elevation: Math.max(...profile.map((e) => e.drop)), profile });
const SALON = [step(0.4, 0.2), step(0.3, 0.2)];
const DOUBLE = [step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)];
const floor: Vec2[] = [[0, 0], [6, 0], [6, 5], [0, 5]];

describe('option <-> profile round trip (LV-8d, 8d-1c)', () => {
  it('a stored salon, double tray and custom profile open as their option with whole-cm texts', () => {
    expect(fieldsFromProfile(SALON)).toMatchObject({ section: 'SALON', salon: ['40', '30', '20'] });
    expect(fieldsFromProfile(DOUBLE)).toMatchObject({ section: 'DOUBLE', double: ['30', '25', '30', '12'] });
    const custom = [step(0.3, 0.2), step(0.3, 0.3), step(0.3, 0.3)];
    expect(fieldsFromProfile(custom).section).toBe('CUSTOM');
    expect(fieldsFromProfile(custom).steps).toEqual([{ run: '30', drop: '20' }, { run: '30', drop: '30' }, { run: '30', drop: '30' }]);
  });

  it('a profile that is almost a pattern but not quite opens as Özel (salon with a different second drop, double tray with a run on the riser)', () => {
    expect(fieldsFromProfile([step(0.4, 0.2), step(0.3, 0.25)]).section).toBe('CUSTOM');
    expect(fieldsFromProfile([step(0.1, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)]).section).toBe('CUSTOM');
    expect(fieldsFromProfile([step(0, 0.2), step(0.3, 0.2)]).section).toBe('CUSTOM'); // the tray [{0,D},{W,D}] is Özel (or Düz çerçeve), not the salon
    expect(fieldsFromProfile([step(0.4, 0.2)]).section).toBe('CUSTOM');
  });

  it('each option parses back to the stored profile and an untouched row returns the stored object itself', () => {
    for (const profile of [SALON, DOUBLE, [step(0.3, 0.2), step(0.3, 0.3), step(0.3, 0.3)]]) {
      const stored = frameOf(profile);
      const row = frameRowFromFrame(stored);
      expect(parseFrameRow(row)).toBe(stored);
    }
  });

  it('an edited option returns a new profile frame with the derived width and elevation', () => {
    const row = frameRowFromFrame(frameOf(SALON));
    const edited = parseFrameRow({ ...row, salon: ['50', '30', '25'] }) as CeilingFrame;
    expect(edited.profile).toEqual([step(0.5, 0.25), step(0.3, 0.25)]);
    expect(edited).toMatchObject({ width: 0.8, elevation: 0.25 });
    expect(edited).not.toHaveProperty('transition');
    const double = parseFrameRow({ ...frameRowFromFrame(frameOf(DOUBLE)), double: ['30', '25', '40', '12'] }) as CeilingFrame;
    expect(double.profile).toEqual([step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.4, 0.12)]);
    expect(double).toMatchObject({ width: 0.7, elevation: 0.25 });
  });

  it('a cm-rounded row over a millimetre profile is untouched (stored object back)', () => {
    const stored = frameOf([step(0.404, 0.2), step(0.304, 0.2)]);
    expect(parseFrameRow(frameRowFromFrame(stored))).toBe(stored);
  });

  it('numbers: an empty, negative or non-number text is the numbers error', () => {
    const row = frameRowFromFrame(frameOf(SALON));
    for (const bad of ['', ' ', '-5', 'x']) expect(parseFrameRow({ ...row, salon: [bad, '30', '20'] })).toBe('numbers');
    expect(parseFrameRow({ ...row, section: 'CUSTOM', steps: [{ run: '30', drop: '' }] })).toBe('numbers');
  });

  it('a plain frame row is exactly as before (no profile keys on the row, the stored object back when untouched)', () => {
    const stored: CeilingFrame = { width: 0.4, elevation: 0.2 };
    const row = frameRowFromFrame(stored);
    expect(Object.keys(row).sort()).toEqual(['elevation', 'stored', 'transition', 'width']);
    expect(parseFrameRow(row)).toBe(stored);
    expect(parseFrameRow({ ...row, width: '50' })).toEqual({ width: 0.5, elevation: 0.2 });
  });
});

describe('switching the option', () => {
  const plain: FrameRow = { width: '30', elevation: '15', transition: { kind: 'NONE', runCm: '', storedRun: null } };
  it('uses the defaults (cm): salon 13/64/12 (the owner tape) and 30/25/30/12', () => {
    expect(switchSection(plain, 'SALON').salon).toEqual(DEFAULT_SALON);
    expect(DEFAULT_SALON).toEqual(['13', '64', '12']);
    expect(switchSection(plain, 'DOUBLE').double).toEqual(DEFAULT_DOUBLE);
    expect(DEFAULT_DOUBLE).toEqual(['30', '25', '30', '12']);
    expect(profileFromFields({ section: 'SALON', salon: DEFAULT_SALON })).toEqual([step(0.13, 0.12), step(0.64, 0.12)]);
    expect(profileFromFields({ section: 'DOUBLE', double: DEFAULT_DOUBLE })).toEqual(DOUBLE);
  });
  it('Özel starts from what the row shows: the plain tray, the salon, the double tray', () => {
    expect(switchSection(plain, 'CUSTOM').steps).toEqual([{ run: '0', drop: '15' }, { run: '30', drop: '15' }]);
    const salonRow: FrameRow = { ...plain, ...switchSection(plain, 'SALON') };
    expect(switchSection(salonRow, 'CUSTOM').steps).toEqual([{ run: '13', drop: '12' }, { run: '64', drop: '12' }]);
    const doubleRow: FrameRow = { ...plain, ...switchSection(plain, 'DOUBLE') };
    expect(switchSection(doubleRow, 'CUSTOM').steps).toHaveLength(4);
  });
  it('keeps what an option already had when coming back to it', () => {
    const salonRow: FrameRow = { ...plain, ...switchSection(plain, 'SALON'), salon: ['55', '30', '20'] };
    const away: FrameRow = { ...salonRow, ...switchSection(salonRow, 'PLAIN') };
    expect(switchSection(away, 'SALON').salon).toEqual(['55', '30', '20']);
  });
});

describe('the wire', () => {
  const draft = (frame: CeilingFrame | undefined) => listDraftFromRoom({ raisedAreas: [], ceilingAreas: [], ceilingFrame: frame });
  it('a profile frame is sent with its profile and the transition key; back to a plain frame over a stored profile sends profile: null', () => {
    const stored = frameOf(SALON);
    const parsed = parseLists(draft(stored), floor);
    expect(parsed.frame).toBe(stored);
    expect(toWire(parsed, true, true).ceilingFrame).toEqual({ ...stored, transition: null });
    const plainDraft = draft(stored);
    plainDraft.frame = { ...plainDraft.frame!, ...switchSection(plainDraft.frame!, 'PLAIN') };
    const plain = parseLists(plainDraft, floor);
    expect(toWire(plain, true, true).ceilingFrame).toEqual({ width: 0.7, elevation: 0.2, transition: null, profile: null });
    // no stored profile: no profile key at all (today's payload)
    expect(toWire(plain, true, false).ceilingFrame).toEqual({ width: 0.7, elevation: 0.2, transition: null });
    expect(toWire(plain, true).ceilingFrame).not.toHaveProperty('profile');
  });
  it('shapes is 4 only when the editor is on and the stored or the saved frame has a profile', () => {
    const profile = frameOf(SALON);
    const plainFrame: CeilingFrame = { width: 0.4, elevation: 0.2 };
    expect(wireShapes(2, true, undefined, profile)).toBe(4);
    expect(wireShapes(3, true, profile, plainFrame)).toBe(4); // clearing a stored profile
    expect(wireShapes(3, true, plainFrame, plainFrame)).toBe(3);
    expect(wireShapes(2, true, undefined, undefined)).toBe(2);
    expect(wireShapes(2, false, profile, profile)).toBe(2);
  });
});

describe('the gates', () => {
  it('the flag is default off and read from VITE_FRAME_PROFILE', () => {
    expect(frameProfileEnabled('')).toBe(false);
    expect(frameProfileEnabled(undefined)).toBe(false);
    expect(frameProfileEnabled('1')).toBe(true);
  });
  it('a stored profile is locked unless the editor is on', () => {
    expect(frameProfileLocked({ ceilingFrame: frameOf(SALON) }, false)).toBe(true);
    expect(frameProfileLocked({ ceilingFrame: frameOf(SALON) }, true)).toBe(false);
    expect(frameProfileLocked({ ceilingFrame: {} }, false)).toBe(false);
    expect(frameProfileLocked(null, false)).toBe(false);
  });
});

/** The keys under editor.ceilingFrame of a locale, as dotted paths. */
const paths = (value: unknown, prefix = ''): string[] =>
  typeof value === 'object' && value !== null ? Object.entries(value).flatMap(([k, v]) => paths(v, `${prefix}${k}.`)) : [prefix.slice(0, -1)];
const get = (root: unknown, key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], root);

describe('i18n: a plain text per engine reason, TR and EN', () => {
  const profileCases: [string, FrameStep[]][] = [
    ['EMPTY', []],
    ['TOO_MANY', Array.from({ length: 9 }, (_, i) => step(0.1, 0.1 * ((i % 2) + 1)))],
    ['RUN_RANGE', [step(0.01, 0.2), step(0.3, 0.2)]],
    ['NO_WIDTH', [step(0, 0.2)]],
    ['NO_DROP', [step(0.3, 0.01)]],
    ['DOUBLE_RISER', [step(0, 0.2), step(0, 0.4), step(0.3, 0.4)]],
    ['ZERO_RISER', [step(0, 0.2), step(0.3, 0.2), step(0, 0.21), step(0.3, 0.21)]],
    ['TRAILING_RISER', [step(0.3, 0.2), step(0, 0.4)]],
    ['FLAT_AT_CEILING', [step(0.3, 0), step(0.3, 0.2)]],
    ['SLOPE_ANGLE', [step(1, 0.05), step(0.3, 0.05)]],
  ];
  it.each(profileCases)('%s', (reason, profile) => {
    expect(validateFrameProfile(frameOf(profile))?.reason).toBe(reason);
    const key = frameIssueKey({ code: 'CEILING_FRAME_PROFILE_INVALID', reason });
    for (const locale of [tr, en]) expect(typeof get(locale, key), key).toBe('string');
    expect(get(tr, key)).not.toBe(get(en, key));
  });

  it('WITH_TRANSITION has its text too', () => {
    expect(validateFrameProfile({ ...frameOf(SALON), transition: { kind: 'FULL' } })?.reason).toBe('WITH_TRANSITION');
    const key = frameIssueKey({ code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'WITH_TRANSITION' });
    for (const locale of [tr, en]) expect(typeof get(locale, key)).toBe('string');
  });

  it('every ring failure of CEILING_FRAME_TOO_WIDE has a text, and the engine really emits these four', () => {
    const rect: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
    const seen = new Set<string>();
    for (const [poly, profile] of [
      [rect, [step(2, 0.2), step(0.5, 0.2)]],
      [[[0, 0], [1, 0], [1, 4], [0, 4]], [step(0.8, 0.2), step(0.1, 0.2)]],
      [[[0, 0], [5, 0], [5, 0], [5, 4], [0, 4]], SALON],
      [[[0, 0], [4, 0], [1, 0], [0, 3]], SALON],
    ] as [Vec2[], FrameStep[]][]) {
      const r = frameProfileGeometry(poly, frameOf(profile));
      if (!r.ok && r.code === 'CEILING_FRAME_TOO_WIDE') seen.add(r.reason);
    }
    expect([...seen].sort()).toEqual(['DEGENERATE', 'MITRE_TOO_LONG', 'NESTING', 'PARALLEL']);
    for (const reason of seen) {
      const key = frameIssueKey({ code: 'CEILING_FRAME_TOO_WIDE', reason });
      for (const locale of [tr, en]) expect(typeof get(locale, key), key).toBe('string');
    }
    // the validator carries the same reason on the issue (what the row reads)
    const issue = validateCeilingAreas({ floorPolygon: rect, ceilingHeight: 2.7, ceilingAreas: [], raisedAreas: [], ceilingFrame: frameOf([step(2, 0.2), step(0.5, 0.2)]) })[0]!;
    expect([issue.code, issue.reason]).toEqual(['CEILING_FRAME_TOO_WIDE', 'NESTING']);
  });

  it('a legacy issue keeps its plain key, and TR and EN have the same keys under editor.ceilingFrame', () => {
    expect(frameIssueKey({ code: 'CEILING_FRAME_TOO_WIDE' })).toBe('editor.ceilingFrame.errors.CEILING_FRAME_TOO_WIDE');
    expect(frameIssueKey({ code: 'CEILING_TRANSITION_INVALID' })).toBe('editor.ceilingFrame.errors.CEILING_TRANSITION_INVALID');
    const trKeys = paths(get(tr, 'editor.ceilingFrame')).sort();
    expect(trKeys).toEqual(paths(get(en, 'editor.ceilingFrame')).sort());
    expect(trKeys).toContain('readOnly');
    expect(get(tr, 'editor.ceilingFrame.readOnly')).toBe('Bu tavan kesiti bu sürümde düzenlenemiyor');
  });
});
