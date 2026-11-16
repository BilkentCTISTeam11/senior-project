import { describe, expect, it } from 'vitest';
import { COMPOSE_PARAM_MAX, MODULAR_LIMITS, decodeComposeDraft, encodeComposeDraft, type ComposeDraft } from './modular';

const S = '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d';
const key = (c: string) => c.repeat(40);
const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url');

describe('MOD-3a ?compose= codec', () => {
  it('round-trips, with and without per-module finishes', () => {
    const draft: ComposeDraft = { s: S, r: 3, f: 'dove', m: [['laf-loveseat'], ['armless-chair', 'stone'], ['raf-loveseat']] };
    const raw = encodeComposeDraft(draft);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeComposeDraft(raw)).toEqual({ ok: true, draft });
  });

  it('keeps 8 modules with 40-char keys within 1.5 kB', () => {
    const draft: ComposeDraft = { s: S, r: 999_999_999, f: key('f'), m: Array.from({ length: 8 }, (_, i) => [key('a').slice(0, 39) + i, key('b').slice(0, 39) + i] as [string, string]) };
    const raw = encodeComposeDraft(draft);
    expect(raw.length).toBeLessThanOrEqual(1536);
    expect(decodeComposeDraft(raw)).toEqual({ ok: true, draft });
  });

  it('refuses over the cap before decoding', () => {
    expect(COMPOSE_PARAM_MAX).toBe(2048);
    expect(decodeComposeDraft('A'.repeat(COMPOSE_PARAM_MAX + 1))).toEqual({ ok: false, reason: 'too-long' });
    expect(decodeComposeDraft('A'.repeat(COMPOSE_PARAM_MAX)).ok).toBe(false);
  });

  it('reports bad encodings', () => {
    for (const raw of ['', '!!!not base64!!!', 'a+b/c=', b64url('x').slice(0, -2) + '*', Buffer.from('{not json').toString('base64url')])
      expect(decodeComposeDraft(raw)).toEqual({ ok: false, reason: 'encoding' });
  });

  it('reports schema violations: extra keys, bad ids, bad module counts', () => {
    const good = { s: S, r: 1, f: 'dove', m: [['a']] };
    expect(decodeComposeDraft(b64url(good)).ok).toBe(true);
    for (const bad of [
      { ...good, extra: 1 },
      { ...good, s: 'nope' },
      { ...good, r: 0 },
      { ...good, f: 'Bad Key' },
      { ...good, m: [] },
      { ...good, m: Array(9).fill(['a']) },
      { ...good, m: [['a', 'b', 'c']] },
      { ...good, m: [['__x__!']] },
      { ...good, m: [[]] },
      { r: 1, f: 'dove', m: [['a']] },
      [],
    ])
      expect(decodeComposeDraft(b64url(bad))).toEqual({ ok: false, reason: 'schema' });
  });

  it('rejects length % 4 === 1, invalid UTF-8, padding and non-alphabet characters as encoding', () => {
    expect(decodeComposeDraft('AAAAA')).toEqual({ ok: false, reason: 'encoding' });
    const bytes = (b: number[]) => Buffer.from(b).toString('base64url');
    for (const bad of [[0xff], [0xc0, 0xaf], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0x7b, 0x80]])
      expect(decodeComposeDraft(bytes(bad))).toEqual({ ok: false, reason: 'encoding' });
    expect(decodeComposeDraft(b64url({ s: S, r: 1, f: 'a', m: [['a']] }) + '=')).toEqual({ ok: false, reason: 'encoding' });
  });

  it('valid non-ASCII UTF-8 is a schema error, not an encoding error', () => {
    expect(decodeComposeDraft(b64url({ s: S, r: 1, f: 'é', m: [['a']] }))).toEqual({ ok: false, reason: 'schema' });
  });

  it('never pollutes prototypes through __proto__', () => {
    const asValue = decodeComposeDraft(b64url({ s: S, r: 1, f: 'a', m: [['__proto__']] }));
    expect(asValue.ok).toBe(true);
    const asKey = decodeComposeDraft(Buffer.from('{"__proto__":{"polluted":1},"s":"' + S + '","r":1,"f":"a","m":[["a"]]}').toString('base64url'));
    expect(asKey).toEqual({ ok: false, reason: 'schema' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('encode parses its input and matches Buffer base64url', () => {
    const draft: ComposeDraft = { s: S, r: 2, f: 'dove', m: [['a'], ['b', 'c']] };
    expect(encodeComposeDraft(draft)).toBe(b64url(draft));
    expect(() => encodeComposeDraft({ ...draft, f: 'Bad Key' })).toThrow();
  });

  describe('MOD-7 7b free members (o)', () => {
    const base: ComposeDraft = { s: S, r: 3, f: 'dove', m: [['laf-loveseat'], ['raf-loveseat']] };

    it('round-trips o with and without a finish, rounded to 1 cm on encode', () => {
      const raw = encodeComposeDraft({ ...base, o: [['ottoman', 0.6941, 1.2349], ['ottoman', -1.004, -0.001, 'stone']] });
      expect(decodeComposeDraft(raw)).toEqual({ ok: true, draft: { ...base, o: [['ottoman', 0.69, 1.23], ['ottoman', -1, 0, 'stone']] } });
      expect(Object.is((decodeComposeDraft(raw) as { draft: ComposeDraft }).draft.o![1]![2], -0)).toBe(false);
    });

    it('carries a turn in whole degrees (null finish when only the turn is given); 0° and a null finish are dropped', () => {
      const raw = encodeComposeDraft({ ...base, o: [['ottoman', 1, 2, null, 90], ['ottoman', 0, 3, 'stone', -45]] });
      expect(decodeComposeDraft(raw)).toEqual({ ok: true, draft: { ...base, o: [['ottoman', 1, 2, null, 90], ['ottoman', 0, 3, 'stone', -45]] } });
      const short = encodeComposeDraft({ ...base, o: [['ottoman', 1, 2, null, 0], ['ottoman', 1, 4, 'stone', 0]] });
      expect(decodeComposeDraft(short)).toEqual({ ok: true, draft: { ...base, o: [['ottoman', 1, 2], ['ottoman', 1, 4, 'stone']] } });
      expect(decodeComposeDraft(b64url({ ...base, o: [['ottoman', 1, 2, 'stone']] })).ok).toBe(true);
      for (const deg of [180, -179]) expect(decodeComposeDraft(b64url({ ...base, o: [['ottoman', 1, 2, null, deg]] })).ok).toBe(true);
      for (const deg of [-180, 181, 12.5, '90'])
        expect(decodeComposeDraft(b64url({ ...base, o: [['ottoman', 1, 2, null, deg]] }))).toEqual({ ok: false, reason: 'schema' });
    });

    it('old links (no o) decode unchanged and encode without o', () => {
      const old = b64url(base);
      expect(decodeComposeDraft(old)).toEqual({ ok: true, draft: base });
      expect(encodeComposeDraft(base)).toBe(old);
    });

    it('refuses out-of-bound, too many, empty or malformed free members', () => {
      const P = MODULAR_LIMITS.pose;
      expect(decodeComposeDraft(b64url({ ...base, o: [['ottoman', P, -P]] })).ok).toBe(true);
      for (const o of [
        [],
        [['ottoman', P + 0.01, 0]],
        [['ottoman', 0, -P - 0.01]],
        Array(MODULAR_LIMITS.freeModules + 1).fill(['ottoman', 0, 1]),
        [['ottoman', 0]],
        [['ottoman', '0', 1]],
        [['ottoman', 0, 1, 'stone', 'x']],
        [['ottoman', 0, 1, 'stone', 90, 1]],
        [['Bad Key', 0, 1]],
        [['ottoman', 0, 1, 'Bad Key']],
        [['ottoman', null, 1]],
      ])
        expect(decodeComposeDraft(b64url({ ...base, o }))).toEqual({ ok: false, reason: 'schema' });
      expect(() => encodeComposeDraft({ ...base, o: [['ottoman', P + 1, 0]] })).toThrow();
    });

    it('free members count toward the module cap', () => {
      const full = { ...base, m: Array(MODULAR_LIMITS.maxModules - 1).fill(['a']) };
      expect(decodeComposeDraft(b64url({ ...full, o: [['ottoman', 0, 1]] })).ok).toBe(true);
      expect(decodeComposeDraft(b64url({ ...full, o: [['ottoman', 0, 1], ['ottoman', 1, 1]] }))).toEqual({ ok: false, reason: 'schema' });
    });

    it('keeps the worst case (6 + 2 members, 40-char keys, finishes, turns) under the cap', () => {
      const k = (c: string, i: number) => key(c).slice(0, 39) + i;
      const draft: ComposeDraft = {
        s: S, r: 999_999_999, f: key('f'),
        m: Array.from({ length: 6 }, (_, i) => [k('a', i), k('b', i)] as [string, string]),
        o: [[k('c', 0), -29.99, -29.99, k('d', 0), -179], [k('c', 1), -29.99, -29.99, k('d', 1), -179]],
      };
      const raw = encodeComposeDraft(draft);
      expect(raw.length).toBeLessThanOrEqual(1536);
      expect(decodeComposeDraft(raw)).toEqual({ ok: true, draft });
    });
  });
});
