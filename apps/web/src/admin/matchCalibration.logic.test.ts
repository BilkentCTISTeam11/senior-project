import { describe, expect, it } from 'vitest';
import { type CalibrationCandidate, type CalibrationTask } from './matchCalibration.api';
import { formatBoxCm, formatDeltaCm, formatPercent, formatScore, isTypingTarget, keyAction, nextUnlabelled, skipRest, stateCounts, withLabel } from './matchCalibration.logic';

const cand = (rank: number, label: CalibrationCandidate['label'] = null): CalibrationCandidate => ({
  rank, productId: `p${rank}`, name: `Ürün ${rank}`, thumbnailUrl: null, score: 0.7, components: {}, sizeDeltaCm: null, fits: true, label,
});
const task = (labels: CalibrationCandidate['label'][]): CalibrationTask => ({
  key: 'r:o', roomId: 'room', roomName: 'Salon', runId: 'r', capturedId: 'o', groupId: null, groupSize: 1, category: 'seating.chair', family: 'seating', basis: 'photo', tier: 'CHOOSE',
  approximate: false, matchOnly: false, reasonTr: '', cropCount: 1, box: { w: 0.8, d: 0.8, h: 0.9 }, review: null, candidates: labels.map((l, i) => cand(i + 1, l)),
});

describe('keyAction', () => {
  it('maps the documented keys, case-insensitively', () => {
    expect(keyAction({ key: 'a' })).toEqual({ type: 'label', label: 'SAME' });
    expect(keyAction({ key: 'B' })).toEqual({ type: 'label', label: 'SIMILAR' });
    expect(keyAction({ key: 'f' })).toEqual({ type: 'label', label: 'DIFFERENT' });
    expect(keyAction({ key: 's' })).toEqual({ type: 'skip' });
    expect(keyAction({ key: 'z' })).toEqual({ type: 'undo' });
    expect(keyAction({ key: 'Backspace' })).toEqual({ type: 'undo' });
    expect(keyAction({ key: '2' })).toEqual({ type: 'focus', index: 1 });
    expect(keyAction({ key: 'j' })).toEqual({ type: 'next' });
    expect(keyAction({ key: 'ArrowLeft' })).toEqual({ type: 'prev' });
    expect(keyAction({ key: '?' })).toEqual({ type: 'help' });
    expect(keyAction({ key: 'x' })).toBeNull();
    expect(keyAction({ key: '4' })).toBeNull();
  });
  it('a held key (auto-repeat) never labels, skips or undoes, but may navigate', () => {
    for (const key of ['a', 'b', 'f', 's', 'z', 'Backspace', '1']) expect(keyAction({ key, repeat: true })).toBeNull();
    expect(keyAction({ key: 'j', repeat: true })).toEqual({ type: 'next' });
    expect(keyAction({ key: 'a', repeat: false })).toEqual({ type: 'label', label: 'SAME' });
  });
  it('ignores modifier chords, composition and typing targets', () => {
    expect(keyAction({ key: 'a', ctrlKey: true })).toBeNull();
    expect(keyAction({ key: 'a', metaKey: true })).toBeNull();
    expect(keyAction({ key: 'a', altKey: true })).toBeNull();
    expect(keyAction({ key: 'a', isComposing: true })).toBeNull();
    expect(keyAction({ key: 'a', target: { tagName: 'INPUT' } })).toBeNull();
    expect(keyAction({ key: 'a', target: { tagName: 'select' } })).toBeNull();
    expect(keyAction({ key: 'a', target: { tagName: 'DIV', isContentEditable: true } })).toBeNull();
    expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(keyAction({ key: 'a', target: { tagName: 'BUTTON' } })).toEqual({ type: 'label', label: 'SAME' });
  });
});

describe('session order', () => {
  it('moves to the next candidate without a label, wrapping once, then reports done', () => {
    const t = task([null, 'SAME', null]);
    expect(nextUnlabelled(t.candidates, 0)).toBe(2);
    expect(nextUnlabelled(t.candidates, 2)).toBe(0);
    expect(nextUnlabelled(withLabel(withLabel(t, 'p1', 'SAME'), 'p3', 'DIFFERENT').candidates, 0)).toBeNull();
    expect(stateCounts([task(['SAME', 'SKIP']), task(['SAME', null]), task(['SKIP', 'SKIP']), task(['SKIP', null])])).toEqual({ open: 2, done: 1, skipped: 1 });
  });
  it('withLabel changes one candidate; null clears it', () => {
    const t = withLabel(task([null, null]), 'p2', 'SIMILAR');
    expect(t.candidates.map((c) => c.label)).toEqual([null, 'SIMILAR']);
    expect(withLabel(t, 'p2', null).candidates[1]!.label).toBeNull();
  });
  it('skipRest marks only the unlabelled candidates and lists them for the save', () => {
    const { task: t, entries } = skipRest(task(['SAME', null, null]));
    expect(t.candidates.map((c) => c.label)).toEqual(['SAME', 'SKIP', 'SKIP']);
    expect(entries).toEqual([{ productId: 'p2', label: 'SKIP' }, { productId: 'p3', label: 'SKIP' }]);
  });
});

describe('formatting', () => {
  it('formats scores, percentages, boxes and deltas', () => {
    expect(formatScore(0.7234)).toBe('0.72');
    expect(formatScore(null)).toBe('–');
    expect(formatPercent(0.9)).toBe('90 %');
    expect(formatPercent(undefined)).toBe('–');
    expect(formatBoxCm({ w: 0.8, d: 0.755, h: 0.9 })).toBe('80 × 76 × 90 cm');
    expect(formatDeltaCm({ w: 3, d: -2, h: 0 })).toBe('+3 / −2 / 0 cm');
    expect(formatDeltaCm(null)).toBe('–');
  });
});
