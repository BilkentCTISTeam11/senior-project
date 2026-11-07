// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { ModularCandidate } from '../modular.api';
import { detail, row } from '../modular.fixtures';
import { type PickedInfo, MappingTab } from './MappingTab';
import type { ChangeSet } from '../modular.logic';
import { click, tMock } from './testUtils';

const candidate = (id: string, width: number, depth = 1, extra: Partial<ModularCandidate> = {}): ModularCandidate => ({
  id, name: `Aday ${id}`, status: 'ACTIVE', width, depth, price: 500, thumbnailUrl: null, glbUrl: null, mobileGlbUrl: null, variants: [], ...extra,
});
const mocks = vi.hoisted(() => ({ readOnly: false, save: vi.fn(), items: [] as ModularCandidate[] }));
vi.mock('../modular.api', () => ({
  usePutModularMapping: () => ({ mutate: mocks.save, isPending: false }),
  useModularCandidates: () => ({ data: { items: mocks.items, total: mocks.items.length, page: 1, pageSize: 50 }, isPending: false, isError: false }),
}));
vi.mock('../../api/client', async () => (await import('./testClientMock')).clientMock);
vi.mock('../access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const baseMapping = () => [row('a', 'dove', 'p1', 1.4, 1), row('b', 'dove', 'p2', 0.7, 1), row('c', 'dove', 'p3', 1.482, 1), row('old', 'dove', 'p9', 1, 1)];
function Host({ mapping }: { mapping: ReturnType<typeof baseMapping> }) {
  const [pending, setPending] = useState<ChangeSet>(new Map());
  const [info, setInfo] = useState<Map<string, PickedInfo>>(new Map());
  return <MappingTab system={detail({ mapping })} edits={{ pending, setPending, info, setInfo }} />;
}
const render = (mapping = baseMapping()) => act(() => root.render(<Host mapping={mapping} />));
const cell = (k: string) => host.querySelector<HTMLElement>(`[data-cell="${k}"]`)!;
const inCell = (k: string, text: string) => [...cell(k).querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text);
const count = () => host.querySelector('[data-testid="pending-count"]')!.textContent;
const saveButton = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'admin.modular.mapping.save')!;
const pick = (k: string, productId: string) => {
  click(inCell(k, 'admin.modular.mapping.pick') ?? inCell(k, 'admin.modular.mapping.change'));
  click(host.querySelector(`[data-candidate="${productId}"] button`));
};

beforeEach(() => {
  mocks.readOnly = false;
  mocks.save.mockReset();
  mocks.items = [candidate('p5', 0.7), candidate('p6', 0.782)];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('shows each mapped product with its footprint delta, green within 1 cm and red beyond it', () => {
  expect(cell('b|dove').querySelector('[data-delta]')!.textContent).toBe('Δ 0 / 0 cm');
  expect(cell('b|dove').querySelector('[data-delta]')!.className).toContain('1a8552');
  expect(cell('c|dove').querySelector('[data-delta]')!.textContent).toBe('Δ +8.2 / 0 cm');
  expect(cell('c|dove').querySelector('[data-delta]')!.className).toContain('danger');
  expect(cell('b|linen').textContent).toContain('—');
});

it('the picker shows width × depth and the delta to the module before saving', () => {
  click(inCell('b|linen', 'admin.modular.mapping.pick'));
  expect(host.querySelector('[data-candidate="p5"]')!.textContent).toContain('70 × 100 cm');
  expect(host.querySelector('[data-candidate="p5"]')!.textContent).toContain('Δ 0 / 0 cm');
  expect(host.querySelector('[data-candidate="p6"]')!.textContent).toContain('Δ +8.2 / 0 cm');
  expect(host.querySelector('[data-candidate="p6"]')!.textContent).toContain('admin.modular.mapping.wrongFootprint');
});

it('sends only the changes, not the unchanged rows', () => {
  pick('b|linen', 'p5');
  click(inCell('a|dove', 'admin.modular.mapping.remove'));
  expect(count()).toContain('"count":2');
  click(saveButton());
  expect(mocks.save.mock.calls[0]![0]).toEqual({
    contentVersion: 3,
    set: [{ moduleKey: 'b', finishKey: 'linen', productId: 'p5', variantId: null }],
    remove: [{ moduleKey: 'a', finishKey: 'dove' }],
  });
});

it('collapses a set and a remove on the same key, and an undo of a remove', () => {
  pick('b|linen', 'p5');
  click(inCell('b|linen', 'admin.modular.mapping.remove'));
  expect(count()).toContain('"count":0');
  expect(saveButton().disabled).toBe(true);
  click(inCell('a|dove', 'admin.modular.mapping.remove'));
  expect(count()).toContain('"count":1');
  click(inCell('a|dove', 'admin.modular.mapping.undo'));
  expect(count()).toContain('"count":0');
});

it('marks the cell named by {index, reason} and leaves the change set pending', () => {
  pick('b|linen', 'p6');
  mocks.save.mockImplementationOnce((_body, o) => o.onError(new ApiError({ statusCode: 422, code: 'MODULAR_MAPPING_INVALID', message: 'x', details: { entries: [{ index: 0, reason: 'footprint', dw: 8.2, dd: 0 }] } })));
  click(saveButton());
  expect(cell('b|linen').querySelector('[role="alert"]')!.textContent).toContain('admin.modular.reasons.footprint');
  expect(cell('b|linen').textContent).toContain('+8.2');
  expect(host.querySelector('ul[aria-label="admin.modular.mapping.banner"]')).toBeNull();
  expect(count()).toContain('"count":1');
});

it('shows a banner for a commit-time refusal without an index', () => {
  pick('b|linen', 'p5');
  mocks.save.mockImplementationOnce((_body, o) => o.onError(new ApiError({ statusCode: 422, code: 'MODULAR_MAPPING_INVALID', message: 'x', details: { entries: [{ reason: 'taken' }] } })));
  click(saveButton());
  expect(host.querySelector('ul[aria-label="admin.modular.mapping.banner"]')!.textContent).toContain('admin.modular.reasons.taken');
  expect(host.querySelectorAll('[data-cell] [role="alert"]').length).toBe(0);
  expect(count()).toContain('"count":1');
});

it('rebases the pending changes when the server state reloads after a 409', () => {
  pick('b|linen', 'p5');
  click(inCell('a|dove', 'admin.modular.mapping.remove'));
  expect(count()).toContain('"count":2');
  // Elsewhere: b×linen was set to the same product and a×dove was already removed.
  render([row('b', 'linen', 'p5', 0.7, 1), row('b', 'dove', 'p2', 0.7, 1), row('c', 'dove', 'p3', 1.482, 1), row('old', 'dove', 'p9', 1, 1)]);
  expect(count()).toContain('"count":0');
});

it('a retired-key row only offers Kaldır, which is sent as a remove', () => {
  const retired = host.querySelector('[data-retired="old|dove"]')!;
  expect(retired.textContent).toContain('admin.modular.mapping.retiredBadge');
  expect([...retired.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['admin.modular.mapping.remove']);
  click(retired.querySelector('button'));
  click(saveButton());
  expect(mocks.save.mock.calls[0]![0]).toMatchObject({ set: [], remove: [{ moduleKey: 'old', finishKey: 'dove' }] });
});

it('a read-only role sees the grid but its write controls are disabled', () => {
  mocks.readOnly = true;
  render();
  expect(inCell('b|linen', 'admin.modular.mapping.pick')!.matches(':disabled')).toBe(true);
  expect(saveButton().matches(':disabled')).toBe(true);
  expect(cell('b|dove').querySelector('[data-delta]')).not.toBeNull();
});

it('the picker takes focus on open, keeps Tab inside and returns focus to its opener', () => {
  const opener = inCell('b|linen', 'admin.modular.mapping.pick')!;
  opener.focus();
  click(opener);
  const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(document.activeElement).toBe(dialog.querySelector('input'));
  const buttons = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input, select')];
  buttons[buttons.length - 1]!.focus();
  const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  act(() => void window.dispatchEvent(tab));
  expect(tab.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(buttons[0]);
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
});
