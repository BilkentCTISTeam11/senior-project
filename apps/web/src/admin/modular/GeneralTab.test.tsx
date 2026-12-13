// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import type { ModularValidateResult } from '../modular.api';
import { detail } from '../modular.fixtures';
import { activePreconditions, GeneralTab } from './GeneralTab';
import { click, tMock } from './testUtils';

const validateResult = (): ModularValidateResult => ({
  systemId: 's',
  status: 'DRAFT',
  currentRev: 1,
  issues: ['preset-overlap:straight'],
  presets: [{ key: 'straight', ok: true, reasons: [], bounds: null, modules: [{ itemId: 'm0', moduleKey: 'a', x: 0, z: 0, rotationY: 0, mapped: true }, { itemId: 'm1', moduleKey: 'b', x: 1, z: 0, rotationY: 0, mapped: false }] }],
  coverage: [
    { moduleKey: 'a', finishKey: 'dove', state: 'mapped', problems: ['hidden'] },
    { moduleKey: 'b', finishKey: 'dove', state: 'missing' },
  ],
  retired: [],
});
const mocks = vi.hoisted(() => ({
  readOnly: false,
  update: { mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false, error: null as unknown },
  validate: { mutate: vi.fn(), isPending: false, isError: false, data: undefined as unknown },
}));
vi.mock('../modular.api', () => ({ useUpdateModularSystem: () => mocks.update, useValidateModularSystem: () => mocks.validate }));
vi.mock('../../api/client', async () => (await import('./testClientMock')).clientMock);
vi.mock('../access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const render = (status: 'DRAFT' | 'ACTIVE' | 'HIDDEN') => act(() => root.render(<GeneralTab system={detail({ status })} defaultFinish="dove" />));
const button = (text: string, scope: ParentNode = host) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');

beforeEach(() => {
  mocks.readOnly = false;
  mocks.update.mutate.mockReset();
  mocks.update.reset.mockReset();
  mocks.update.error = null;
  mocks.update.isError = false;
  mocks.validate.mutate.mockReset();
  mocks.validate.data = validateResult();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('Yayınla opens a modal that first lists the ACTIVE preconditions (labelled a preview), then PATCHes ACTIVE', () => {
  render('DRAFT');
  click(button('admin.modular.general.actions.publish'));
  expect(mocks.validate.mutate).toHaveBeenCalled();
  const modal = dialog()!;
  const list = modal.querySelector('[data-testid="preconditions"]')!;
  expect(list.textContent).toContain('admin.modular.general.preconditionsPreview');
  expect(list.textContent).toContain('admin.modular.reasons.payload');
  expect(list.textContent).toContain('admin.modular.reasons.coverage');
  expect(list.textContent).toContain('admin.modular.reasons.hidden');
  click(button('admin.modular.general.actions.publish', modal));
  expect(mocks.update.mutate.mock.calls[0]![0]).toEqual({ contentVersion: 3, status: 'ACTIVE' });
});

it('Yeniden yayınla (HIDDEN) also runs the preconditions', () => {
  render('HIDDEN');
  click(button('admin.modular.general.actions.republish'));
  expect(mocks.validate.mutate).toHaveBeenCalled();
  expect(dialog()!.querySelector('[data-testid="preconditions"]')).not.toBeNull();
});

it('Gizle (ACTIVE → HIDDEN) needs no preconditions and never calls validate', () => {
  render('ACTIVE');
  click(button('admin.modular.general.actions.hide'));
  expect(mocks.validate.mutate).not.toHaveBeenCalled();
  expect(dialog()!.querySelector('[data-testid="preconditions"]')).toBeNull();
  click(button('admin.modular.general.actions.hide', dialog()!));
  expect(mocks.update.mutate.mock.calls[0]![0]).toEqual({ contentVersion: 3, status: 'HIDDEN' });
});

it('lists the reasons of a refused MODULAR_STATUS_INVALID as lines in the modal', () => {
  mocks.update.isError = true;
  mocks.update.error = new ApiError({ statusCode: 422, code: 'MODULAR_STATUS_INVALID', message: 'x', details: { reasons: ['coverage:straight', 'footprint:b:dove'] } });
  render('DRAFT');
  click(button('admin.modular.general.actions.publish'));
  const reasons = dialog()!.querySelector('ul[aria-label="admin.modular.general.reasons"]')!;
  expect([...reasons.querySelectorAll('li')].length).toBe(2);
  expect(reasons.textContent).toContain('admin.modular.reasons.footprint');
});

it('a read-only role cannot confirm', () => {
  mocks.readOnly = true;
  render('DRAFT');
  expect(button('admin.modular.general.actions.publish').matches(':disabled')).toBe(true);
});

it('activePreconditions words the server rules from a validate result', () => {
  expect(activePreconditions({ currentRev: null }, validateResult(), 'dove')).toEqual(['no-revision']);
  expect(activePreconditions({ currentRev: 1 }, validateResult(), 'dove')).toEqual(['payload:preset-overlap:straight', 'coverage:straight', 'hidden:a:dove']);
});

it('MOD-9c: shows the kind read-only (no control to change it)', () => {
  act(() => root.render(<GeneralTab system={detail({ kind: 'STORAGE' })} />));
  expect(host.querySelector('[data-testid="system-kind"]')!.textContent).toBe('admin.modular.kinds.STORAGE');
  expect(host.querySelector('[data-testid="system-kind"]')!.closest('dd, div')!.querySelector('input, select')).toBeNull();
});
