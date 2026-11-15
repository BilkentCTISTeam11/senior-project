// @vitest-environment jsdom
import { CAPTURE_FLAW_CODES, CAPTURE_FLAW_SEVERITIES } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAiReview, AdminJudgementResult } from '../../../admin/products.api';
import en from '../../../i18n/locales/en.json';
import tr from '../../../i18n/locales/tr.json';
import { testI18n } from '../../../test-i18n';
import { AI_NOTE_DISCLAIMER_ID, AiNoteCard } from './AiNoteCard';

vi.mock('../../../admin/format', () => ({ formatDateTime: (iso: string | null | undefined) => (iso ? `@${iso.slice(0, 16)}` : '—') }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** `aiReview` as `adminAiReview` builds it (apps/api/src/capture-ai/judge-projection.ts). */
const result = (extra: Partial<AdminJudgementResult> = {}): AdminJudgementResult => ({
  judgementId: 'j1', trigger: 'AUTO', score: 72, layout: 80, detail: 61, materials: 70, band: null,
  flaws: [{ code: 'HOLE', view: 'back', severity: 'major' }, { code: 'BLURRY_TEXTURE', view: 'top', severity: 'minor' }],
  advice: [{ code: 'ADD_CLOSEUP', params: { part: 'HANDLE' } }, { code: 'RESHOOT_SLOWER', params: {} }],
  noteTr: 'Arka yüzde delik var.', model: 'judge-model-x', promptVersion: 'judge-v3', finishedAt: '2026-11-14T09:30:00.000Z',
  ...extra,
});
const review = (extra: Partial<AdminAiReview> = {}): AdminAiReview => ({
  judgementId: 'j1', status: 'DONE', trigger: 'AUTO', skipReason: null, failureCode: null, attempts: 1, waiting: null, nextAttemptAt: null,
  requestedAt: '2026-11-14T09:29:00.000Z', finishedAt: '2026-11-14T09:30:00.000Z', result: result(),
  ...extra,
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const refresh = vi.fn();
const show = (value: AdminAiReview | null | undefined, props: Partial<Parameters<typeof AiNoteCard>[0]> = {}) =>
  act(() => root.render(<I18nextProvider i18n={i18n}><AiNoteCard review={value} onRefresh={refresh} {...props} /></I18nextProvider>));
const body = () => host.textContent ?? '';
const disclaimer = () => host.querySelector(`#${AI_NOTE_DISCLAIMER_ID}`)?.textContent;

beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  refresh.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('AiNoteCard: every row of the state table (OC-09 D2)', () => {
  it('absent or null: "No AI note yet", with the disclaimer', async () => {
    for (const value of [undefined, null]) {
      await show(value);
      expect(body()).toContain('No AI note yet.');
      expect(disclaimer()).toBe("This note is the AI's opinion and decides nothing. Approving or rejecting is your decision.");
      expect(host.querySelector('[data-testid="ai-score"]')).toBeNull();
    }
  });

  it('PENDING, not waiting: being judged, with when it was requested, as a status', async () => {
    await show(review({ status: 'PENDING', result: null, finishedAt: null }));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Being judged. Requested: @2026-11-14T09:29');
  });

  it('PENDING, waiting for budget: with the next attempt when one is set', async () => {
    await show(review({ status: 'PENDING', waiting: 'BUDGET', result: null }));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Waiting: budget.');
    await show(review({ status: 'PENDING', waiting: 'BUDGET', nextAttemptAt: '2026-12-01T00:00:00.000Z', result: null }));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Waiting: budget. Next attempt: @2026-12-01T00:00');
  });

  it('PENDING, waiting because the judge is off', async () => {
    await show(review({ status: 'PENDING', waiting: 'OFF', result: null }));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Waiting: the AI judge is switched off or not set up.');
  });

  it('DONE: the score as a plain number with the three part scores and the "several points off" line', async () => {
    await show(review());
    expect(host.querySelector('[data-testid="ai-score"]')?.textContent).toBe('72 / 100');
    expect(body()).toContain('Layout80 / 100');
    expect(body()).toContain('Detail61 / 100');
    expect(body()).toContain('Materials70 / 100');
    expect(body()).toContain('One judgement can be several points off.');
    expect(body()).not.toContain('Result from');
  });

  it('DONE: flaws with severity and view, the advice as the vendor reads it, the note in Turkish, model, prompt version and when', async () => {
    await show(review());
    const items = [...host.querySelectorAll('li')].map((li) => li.textContent);
    expect(items).toEqual([
      'Hole · major · view: Back',
      'Blurry texture · minor · view: Top',
      'Add a close-up photo.Part: handle',
      'The images are blurred; shoot again moving the phone more slowly.',
    ]);
    const note = host.querySelector('[lang="tr"]');
    expect(note?.textContent).toBe('Arka yüzde delik var.');
    expect(body()).toContain('Model: judge-model-x · Prompt version: judge-v3 · Started by: automatic · Judged: @2026-11-14T09:30');
  });

  it('DONE: the band is named as what the vendor sees, with its source; without one, "advice only"', async () => {
    await show(review());
    expect(host.querySelector('[data-testid="ai-vendor-sees"]')?.textContent).toBe('Vendor sees: advice only');
    await show(review({ result: result({ band: 'NEEDS_WORK' }) }));
    expect(host.querySelector('[data-testid="ai-vendor-sees"]')?.textContent).toBe('Vendor sees (from this score): Needs work');
    // A band this build does not know is not printed as a code.
    await show(review({ result: result({ band: 'EXCELLENT' }) }));
    expect(host.querySelector('[data-testid="ai-vendor-sees"]')?.textContent).toBe('Vendor sees: advice only');
  });

  it('DONE with score null: "No score" in place of the number; flaws, advice and note as sent', async () => {
    await show(review({ result: result({ score: null, layout: null, detail: 61, materials: null }) }));
    expect(host.querySelector('[data-testid="ai-score"]')?.textContent).toBe('No score');
    expect(body()).toContain('Layout—');
    expect(body()).toContain('Detail61 / 100');
    expect(body()).toContain('Hole · major');
    expect(body()).toContain('Arka yüzde delik var.');
  });

  it('SKIPPED: the reason; an unknown reason is printed as its code', async () => {
    await show(review({ status: 'SKIPPED', skipReason: 'EVIDENCE_GONE', result: null }));
    expect(body()).toContain('Not judged: the shoot photos are no longer kept');
    await show(review({ status: 'SKIPPED', skipReason: 'NEW_REASON', result: null }));
    expect(body()).toContain('Not judged: NEW_REASON');
  });

  it('FAILED: said as an alert, with the failure code as written and the attempts', async () => {
    await show(review({ status: 'FAILED', failureCode: 'AI_PROVIDER_ERROR', attempts: 3, result: null }));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('The judgement failed.');
    expect(alert?.querySelector('code')?.textContent).toBe('AI_PROVIDER_ERROR');
    expect(alert?.textContent).toContain('3 attempts');
    expect(host.querySelector('[data-testid="ai-score"]')).toBeNull();
  });

  it.each([
    ['PENDING', 'Result from @2026-11-14T09:30; a newer judgement is waiting.'],
    ['FAILED', 'Result from @2026-11-14T09:30; a newer judgement failed.'],
    ['SKIPPED', 'Result from @2026-11-14T09:30; a newer judgement was skipped.'],
  ] as const)('an older result under a newer %s row: both are shown, the result under its date', async (status, line) => {
    await show(review({ judgementId: 'j2', status, failureCode: status === 'FAILED' ? 'AI_TIMEOUT' : null, skipReason: status === 'SKIPPED' ? 'SUPERSEDED' : null, attempts: 2 }));
    expect(body()).toContain(line);
    expect(host.querySelector('[data-testid="ai-score"]')?.textContent).toBe('72 / 100');
    if (status === 'FAILED') expect(host.querySelector('[role="alert"] code')?.textContent).toBe('AI_TIMEOUT');
    if (status === 'PENDING') expect(host.querySelector('[role="status"]')?.textContent).toContain('Being judged.');
    if (status === 'SKIPPED') expect(body()).toContain('Not judged: a newer judgement took its place');
  });

  it('rule 19: a status this build does not know, or DONE without a result, is said and never shown as "no note"', async () => {
    await show(review({ status: 'REVOKED' as AdminAiReview['status'], result: null }));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Unknown judgement state: REVOKED');
    await show(review({ result: null }));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('The judgement is marked finished but its result could not be read.');
    expect(body()).not.toContain('No AI note yet.');
  });
});

describe('AiNoteCard: what it never does', () => {
  it('an unknown flaw or advice code is left out, never replaced by another sentence or printed as a key', async () => {
    await show(review({
      result: result({
        flaws: [{ code: 'NEW_FLAW', view: 'front', severity: 'major' }, { code: 'HOLE', view: 'inside', severity: 'major' }, { code: 'DARK_SIDE', view: 'left', severity: 'minor' }],
        advice: [{ code: 'NEW_ADVICE', params: {} }],
      }),
    }));
    expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['Dark side · minor · view: Left']);
    expect(body()).toContain('No advice.');
    expect(body()).not.toMatch(/NEW_FLAW|NEW_ADVICE|admin\.models|captureAdvice\.|captureReview\./);
  });

  it('holds one control only, "Refresh", which refetches; no approve, reject or re-judge button and no field', async () => {
    await show(review());
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Refresh']);
    expect(host.querySelectorAll('input, select, textarea, a')).toHaveLength(0);
    act(() => buttons[0]!.click());
    expect(refresh).toHaveBeenCalledTimes(1);
    await show(review(), { refreshing: true });
    expect(host.querySelector('button')?.disabled).toBe(true);
  });

  it('rule 21: the score changes the number and nothing else (same markup, classes and order at 5 and 95)', async () => {
    const markup = async (score: number) => {
      await show(review({ result: result({ score, layout: score, detail: score, materials: score }) }));
      return host.innerHTML.replaceAll(`${score} / 100`, 'N / 100');
    };
    expect(await markup(5)).toBe(await markup(95));
  });

  it('with a viewer on the page a flaw selects its render', async () => {
    const select = vi.fn();
    await show(review(), { onSelectView: select });
    const flaw = [...host.querySelectorAll('button')].find((b) => b.textContent === 'view: Back')!;
    act(() => flaw.click());
    expect(select).toHaveBeenCalledWith('back');
  });

  it('the note is plain text: markup in it is not rendered', async () => {
    await show(review({ result: result({ noteTr: '<img src=x onerror=alert(1)><b>kalın</b>' }) }));
    const note = host.querySelector('[lang="tr"]')!;
    expect(note.children).toHaveLength(0);
    expect(note.textContent).toBe('<img src=x onerror=alert(1)><b>kalın</b>');
  });
});

/** Coverage of `admin.models.ai.*`: every code the card can print has a text in both languages, with the same keys. */
describe('admin.models.ai locale coverage', () => {
  type Tree = { [key: string]: string | Tree };
  const leaves = (tree: Tree, prefix = ''): Record<string, string> =>
    Object.entries(tree).reduce<Record<string, string>>((out, [key, value]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      return typeof value === 'string' ? { ...out, [path]: value } : { ...out, ...leaves(value, path) };
    }, {});
  const placeholders = (value: string) => [...value.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();
  const base = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, '');
  const ai = { tr: leaves((tr as unknown as { admin: { models: { ai: Tree } } }).admin.models.ai), en: leaves((en as unknown as { admin: { models: { ai: Tree } } }).admin.models.ai) };

  it('tr and en have the same keys and placeholders, none blank', () => {
    expect(Object.keys(ai.tr).map(base).sort()).toEqual(Object.keys(ai.en).map(base).sort());
    for (const [key, value] of Object.entries(ai.en)) {
      expect(value.trim(), key).not.toBe('');
      expect(ai.tr[key]?.trim(), key).not.toBe('');
      expect(placeholders(ai.tr[key] ?? ''), key).toEqual(placeholders(value));
    }
  });

  it('has the 12 flaws, 2 severities, 4 skip reasons, both triggers and the three part scores', () => {
    for (const lang of ['tr', 'en'] as const) {
      expect(Object.keys(ai[lang]).filter((key) => key.startsWith('flaw.')).sort()).toEqual(CAPTURE_FLAW_CODES.map((code) => `flaw.${code}`).sort());
      expect(Object.keys(ai[lang]).filter((key) => key.startsWith('severity.')).sort()).toEqual(CAPTURE_FLAW_SEVERITIES.map((s) => `severity.${s}`).sort());
      expect(Object.keys(ai[lang]).filter((key) => key.startsWith('skip.')).sort()).toEqual(['skip.ASSET_DECIDED', 'skip.EVIDENCE_GONE', 'skip.NOT_REVIEWABLE', 'skip.SUPERSEDED']);
      for (const key of ['trigger.AUTO', 'trigger.ADMIN', 'part.layout', 'part.detail', 'part.materials', 'older.PENDING', 'older.FAILED', 'older.SKIPPED', 'older.OTHER']) expect(ai[lang], key).toHaveProperty([key]);
    }
  });

  it('the fixed sentence and the hint are the spec\'s', () => {
    expect(ai.tr.disclaimer).toBe('Bu not yapay zekânın görüşüdür; hiçbir şeye karar vermez. Onay ve ret sizin kararınızdır.');
    expect(ai.en.disclaimer).toBe("This note is the AI's opinion and decides nothing. Approving or rejecting is your decision.");
    expect(ai.en.scoreHint).toBe('One judgement can be several points off.');
  });

  it('every key of the namespace is used by the card (no dead text)', async () => {
    const source = (await import('./AiNoteCard.tsx?raw')).default as string;
    for (const key of Object.keys(ai.en).map(base)) {
      const [head] = key.split('.');
      const dynamic = ['flaw', 'severity', 'skip', 'trigger', 'part', 'older'].includes(head!) && key.includes('.');
      expect(source.includes(dynamic ? `admin.models.ai.${head}.` : `admin.models.ai.${key}`), key).toBe(true);
    }
  });
});
