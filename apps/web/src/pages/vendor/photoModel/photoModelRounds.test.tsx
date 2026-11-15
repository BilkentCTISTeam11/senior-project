// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureTestI18n } from '../../../components/capture/captureTestI18n';
import { markRectOf, type MarkRect, photoModelOf, photoSetOf, type PhotoSet } from '../../../vendor/photoModel.api';
import { MarkableImage } from './MarkableImage';
import { cleanSentence, dropRenderMarks, emptyPoint, emptyRound, layerOfCheck, pointProblem, refillFrom, roundInput, sentenceLength } from './roundDraft';
import { useSentPhotos } from './useSentPhotos';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const V1 = '55555555-5555-4555-8555-555555555555';

describe('photoModelOf, part 9 fields (OC-00 rule 12: allow-list)', () => {
  const wire = (extra: Record<string, unknown> = {}) => ({
    run: {
      id: 'run-1', status: 'READY', canCancel: true, versions: [{ id: V1, n: 2, parentVersionId: 'v-0', origin: 'CORRECTION', layer: 'PARTS', checks: [], renders: [] }], questions: [],
      rounds: [
        {
          id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: 'v-0', createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V1, versionN: 2,
          points: [
            { text: ' Three\u0000 bars ', photo: { index: 1, rect: { x: 0.8, y: 0, w: 0.20005, h: 0.5 } }, render: { versionId: 'v-0', view: 'front', rect: { x: 0, y: 0, w: 0.005, h: 0.5 } }, counts: { LEGS: 3, BARS_AT_MARK: 120, WHEELS: 4 } },
            { text: '' },
          ],
          answers: [{ questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes: false } }, { questionId: 'q2', code: 'X', kind: 'TEXT', answer: { rating: 9 } }],
        },
        { id: 'r2', origin: 'TELEPATHY', state: 'DONE' },
      ],
    },
    limits: { roundsLeft: 3, allowance: 'USED_UP', reached: 'SPEND', whenReached: ['ACCEPT_EXISTING', 'PAY_MORE', 'ASK_TEAM'], canCorrect: false, layers: ['PARTS', 'counts', 'bad word!'], spentUsd: 5.9 },
    ...extra,
  });

  it('reads limits, rounds and the version\'s parent, and nothing else', () => {
    const state = photoModelOf(wire());
    expect(state.limits).toEqual({ roundsLeft: 3, allowance: 'USED_UP', reached: 'SPEND', whenReached: ['ACCEPT_EXISTING', 'ASK_TEAM'], canCorrect: false, layers: ['PARTS', 'counts'] });
    expect(state.run!.versions[0]).toMatchObject({ parentVersionId: 'v-0', origin: 'CORRECTION', layer: 'PARTS' });
    expect(state.run!.rounds).toHaveLength(1);
    const [round] = state.run!.rounds;
    expect(round!.points).toEqual([
      // The photo mark is clamped to the picture; a render mark under a hundredth is no mark; unknown and out-of-range counts are dropped.
      { text: 'Three bars', photo: { index: 1, rect: { x: 0.8, y: 0, w: 0.2, h: 0.5 } }, render: null, counts: { LEGS: 3 } },
    ]);
    expect(round!.answers).toEqual([{ questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes: false }, text: null, fromModel: false }]);
    expect(JSON.stringify(state)).not.toMatch(/spentUsd|5\.9|PAY_MORE|WHEELS|rating|TELEPATHY/);
  });

  it('markRectOf takes shares inside the picture only', () => {
    expect(markRectOf({ x: 0.2, y: 0.2, w: 0.3, h: 0.3 })).toEqual({ x: 0.2, y: 0.2, w: 0.3, h: 0.3 });
    expect(markRectOf({ x: -0.1, y: 0, w: 0.3, h: 0.3 })).toBeNull();
    expect(markRectOf({ x: 0.8, y: 0, w: 0.3, h: 0.3 })).toBeNull();
    expect(markRectOf({ x: 0.2, y: 0.2, w: '0.3', h: 0.3 })).toBeNull();
  });
});

describe('roundDraft', () => {
  const rect: MarkRect = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
  it('counts as the API does and refuses what the API would', () => {
    expect(sentenceLength('  a\u0007  b  ')).toBe(3);
    expect(sentenceLength('😀')).toBe(1);
    expect(pointProblem({ ...emptyPoint(), text: '   ' })).toEqual({ problem: 'empty' });
    expect(pointProblem({ ...emptyPoint(), text: 'x'.repeat(301) })).toEqual({ problem: 'tooLong' });
    expect(pointProblem({ ...emptyPoint(), text: 'ok', counts: { LEGS: '100' } })).toEqual({ problem: 'countInvalid', key: 'LEGS' });
    expect(pointProblem({ ...emptyPoint(), text: 'ok', counts: { BARS_AT_MARK: '3' } })).toEqual({ problem: 'countNeedsMark', key: 'BARS_AT_MARK' });
    expect(pointProblem({ ...emptyPoint(), text: 'ok', render: { versionId: V1, view: 'front', rect }, counts: { BARS_AT_MARK: '3' } })).toBeNull();
  });

  it('review minor: the server\'s cleaning mirrored: invisible format characters out (U+200D kept), a sentence of them only is empty', () => {
    const zw = String.fromCharCode(0x200b);
    const joiner = String.fromCharCode(0x200d);
    const tag = String.fromCodePoint(0xe0041);
    const rtl = String.fromCharCode(0x202e);
    expect(cleanSentence(`a${zw}b${tag}c`)).toBe('abc');
    expect(cleanSentence(`a${rtl}b`)).toBe('a b');
    expect(cleanSentence(`x${joiner}y`)).toBe(`x${joiner}y`);
    expect(sentenceLength(`${zw}${zw}${tag}`)).toBe(0);
    expect(pointProblem({ ...emptyPoint(), text: `${zw}${tag}` })).toEqual({ problem: 'empty' });
    expect(sentenceLength(`ab${zw}${zw}`)).toBe(2);
  });

  it('the body has exactly the documented fields; render marks go on the base, and a mark of another version is refused', () => {
    const input = roundInput({ layer: 'PARTS', points: [{ text: ' A  b ', photo: { index: 2, rect }, render: { versionId: V1, view: 'left', rect }, counts: { LEGS: '4', DOORS: '' } }] }, V1);
    expect(input).toEqual({ layer: 'PARTS', baseVersionId: V1, points: [{ text: 'A b', photo: { index: 2, rect }, render: { versionId: V1, view: 'left', rect }, counts: { LEGS: 4 } }] });
    expect(roundInput({ layer: null, points: [{ ...emptyPoint(), text: 'x' }] }, V1)).toBeNull();
    expect(roundInput({ layer: 'PARTS', points: [] }, V1)).toBeNull();
    // Review major 1: never stamped with the base's id.
    expect(roundInput({ layer: 'PARTS', points: [{ ...emptyPoint(), text: 'x', render: { versionId: 'older', view: 'left', rect } }] }, V1)).toBeNull();
  });

  it('send again: points back, a render mark of another version dropped with its BARS_AT_MARK, and a note', () => {
    const draft = refillFrom(
      [
        { text: 'a', photo: null, render: { versionId: 'other', view: 'front', rect }, counts: { BARS_AT_MARK: 3, LEGS: 4 } },
        { text: 'b', photo: { index: 0, rect }, render: { versionId: V1, view: 'left', rect }, counts: null },
      ],
      'SURFACE',
      V1,
    );
    expect(draft.points).toEqual([
      { text: 'a', photo: null, render: null, counts: { LEGS: '4' } },
      { text: 'b', photo: { index: 0, rect }, render: { versionId: V1, view: 'left', rect }, counts: {} },
    ]);
    expect(draft).toMatchObject({ open: true, layer: 'SURFACE', notes: ['refilled', 'marksDropped'] });
    // Review minor: a layer the API no longer offers is not refilled.
    expect(refillFrom([{ text: 'a', photo: null, render: null, counts: null }], 'FRAME', V1, ['PARTS', 'SURFACE']).layer).toBeNull();
  });

  it('another version on screen: render marks of other versions go, photo marks and marks on the version shown stay', () => {
    const before = {
      ...emptyRound(),
      points: [
        { text: 'a', photo: { index: 0, rect }, render: { versionId: 'old', view: 'front' as const, rect }, counts: { BARS_AT_MARK: '2' } },
        { text: 'b', photo: null, render: { versionId: V1, view: 'left' as const, rect }, counts: {} },
      ],
    };
    const after = dropRenderMarks(before, V1);
    expect(after.points[0]).toEqual({ text: 'a', photo: { index: 0, rect }, render: null, counts: { BARS_AT_MARK: '2' } });
    expect(after.points[1]).toBe(before.points[1]);
    expect(after.notes).toEqual(['marksDropped']);
    // Nothing to drop: the same object (the page calls it on every change of the version shown).
    expect(dropRenderMarks(after, V1)).toBe(after);
    expect(dropRenderMarks(emptyRound(), V1)).toEqual(emptyRound());
  });

  it('a check row\'s layer leads to the round\'s layer it can be corrected in', () => {
    expect(layerOfCheck('structure', ['PARTS', 'SURFACE'])).toBe('PARTS');
    expect(layerOfCheck('materials', ['PARTS', 'SURFACE'])).toBe('SURFACE');
    // Review of bee8df2b (m8): without FRAME offered, no layer is chosen for the vendor (a PARTS round that changes the frame
    // fails CHANGED_OUTSIDE_LAYER).
    expect(layerOfCheck('frame', ['PARTS', 'SURFACE'])).toBeNull();
    expect(layerOfCheck('frame', ['PARTS', 'SURFACE', 'FRAME'])).toBe('FRAME');
    // Part 8: the one counted count is the legs against the frame's bars (COUNT_DIFFERS): FRAME where it is offered.
    expect(layerOfCheck('counts', ['PARTS', 'SURFACE', 'FRAME'])).toBe('FRAME');
    expect(layerOfCheck('counts', ['PARTS', 'SURFACE'])).toBeNull();
    expect(layerOfCheck('counts', ['SURFACE'])).toBeNull();
    expect(layerOfCheck('detail', ['PARTS', 'SURFACE', 'FRAME'])).toBeNull();
    expect(layerOfCheck('materials', ['PARTS'])).toBeNull();
  });
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let made: string[];
let revoked: string[];
beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  made = [];
  revoked = [];
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => (made.push(`blob:held/${made.length + 1}`), made.at(-1)!)),
    revokeObjectURL: vi.fn((url: string) => void revoked.push(url)),
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('useSentPhotos: the files this page uploaded, revoked when they go', () => {
  const set = (id: string, count: number): PhotoSet => photoSetOf({ id, photos: Array.from({ length: count }, (_, index) => ({ index, slot: 'FRONT', width: 2048, height: 1536 })), missing: [] })!;
  let api: ReturnType<typeof useSentPhotos>;
  function Harness({ value }: { value: PhotoSet | null }) {
    api = useSentPhotos(value);
    return null;
  }
  const show = (value: PhotoSet | null) => act(async () => root.render(<Harness value={value} />));
  const blob = () => ({ blob: new Blob(['jpeg'], { type: 'image/jpeg' }), slot: 'FRONT' as const });

  it('create, then append, then a replace by someone else: each URL made once and revoked when dropped and on unmount', async () => {
    await show(null);
    await act(async () => api.onSent('create', [blob(), blob(), blob()], 0, 'set-1'));
    // Not shown until the page has read the set the files went to.
    expect(api.urlOf(0)).toBeNull();
    await show(set('set-1', 3));
    expect([0, 1, 2].map((index) => api.urlOf(index))).toEqual(['blob:held/1', 'blob:held/2', 'blob:held/3']);
    await act(async () => api.onSent('append', [blob()], 3, 'set-1'));
    await show(set('set-1', 4));
    expect(api.urlOf(3)).toBe('blob:held/4');
    expect(revoked).toEqual([]);
    // Another set on the product (replaced elsewhere): the files are not of it any more.
    await show(set('set-2', 3));
    expect(api.urlOf(0)).toBeNull();
    expect(revoked.sort()).toEqual(['blob:held/1', 'blob:held/2', 'blob:held/3', 'blob:held/4']);
    await act(async () => api.onSent('replace', [blob()], 0, 'set-3'));
    await show(set('set-3', 1));
    expect(api.urlOf(0)).toBe('blob:held/5');
    act(() => root.unmount());
    root = createRoot(host);
    expect(revoked).toContain('blob:held/5');
    expect(new Set(revoked).size).toBe(made.length);
  });

  it('review m2: only the set the upload answer names adopts the files; a set read later that is another one drops them', async () => {
    await show(null);
    // The answer named set-A; meanwhile another member's set-B is what the page reads first.
    await act(async () => api.onSent('create', [blob(), blob(), blob()], 0, 'set-A'));
    await show(set('set-B', 3));
    expect(api.urlOf(0)).toBeNull();
    expect(revoked.sort()).toEqual(['blob:held/1', 'blob:held/2', 'blob:held/3']);
    // Even when set-A shows up afterwards, the files are gone (they were dropped, not adopted by set-B).
    await show(set('set-A', 3));
    expect(api.urlOf(0)).toBeNull();
    // An answer that names no set holds nothing.
    await act(async () => api.onSent('create', [blob()], 0, null));
    expect(made).toHaveLength(3);
  });
});

describe('MarkableImage: a pointer drag, as shares of the picture', () => {
  function Harness({ initial = null, onMark }: { initial?: MarkRect | null; onMark: (rect: MarkRect | null) => void }) {
    const [mark, setMark] = useState<MarkRect | null>(initial);
    return (
      <I18nextProvider i18n={i18n}>
        <MarkableImage src="blob:photo" alt="photo" target="Photo" mark={mark} enabled onChange={(rect) => { setMark(rect); onMark(rect); }} />
      </I18nextProvider>
    );
  }
  const pointer = (element: Element, type: string, x: number, y: number) =>
    act(async () => { element.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })); });

  it('a drag over a letterboxed 4:3 photo in a 400 px box, the page scrolled: the rect is of the photo', async () => {
    const onMark = vi.fn();
    await act(async () => root.render(<Harness onMark={onMark} />));
    const img = host.querySelector('img')!;
    Object.defineProperty(img, 'naturalWidth', { value: 2048 });
    Object.defineProperty(img, 'naturalHeight', { value: 1536 });
    await act(async () => { img.dispatchEvent(new Event('load')); });
    const layer = host.querySelector('[data-mark-layer]')!;
    // The box as the browser reports it after the page scrolled: client coordinates, 400 × 400 at (0, -400).
    layer.getBoundingClientRect = () => ({ left: 0, top: -400, width: 400, height: 400, right: 400, bottom: 0, x: 0, y: -400, toJSON: () => ({}) });
    Object.defineProperty(layer, 'offsetWidth', { value: 400 });
    Object.defineProperty(layer, 'offsetHeight', { value: 400 });
    // Review major 4: before "mark a region" is on, a drag is a scroll of the page, never a mark.
    expect(layer.hasAttribute('data-drawing')).toBe(false);
    expect(layer.className).not.toContain('touch-none');
    await pointer(layer, 'pointerdown', 100, -275);
    await pointer(layer, 'pointerup', 300, -125);
    expect(onMark).not.toHaveBeenCalled();
    const draw = host.querySelector<HTMLButtonElement>('[data-mark-draw]')!;
    await act(async () => draw.click());
    expect(draw.getAttribute('aria-pressed')).toBe('true');
    expect(layer.className).toContain('touch-none');
    // A swipe under 24 CSS px on a side is no mark either.
    await pointer(layer, 'pointerdown', 100, -275);
    await pointer(layer, 'pointerup', 300, -260);
    expect(onMark).not.toHaveBeenCalled();
    // The photo is drawn from y = -350 to -50 (a 50 px band above and below); drag from a quarter to three quarters of it.
    await pointer(layer, 'pointerdown', 100, -275);
    await pointer(layer, 'pointermove', 200, -200);
    await pointer(layer, 'pointerup', 300, -125);
    expect(onMark).toHaveBeenLastCalledWith({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    // A drawn mark turns drawing off: the page scrolls again.
    expect(draw.getAttribute('aria-pressed')).toBe('false');
    await act(async () => draw.click());
    // Drawn over the photo, not over the letterbox: 12.5 % band + a quarter of 75 %.
    const box = host.querySelector<HTMLElement>('[data-mark-rect]')!;
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(['25%', '31.25%', '50%', '37.5%']);
    // A tap is no mark: the rectangle before stays.
    await pointer(layer, 'pointerdown', 100, -300);
    await pointer(layer, 'pointerup', 100, -300);
    expect(onMark).toHaveBeenCalledTimes(1);
    // The keys remove it.
    await act(async () => { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); });
    expect(onMark).toHaveBeenLastCalledWith(null);
    expect(host.querySelector('[data-mark-rect]')).toBeNull();
  });

  it('marking off: the layer takes no input', async () => {
    const onMark = vi.fn();
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <MarkableImage src="blob:photo" alt="photo" target="Photo" mark={null} enabled={false} onChange={onMark} />
      </I18nextProvider>,
    ));
    const layer = host.querySelector('[data-mark-layer]')!;
    await pointer(layer, 'pointerdown', 10, 10);
    await pointer(layer, 'pointerup', 200, 200);
    expect(onMark).not.toHaveBeenCalled();
    expect(host.querySelector('[role="group"]')).toBeNull();
  });
});
