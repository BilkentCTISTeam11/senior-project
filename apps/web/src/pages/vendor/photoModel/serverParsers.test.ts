import { beforeAll, describe, expect, it } from 'vitest';
import { acceptBodyOf } from '../../../vendor/photoModel.api';
import { cleanSentence, roundInput, type RoundDraft } from './roundDraft';

/**
 * The server's own parsers (`apps/api/src/photo-model/correction.ts`, pure: no Nest, no database): the bodies this page
 * builds must pass them unchanged. Loaded at run time by a computed path, so the web's type check (which cannot compile
 * the API's sources) does not follow it; vitest resolves it like any module.
 */
type ServerParsers = {
  cleanSentence: (value: unknown) => string | null;
  parseAnswer: (question: { kind: string; options: readonly string[] }, value: unknown) => unknown;
  parseCorrectionRound: (value: unknown, context: { frameCount: number }) => { ok: true; points: { text: string }[] } | { ok: false; code: string };
};
let server: ServerParsers;
beforeAll(async () => {
  // apps/web is the working directory of the web's tests.
  const path = `${process.cwd()}/../api/src/photo-model/correction.ts`;
  server = (await import(/* @vite-ignore */ path)) as ServerParsers;
});
const serverClean = (value: unknown) => server.cleanSentence(value);
const parseAnswer = (question: { kind: string; options: readonly string[] }, value: unknown) => server.parseAnswer(question, value);
const parseCorrectionRound = (value: unknown, context: { frameCount: number }) => server.parseCorrectionRound(value, context);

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
  it('a correction round with a photo mark, a render mark on the base and counts is accepted as built', () => {
    const body = wireBody({
      layer: 'PARTS',
      points: [
        { text: '  Üç çubuk  küçük halkada birleşiyor. ', photo: { index: 1, rect }, render: { versionId: V1, view: 'front', rect }, counts: { BARS_AT_MARK: '3' } },
        { text: 'Minder havada duruyor.', photo: null, render: null, counts: { CUSHIONS: '1' } },
      ],
    });
    const { baseVersionId, ...round } = body;
    expect(baseVersionId).toBe(V1);
    const parsed = parseCorrectionRound(round, { frameCount: 3 });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.points.map((point) => point.text)).toEqual(['Üç çubuk küçük halkada birleşiyor.', 'Minder havada duruyor.']);
  });

  it('the page cleans a sentence exactly as the server stores it', () => {
    const samples = ['a\u0007b', 'x​y‍z', 'l‮r', `${String.fromCodePoint(0xe0041)}t`, ' many   spaces ', 'emoji 👍🏽'];
    for (const sample of samples) expect(cleanSentence(sample), JSON.stringify(sample)).toBe(serverClean(sample) ?? '');
  });

  it('every answer kind the page sends fits the server\'s parseAnswer', () => {
    expect(parseAnswer({ kind: 'YES_NO', options: [] }, { yes: false })).toEqual({ yes: false });
    expect(parseAnswer({ kind: 'COUNT', options: [] }, { count: 3 })).toEqual({ count: 3 });
    expect(parseAnswer({ kind: 'CHOICE', options: ['Me‍tal', 'Wood'] }, { choice: 'Me‍tal' })).toEqual({ choice: 'Me‍tal' });
    expect(parseAnswer({ kind: 'TEXT', options: [] }, { text: cleanSentence(' A crossbar. ') })).toEqual({ text: 'A crossbar.' });
  });

  it('the accept body has exactly the two documented maps with explicit values', () => {
    const body = acceptBodyOf({ confirmed: ['PARTS_INTERSECT'], compared: ['detail'] });
    expect(body).toEqual({ confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } });
  });
});
