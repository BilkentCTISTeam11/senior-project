import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react-native';
import i18n from '../i18n';
import { SkeletonResultCard } from '../objectCapture/SkeletonResultCard';
import {
  framesUsed, parseSkeletonResult, progressLine, requestKey, runningSkeleton, sideLabels, singleRequest, sizeRows, SKELETON_STAGES,
  trPossessiveSuffix, type SkeletonResult,
} from '../objectCapture/skeletonResult';
import { SKELETON_RESULT_SENTENCES_RELEASED } from '../objectCapture/unreadSentences';
import tr from '../i18n/locales/tr.json';
import en from '../i18n/locales/en.json';

const flag = process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
afterEach(() => { process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flag; });

const base: SkeletonResult = {
  stage: 'done', fitted: { width: 0.6031, depth: 0.672, height: 0.8535 }, declared: { width: 0.6, depth: 0.75, height: 0.87 },
  unseen: [], declaredUnseen: [], bottomVisible: false, declaredDisagrees: false, templateMatch: true,
};

describe('OC-12 S6 P1: the progress line', () => {
  it('has exactly four steps in order, for every stage', () => {
    const expected: Record<string, string[]> = {
      measured: ['current', 'waiting', 'waiting', 'waiting'],
      parts: ['done', 'current', 'waiting', 'waiting'],
      material: ['done', 'done', 'current', 'waiting'],
      check: ['done', 'done', 'done', 'current'],
      done: ['done', 'done', 'done', 'done'],
      failed: ['done', 'done', 'failed', 'waiting'],
    };
    for (const stage of SKELETON_STAGES) {
      const line = progressLine({ stage, failedAt: 'material' });
      expect(line.map((s) => s.step)).toEqual(['measured', 'parts', 'material', 'check']);
      expect(line.map((s) => s.state)).toEqual(expected[stage]);
    }
    expect(progressLine({ stage: 'failed' }).map((s) => s.state)).toEqual(['failed', 'waiting', 'waiting', 'waiting']);
  });
});

describe('OC-12 S6 R1: the result card', () => {
  it('shows the three sizes in cm with one decimal and flags those more than 3 % off the declared size', () => {
    expect(sizeRows(base)).toEqual([
      { axis: 'width', fittedCm: '60.3', declaredCm: '60.0', off: false },
      { axis: 'depth', fittedCm: '67.2', declaredCm: '75.0', off: true },
      { axis: 'height', fittedCm: '85.4', declaredCm: '87.0', off: false },
    ]);
    expect(sizeRows({ ...base, declared: null }).every((r) => r.declaredCm === null && !r.off)).toBe(true);
    expect(sizeRows({ ...base, fitted: null })).toEqual([]);
  });

  it('gives one label per side not shot; a side declared unseen against a wall says it was closed flat', () => {
    expect(sideLabels({ unseen: ['right', 'back'], declaredUnseen: ['back'] })).toEqual([
      { side: 'back', kind: 'againstWall' }, { side: 'right', kind: 'notShot' },
    ]);
    expect(sideLabels({ unseen: [], declaredUnseen: [] })).toEqual([]);
  });
});

describe('OC-12 S6 Q1: one request at most', () => {
  const cases: [string, Partial<SkeletonResult>, ReturnType<typeof singleRequest>][] = [
    ['nothing missing', {}, null],
    ['right unseen', { unseen: ['right'] }, { kind: 'photo', side: 'right' }],
    ['right and left unseen: right first', { unseen: ['left', 'right'] }, { kind: 'photo', side: 'right' }],
    ['back unseen, declared against the wall: no photo request', { unseen: ['back'], declaredUnseen: ['back'] }, null],
    ['back declared, left unseen', { unseen: ['back', 'left'], declaredUnseen: ['back'] }, { kind: 'photo', side: 'left' }],
    ['bottom unseen, not visible: never asked', { unseen: ['bottom'] }, null],
    ['bottom unseen, visible: asked', { unseen: ['bottom'], bottomVisible: true }, { kind: 'photo', side: 'bottom' }],
    ['size disagrees, all seen', { declaredDisagrees: true }, { kind: 'checkSize' }],
    ['size disagrees and top unseen: the photo first', { unseen: ['top'], declaredDisagrees: true }, { kind: 'photo', side: 'top' }],
    ['template mismatch only', { templateMatch: false }, { kind: 'teamReview' }],
    ['size disagrees and template mismatch: check the size', { declaredDisagrees: true, templateMatch: false }, { kind: 'checkSize' }],
  ];
  it.each(cases)('%s', (_name, change, expected) => {
    const request = singleRequest({ ...base, ...change });
    expect(request).toEqual(expected);
    // Never more than one: the function returns a single value by type; its key is one sentence or none.
    expect(typeof requestKey(request) === 'string' || requestKey(request) === null).toBe(true);
  });
});

describe('OC-12 S6 A1: the card, held and accessible', () => {
  it('renders nothing while the sentences are held and the test-stack flag is off', async () => {
    expect(SKELETON_RESULT_SENTENCES_RELEASED).toBe(false);
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '';
    const screen = await render(<SkeletonResultCard result={base} />);
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
  });

  it('with the flag: the progress line, the sizes, the labels and one request, every text scale-limited', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    await i18n.changeLanguage('tr');
    const screen = await render(<SkeletonResultCard result={{ ...base, unseen: ['right', 'back'], declaredUnseen: ['back'] }} onPreview={() => undefined} onSubmit={() => undefined} onRequest={() => undefined} />);
    expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (tamam)');
    expect(screen.getByTestId('skeleton-step-check').props.children).toBe('→ Kontrol (tamam)');
    expect(screen.getByTestId('skeleton-size-depth').props.children).toBe('Derinlik: 67.2 cm (girdiğin: 75.0 cm)');
    expect(screen.getByTestId('skeleton-size-off-depth')).toBeTruthy();
    expect(screen.queryByTestId('skeleton-size-off-width')).toBeNull();
    expect(screen.getByTestId('skeleton-label-back').props.children).toBe('Arkası duvara dayalı, düz kapatıldı');
    expect(screen.getByTestId('skeleton-label-right').props.children).toBe('Sağ yanı çekilmedi');
    expect(screen.getByTestId('skeleton-request').props.children).toBe('Sağ yandan bir fotoğraf daha çek');
    expect(screen.getAllByTestId('skeleton-request')).toHaveLength(1);
    expect(screen.getByTestId('skeleton-preview')).toBeTruthy();
    expect(screen.getByTestId('skeleton-submit')).toBeTruthy();
    const texts = ['skeleton-step-measured', 'skeleton-step-parts', 'skeleton-step-material', 'skeleton-step-check', 'skeleton-title',
      'skeleton-size-width', 'skeleton-size-depth', 'skeleton-size-height', 'skeleton-size-off-depth', 'skeleton-label-back', 'skeleton-label-right', 'skeleton-request'];
    for (const id of texts) expect(screen.getByTestId(id).props.maxFontSizeMultiplier).toBeDefined();
  });

  it('while running: only the progress line, no card and no request', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const screen = await render(<SkeletonResultCard result={{ ...base, stage: 'parts', unseen: ['right'] }} />);
    expect(screen.getByTestId('skeleton-progress')).toBeTruthy();
    expect(screen.queryByTestId('skeleton-title')).toBeNull();
    expect(screen.queryByTestId('skeleton-request')).toBeNull();
  });

  it('every sentence exists in both languages', () => {
    const keys = (o: object, prefix = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`]));
    expect(keys((tr as { objectCapture: { skeleton: object } }).objectCapture.skeleton).sort())
      .toEqual(keys((en as { objectCapture: { skeleton: object } }).objectCapture.skeleton).sort());
  });
});

describe('OC-12 S7 E1: the server contract, on the shared fixture (packages/photo-model/src/fit/__fixtures__)', () => {
  const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
  const valid = JSON.parse(readFileSync(resolve(FIXTURES, 'skeleton-result.json'), 'utf8')) as Record<string, unknown>;
  type Case = { name: string; patch?: Record<string, unknown>; remove?: string; value?: unknown };
  const invalid = JSON.parse(readFileSync(resolve(FIXTURES, 'skeleton-result.invalid.json'), 'utf8')) as Case[];
  const mutated = (c: Case): unknown => {
    if ('value' in c) return c.value;
    const out: Record<string, unknown> = { ...valid, ...(c.patch ?? {}) };
    if (c.remove) delete out[c.remove];
    return out;
  };

  it('accepts the shared fixture unchanged and drops unknown keys', () => {
    expect(parseSkeletonResult(valid)).toEqual(valid);
    expect(parseSkeletonResult({ ...valid, extra: 1 })).toEqual(valid);
  });
  it.each(invalid.map((c) => [c.name, c] as const))('refuses: %s', (_name, c) => {
    expect(parseSkeletonResult(mutated(c))).toBeNull();
  });
  it('review 5: the core\'s own output for the synthetic cabinet (skeleton-result.synthetic.json, pinned by the core test) passes and asks for right', () => {
    const synthetic = JSON.parse(readFileSync(resolve(FIXTURES, 'skeleton-result.synthetic.json'), 'utf8')) as unknown;
    expect(parseSkeletonResult(synthetic)).toEqual(synthetic);
    expect(singleRequest(parseSkeletonResult(synthetic)!)).toEqual({ kind: 'photo', side: 'right' });
  });

  it('the shared fixture asks for one right photo (E3 on the phone side) and the running cards pass the reader', () => {
    expect(singleRequest(parseSkeletonResult(valid)!)).toEqual({ kind: 'photo', side: 'right' });
    expect(parseSkeletonResult(runningSkeleton())).toEqual(runningSkeleton());
    expect(parseSkeletonResult(runningSkeleton('failed'))).toEqual(runningSkeleton('failed'));
  });
});

describe('OC-12 §22.3 W1.5: shot but not measured (droppedSides), on the phone', () => {
  const done: SkeletonResult = { ...base, unseen: ['right', 'back', 'front'], estimatedSides: ['top'], alignedFrames: 3, droppedFrames: 5 };

  it('W1.5 the parser takes droppedSides strictly: a unique subset of unseen, never top or bottom, none estimated', () => {
    const value = { ...done, droppedSides: ['back', 'front'] };
    expect(parseSkeletonResult(value)).toEqual(value);
    expect(parseSkeletonResult({ ...done, droppedSides: [] })).toEqual({ ...done, droppedSides: [] });
    expect(parseSkeletonResult(done)).not.toHaveProperty('droppedSides');
    // Wave 1's server sends front and back only; left and right pass too (wave 2).
    const sides = { ...done, unseen: ['left', 'right'], droppedSides: ['left', 'right'] };
    expect(parseSkeletonResult(sides)).toEqual(sides);
    const bad: [string, Record<string, unknown>][] = [
      ['null', { droppedSides: null }],
      ['not a list', { droppedSides: 'back' }],
      ['an unknown side', { droppedSides: ['inside'] }],
      ['a duplicate', { droppedSides: ['back', 'back'] }],
      ['not unseen', { droppedSides: ['left'] }],
      ['top', { unseen: ['top'], estimatedSides: [], droppedSides: ['top'] }],
      ['bottom', { unseen: ['bottom'], droppedSides: ['bottom'] }],
      ['also estimated', { droppedSides: ['top'] }],
    ];
    for (const [name, patch] of bad) expect([name, parseSkeletonResult({ ...done, ...patch })]).toEqual([name, null]);
  });

  it('W1.5 a dropped side reads "çekildi, ölçüye katılamadı", never "çekilmedi", and wins over against-the-wall', async () => {
    expect(sideLabels({ ...done, droppedSides: ['back'] }).map((l) => [l.side, l.kind]))
      .toEqual([['front', 'notShot'], ['back', 'dropped'], ['right', 'notShot'], ['top', 'estimated']]);
    expect(sideLabels({ unseen: ['back'], declaredUnseen: ['back'], droppedSides: ['back'] })).toEqual([{ side: 'back', kind: 'dropped' }]);
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    await i18n.changeLanguage('tr');
    const screen = await render(<SkeletonResultCard result={{ ...done, droppedSides: ['back', 'front'] }} onRequest={() => undefined} />);
    expect(screen.getByTestId('skeleton-label-back').props.children).toBe('Arkası çekildi, ölçüye katılamadı');
    expect(screen.getByTestId('skeleton-label-front').props.children).toBe('Önü çekildi, ölçüye katılamadı');
    expect(screen.getByTestId('skeleton-label-right').props.children).toBe('Sağ yanı çekilmedi');
    expect(screen.queryByText('Arkası çekilmedi')).toBeNull();
    expect(i18n.t('objectCapture.skeleton.dropped.back', { lng: 'en' })).toBe('Back shot, not used in the measure');
  });

  it('W1.5 the one request never asks for a dropped side', () => {
    expect(singleRequest({ ...base, unseen: ['back'], droppedSides: ['back'] })).toBeNull();
    expect(singleRequest({ ...base, unseen: ['back', 'front'], droppedSides: ['back'] })).toEqual({ kind: 'photo', side: 'front' });
    expect(singleRequest({ ...base, unseen: ['right', 'back'], droppedSides: ['back'] })).toEqual({ kind: 'photo', side: 'right' });
    expect(singleRequest({ ...base, unseen: ['right', 'left'], droppedSides: ['right'] })).toEqual({ kind: 'photo', side: 'left' });
    expect(singleRequest({ ...base, unseen: ['back'], droppedSides: ['back'], declaredDisagrees: true })).toEqual({ kind: 'checkSize' });
    expect(singleRequest({ ...base, unseen: ['back'], droppedSides: ['back'], templateMatch: false })).toEqual({ kind: 'teamReview' });
  });

  it('W1.5 "Ölçüme giren N görünüm karesinin M\'si katıldı" with both counts, with the Turkish suffix of M; none without them', async () => {
    expect(framesUsed(done)).toEqual({ used: 3, total: 8 });
    expect(framesUsed({ alignedFrames: 3 })).toBeNull();
    expect(framesUsed({ droppedFrames: 1 })).toBeNull();
    expect(framesUsed({ alignedFrames: 0, droppedFrames: 0 })).toBeNull();
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 1000, 12, 16, 26, 33].map(trPossessiveSuffix)).toEqual([
      "'ı", "'i", "'si", "'ü", "'ü", "'i", "'sı", "'si", "'i", "'u", "'u", "'si", "'u", "'ı", "'si", "'ı", "'i", "'i", "'ı", "'ü", "'i", "'si", "'sı", "'sı", "'ü",
    ]);
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    await i18n.changeLanguage('tr');
    const screen = await render(<SkeletonResultCard result={{ ...done, alignedFrames: 6, droppedFrames: 2 }} />);
    expect(screen.getByTestId('skeleton-frames-used').props.children).toBe("Ölçüme giren 8 görünüm karesinin 6'sı katıldı");
    expect(screen.getByTestId('skeleton-frames-used').props.maxFontSizeMultiplier).toBeDefined();
    await screen.rerender(<SkeletonResultCard result={{ ...done, alignedFrames: 3, droppedFrames: 5 }} />);
    expect(screen.getByTestId('skeleton-frames-used').props.children).toBe("Ölçüme giren 8 görünüm karesinin 3'ü katıldı");
    // Wave 1 review: none used reads as its own line, not "0'ı".
    await screen.rerender(<SkeletonResultCard result={{ ...done, alignedFrames: 0, droppedFrames: 4 }} />);
    expect(screen.getByTestId('skeleton-frames-used').props.children).toBe('Ölçüme giren görünüm karelerinden hiçbiri katılamadı');
    await screen.rerender(<SkeletonResultCard result={base} />);
    expect(screen.queryByTestId('skeleton-frames-used')).toBeNull();
    await screen.unmount();
    await i18n.changeLanguage('en');
    const english = await render(<SkeletonResultCard result={{ ...done, alignedFrames: 6, droppedFrames: 2 }} />);
    expect(english.getByTestId('skeleton-frames-used').props.children).toBe('6 of the 8 view stills sent to the measure were used');
    await english.rerender(<SkeletonResultCard result={{ ...done, alignedFrames: 0, droppedFrames: 4 }} />);
    expect(english.getByTestId('skeleton-frames-used').props.children).toBe('None of the view stills sent to the measure could be used');
    await english.unmount();
    await i18n.changeLanguage('tr');
  });

  it('W1.4 the card names the SVG turntable "Modeli döndür" (en "Rotate the model"), not a real-scale preview', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    await i18n.changeLanguage('tr');
    const screen = await render(<SkeletonResultCard result={base} />);
    expect(screen.getByRole('button', { name: 'Modeli döndür' })).toBeTruthy();
    expect(i18n.t('objectCapture.skeleton.preview', { lng: 'en' })).toBe('Rotate the model');
    // The Apple Object Capture flow's AR Quick Look (USDZ, real scale) keeps its name.
    expect(i18n.t('objectCapture.flow.preview')).toBe('Gerçek ölçekte önizle');
  });
});
