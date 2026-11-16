// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { detail, row, storageDraft, validDraft } from '../modular.fixtures';
import { click, tMock, type } from './testUtils';
import { ModulesTab } from './ModulesTab';

const mocks = vi.hoisted(() => ({ revPayload: null as unknown, readOnly: false, save: vi.fn(), pending: false }));
vi.mock('../modular.api', () => ({
  useCreateModularRevision: () => ({ mutate: mocks.save, isPending: mocks.pending }),
  useModularRevisionPayload: () => ({ data: mocks.revPayload, isPending: false }),
}));
vi.mock('../../api/client', async () => (await import('./testClientMock')).clientMock);
vi.mock('../access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const system = detail();
const render = (s = system) => act(() => root.render(<ModulesTab system={s} />));
const q = <T extends Element>(selector: string) => host.querySelector<T>(selector)!;
const byText = (selector: string, text: string) => [...host.querySelectorAll<HTMLElement>(selector)].find((e) => e.textContent?.includes(text));
const label = (key: string, scope: ParentNode = host) => scope.querySelector<HTMLInputElement>(`[aria-label^="admin.modular.modules.${key}"]`)!;
const saveButton = () => byText('button', 'admin.modular.modules.save')! as HTMLButtonElement;
const jsonText = () => {
  click(byText('button', 'admin.modular.modules.views.json'));
  return q<HTMLTextAreaElement>('textarea');
};
const toForm = () => click(byText('button', 'admin.modular.modules.views.form'));
const toJson = () => click(byText('button', 'admin.modular.modules.views.json'));

beforeEach(() => {
  mocks.readOnly = false;
  mocks.pending = false;
  mocks.save.mockReset();
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('a form edit shows in the JSON view (cm → m, rounded to 1e-4) and a JSON edit shows in the form', () => {
  type(label('width', q('[data-testid="module-1"]')), '80.55');
  const json = JSON.parse(jsonText().value);
  expect(json.payloadVersion).toBe(1);
  expect(json.modules[1].footprint.w).toBe(0.8055);
  // The connector moved with the footprint (recomputed by the engine's table, never by the UI).
  expect(json.modules[1].connectors.find((c: { key: string }) => c.key === 'r').x).toBe(0.40275);

  type(q('textarea'), JSON.stringify({ ...json, rules: { maxModules: 8, openEnd: 'BLOCK' } }, null, 2));
  toForm();
  expect(label('openEnd').value).toBe('BLOCK');
  // MOD-7 7a-1: ALLOW (an armless series) round-trips through the form too.
  toJson();
  type(q('textarea'), JSON.stringify({ ...json, rules: { maxModules: 8, openEnd: 'ALLOW' } }, null, 2));
  toForm();
  expect(label('openEnd').value).toBe('ALLOW');
  expect([...label('openEnd').querySelectorAll('option')].map((o) => o.value)).toEqual(['WARN', 'BLOCK', 'ALLOW']);
});

it('shows the line and column of a JSON syntax error and keeps save disabled', () => {
  type(jsonText(), '{\n  "payloadVersion": 1,\n  "modules": }');
  expect(q('[role="alert"]').textContent).toContain('{"line":3,"column":14}');
  expect(saveButton().disabled).toBe(true);
});

it('the nudge moves only z of a LEFT/RIGHT connector; a FRONT connector has no nudge', () => {
  const before = JSON.parse(jsonText().value).modules[1].connectors.find((c: { key: string }) => c.key === 'r');
  toForm();
  type(q<HTMLInputElement>('[data-testid="connector-1-r"] input'), '4');
  const after = JSON.parse(jsonText().value).modules[1].connectors.find((c: { key: string }) => c.key === 'r');
  expect(after.x).toBe(before.x);
  expect(after.z).toBeCloseTo(before.z + 0.04, 10);
  // Over the limit: clamped to +10 cm.
  toForm();
  type(q<HTMLInputElement>('[data-testid="connector-1-r"] input'), '40');
  expect(JSON.parse(jsonText().value).modules[1].connectors.find((c: { key: string }) => c.key === 'r').z).toBeCloseTo(before.z + 0.1, 10);
});

it('client-side validation blocks save, and a valid draft posts {baseRev, payload}', () => {
  const broken = { ...validDraft(), presets: [{ key: 'straight', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['a', 'nope'] }] };
  type(jsonText(), JSON.stringify(broken));
  expect(saveButton().disabled).toBe(true);
  click(saveButton());
  expect(mocks.save).not.toHaveBeenCalled();
  expect(host.textContent).toContain('admin.modular.reasons.preset-module');

  type(q('textarea'), JSON.stringify(validDraft()));
  expect(saveButton().disabled).toBe(false);
  click(saveButton());
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0]![0]).toEqual({ baseRev: 1, payload: validDraft() });
});

it('the first revision posts baseRev null', () => {
  act(() => root.unmount());
  root = createRoot(host);
  render(detail({ currentRev: null, currentRevision: null, revisions: [] }));
  type(jsonText(), JSON.stringify(validDraft()));
  click(saveButton());
  expect(mocks.save.mock.calls[0]![0].baseRev).toBeNull();
});

it('pre-checks footprints against the mapped products before saving', () => {
  act(() => root.unmount());
  root = createRoot(host);
  render(detail({ mapping: [row('b', 'dove', 'p2', 0.7, 1)] }));
  expect(host.textContent).not.toContain('admin.modular.modules.breaks');
  type(label('width', q('[data-testid="module-1"]')), '80');
  expect(host.textContent).toContain('admin.modular.modules.breaks');
  expect(host.textContent).toContain('"module":"b"');
  expect(host.textContent).toContain('"dw":-10');
});

it('shows payload reasons next to the row they name and offers the latest revision on a conflict', () => {
  mocks.save.mockImplementationOnce((_v, o) => o.onError(new ApiError({ statusCode: 422, code: 'MODULAR_PAYLOAD_INVALID', message: 'x', details: { reasons: ['footprint:b:dove'] } })));
  click(saveButton());
  expect(q('[data-testid="module-1"]').textContent).toContain('admin.modular.reasons.footprint');
  expect(q('[data-testid="module-0"]').textContent).not.toContain('admin.modular.reasons.footprint');

  mocks.save.mockImplementationOnce((_v, o) => o.onError(new ApiError({ statusCode: 409, code: 'MODULAR_REVISION_CONFLICT', message: 'x', details: { currentRev: 2 } })));
  click(saveButton());
  expect(byText('button', 'admin.modular.modules.loadLatest')).toBeTruthy();
});

it('keeps an unsaved draft per system in localStorage and restores it', () => {
  type(label('width', q('[data-testid="module-1"]')), '99');
  const stored = JSON.parse(window.localStorage.getItem(`renoda.modular.draft.${system.id}`)!);
  expect(stored.baseRev).toBe(1);
  act(() => root.unmount());
  root = createRoot(host);
  render();
  expect(host.textContent).toContain('admin.modular.modules.restored');
  expect(label('width', q('[data-testid="module-1"]')).value).toBe('99');
});

it('a read-only role sees the editor but every control sits in a disabled fieldset', () => {
  mocks.readOnly = true;
  render();
  expect(saveButton().matches(':disabled')).toBe(true);
  expect(label('key', q('[data-testid="module-0"]')).matches(':disabled')).toBe(true);
  expect(q('[data-testid="module-0"]').closest('fieldset')?.disabled).toBe(true);
  // Reading controls stay live: the view toggle.
  expect((byText('button', 'admin.modular.modules.views.json') as HTMLButtonElement).matches(':disabled')).toBe(false);
});

it('the chain field keeps a typed comma: `a,` stays and `a,b` becomes the chain [a, b]', () => {
  const chain = () => q<HTMLInputElement>('[aria-label^="admin.modular.modules.chain"]');
  type(chain(), 'a,');
  expect(chain().value).toBe('a,');
  type(chain(), 'a,b');
  expect(chain().value).toBe('a,b');
  expect(JSON.parse(jsonText().value).presets[0].chain).toEqual(['a', 'b']);
  toForm();
  expect(chain().value).toBe('a, b');
});

it('the nudge field accepts a typed minus sign and a negative value', () => {
  const input = () => q<HTMLInputElement>('[data-testid="connector-1-r"] input');
  type(input(), '-');
  expect(input().value).toBe('-');
  type(input(), '-0.3');
  expect(input().value).toBe('-0.3');
});

it('"Bundan başla" copies a past revision into the draft and keeps the loaded baseRev', () => {
  const rev1 = { ...validDraft(), rules: { maxModules: 5, openEnd: 'BLOCK' } };
  mocks.revPayload = rev1;
  const two = detail({ currentRev: 2, revisions: [{ rev: 2, createdAt: '2026-11-03T10:00:00.000Z' }, { rev: 1, createdAt: '2026-11-02T10:00:00.000Z' }], currentRevision: { rev: 2, payloadVersion: 1, payload: validDraft() as never, createdAt: '2026-11-03T10:00:00.000Z', createdById: 'u' } });
  act(() => root.unmount());
  root = createRoot(host);
  render(two);
  const views = [...host.querySelectorAll<HTMLElement>('li button')].filter((b) => b.textContent === 'admin.modular.modules.view');
  click(views[1]);
  click(byText('button', 'admin.modular.modules.startFrom'));
  expect(label('maxModules').value).toBe('5');
  click(saveButton());
  expect(mocks.save.mock.calls[0]![0]).toEqual({ baseRev: 2, payload: rev1 });
  mocks.revPayload = null;
});

it('MOD-9c: a sofa system offers the sofa types; a storage system only Ünite / Köşe ünite and adds units', () => {
  const types = () => [...label('type', q('[data-testid="module-0"]')).querySelectorAll('option')].map((o) => o.value);
  expect(types()).toEqual(['ARM_LEFT', 'ARM_RIGHT', 'ARMLESS', 'CORNER', 'CORNER_SOFA_LEFT', 'CORNER_SOFA_RIGHT', 'CHAISE', 'CONSOLE', 'OTTOMAN']);
  act(() => root.unmount());
  root = createRoot(host);
  const storage = detail({ kind: 'STORAGE', currentRevision: { rev: 1, payloadVersion: 1, payload: storageDraft() as never, createdAt: '2026-11-02T10:00:00.000Z', createdById: 'u1' } });
  render(storage);
  expect(types()).toEqual(['UNIT', 'CORNER_UNIT']);
  expect([...label('type', q('[data-testid="module-0"]')).querySelectorAll('option')].map((o) => o.textContent)).toEqual(['admin.modular.moduleTypes.UNIT', 'admin.modular.moduleTypes.CORNER_UNIT']);
  expect(label('profile', q('[data-testid="module-0"]')).value).toBe('storage');
  expect(saveButton().disabled).toBe(false);
  click(byText('button', 'admin.modular.modules.addModule'));
  const added = JSON.parse(jsonText().value).modules[3];
  expect(added.moduleType).toBe('UNIT');
  expect(added.connectors.map((c: { profile: string }) => c.profile)).toEqual(['storage', 'storage']);
});

it('MOD-9c: a sofa type in a storage system is a client-side reason (save stays disabled)', () => {
  act(() => root.unmount());
  root = createRoot(host);
  const draft = storageDraft();
  draft.modules[1] = { ...draft.modules[1]!, moduleType: 'ARMLESS' };
  render(detail({ kind: 'STORAGE', currentRevision: { rev: 1, payloadVersion: 1, payload: draft as never, createdAt: '2026-11-02T10:00:00.000Z', createdById: 'u1' } }));
  expect(saveButton().disabled).toBe(true);
  // The stored outside type is still shown as the select's value.
  expect(label('type', q('[data-testid="module-1"]')).value).toBe('ARMLESS');
});
