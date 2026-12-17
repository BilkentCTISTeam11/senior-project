// @vitest-environment jsdom
import { act } from 'react';
import type * as ReactQuery from '@tanstack/react-query';
import type * as ReactRouter from 'react-router';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type * as ProductsApi from '../../admin/products.api';
import { AdminModelDetailPage } from './AdminModelDetailPage';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  pending: false,
  isError: false,
  saveError: null as Error | null,
  saved: false,
  decide: vi.fn(),
  decideError: null as Error | null,
  save: vi.fn(),
  asset: {} as Record<string, unknown>,
}));
vi.mock('../../api/client', () => ({ api: vi.fn(), isApiError: (e: unknown) => e instanceof Error && 'code' in e }));
const apiError = (code: string, statusCode: number) => Object.assign(new Error(code), { code, statusCode });
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof ReactQuery>()),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../admin/products.api', async (original) => ({
  ...(await original<typeof ProductsApi>()),
  useAssetDetail: () => ({ data: mocks.asset, isPending: false, isError: false }),
  useAssetDecision: () => ({ mutate: mocks.decide, isPending: false, isError: mocks.decideError !== null, error: mocks.decideError, variables: undefined }),
  useSetAssetRecess: () => ({ mutate: mocks.save, isPending: mocks.pending, isError: mocks.isError, error: mocks.saveError, isSuccess: mocks.saved }),
}));
vi.mock('../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
vi.mock('react-router', async (original) => ({ ...(await original<typeof ReactRouter>()), useParams: () => ({ id: 'a1' }) }));
vi.mock('../../admin/components/AdminPage', () => ({
  AdminPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// `i18n` is what the capture components read (OC-09 D7); with a `t` that echoes keys they find no text and render no label.
vi.mock('react-i18next', () => {
  const t = (key: string, o?: Record<string, unknown>) => (o?.value ? `${key}:${o.value}` : key);
  return { useTranslation: () => ({ t, i18n: { language: 'tr', exists: () => true, t } }) };
});
// The photo and pre-check cards load their own data (their tests: model/EvidencePhotosCard.test.tsx, model/PrecheckHistoryCard.test.tsx).
vi.mock('./model/EvidencePhotosCard', () => ({ EvidencePhotosCard: () => <div data-testid="evidence-card" /> }));
vi.mock('./model/PrecheckHistoryCard', () => ({ PrecheckHistoryCard: () => <div data-testid="precheck-card" /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asset = (extra: Record<string, unknown> = {}) => ({
  id: 'a1', version: 2, tier: 'TIER3_VENDOR_SCAN', status: 'VALIDATED', fileSize: 1, triangleCount: 1, createdAt: '2026-10-27T10:00:00.000Z',
  updatedAt: '2026-10-27T10:00:00.000Z', previewUrl: null, boundsWidth: 0.6, boundsDepth: 0.5, boundsHeight: 0.3, rejectionReason: null,
  recessDepth: null, recessShape: null, versions: [], modelRequest: null, comparison: null,
  product: { id: 'p', name: 'Evye', slug: 'evye', width: 0.6, depth: 0.5, height: 0.3, anchorType: 'SURFACE', fixtureType: 'NONE', vendor: { id: 'v', companyName: 'V' } },
  ...extra,
});
let root: Root;
let host: HTMLDivElement;
const render = () => act(() => root.render(<MemoryRouter><AdminModelDetailPage /></MemoryRouter>));
const q = (s: string) => host.querySelector<HTMLInputElement>(s)!;
const radio = (mode: string) => q(`input[type="radio"][value="${mode}"]`);
const rect = () => q('[data-testid="asset-recess"] input[type="checkbox"]');
const depth = () => host.querySelector<HTMLInputElement>('[data-testid="asset-recess"] input[inputmode="decimal"]')!;
const save = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="asset-recess"] button')].find((b) => b.textContent === 'common.save')!;
const reset = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="asset-recess"] button')].find((b) => b.textContent === 'assetRecess.reset')!;
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  mocks.readOnly = mocks.pending = mocks.isError = mocks.saved = false;
  mocks.saveError = mocks.decideError = null;
  mocks.save.mockClear();
  mocks.decide.mockClear();
  mocks.asset = asset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('distinguishes inherit (null) from explicit ordinary 0 and sends the revision', () => {
  expect(radio('inherit').checked).toBe(true);
  expect(save().disabled).toBe(true);
  act(() => radio('ordinary').click());
  act(() => save().click());
  expect(mocks.save).toHaveBeenLastCalledWith({ id: 'a1', recessDepth: 0, recessShape: null, expectedUpdatedAt: '2026-10-27T10:00:00.000Z' });
});

it('saves a positive depth only with the rectangular flange assertion and inside the measured height', () => {
  act(() => radio('recessed').click());
  type(depth(), '0,2');
  expect(save().disabled).toBe(true); // flange not asserted
  expect(host.textContent).toContain('assetRecess.needsRectangle');
  act(() => rect().click());
  expect(save().disabled).toBe(false);
  type(depth(), '0.3');
  expect(save().disabled).toBe(true); // equals the measured height
  type(depth(), '1.6');
  expect(save().disabled).toBe(true);
  type(depth(), 'abc');
  expect(save().disabled).toBe(true);
  type(depth(), '0,25');
  act(() => save().click());
  expect(mocks.save).toHaveBeenLastCalledWith({ id: 'a1', recessDepth: 0.25, recessShape: 'RECTANGLE', expectedUpdatedAt: '2026-10-27T10:00:00.000Z' });
});

it('CV2-04g: a circular flange is its own assertion, exclusive with the rectangle, and saved as CIRCLE', () => {
  mocks.asset = asset({ boundsHeight: 0.068 });
  render();
  const circle = () => host.querySelectorAll<HTMLInputElement>('[data-testid="asset-recess"] input[type="checkbox"]')[1]!;
  act(() => radio('recessed').click());
  type(depth(), '0,065');
  act(() => circle().click());
  expect(circle().checked).toBe(true);
  expect(rect().checked).toBe(false);
  expect(save().disabled).toBe(false);
  act(() => rect().click()); // choosing the rectangle clears the circle
  expect(circle().checked).toBe(false);
  act(() => circle().click());
  act(() => save().click());
  expect(mocks.save).toHaveBeenLastCalledWith({ id: 'a1', recessDepth: 0.065, recessShape: 'CIRCLE', expectedUpdatedAt: '2026-10-27T10:00:00.000Z' });
});

it('CV2-04g: a stored CIRCLE asset loads with the circle assertion set and no change is dirty', () => {
  mocks.asset = asset({ boundsHeight: 0.068, recessDepth: 0.065, recessShape: 'CIRCLE' });
  render();
  const boxes = host.querySelectorAll<HTMLInputElement>('[data-testid="asset-recess"] input[type="checkbox"]');
  expect([boxes[0]!.checked, boxes[1]!.checked]).toEqual([false, true]);
  expect(save().disabled).toBe(true);
});

it('refuses a positive depth without measured bounds and loads the stored values', () => {
  mocks.asset = asset({ boundsHeight: null, recessDepth: 0.2, recessShape: 'RECTANGLE' });
  render();
  expect(radio('recessed').checked).toBe(true);
  expect(depth().value).toBe('0.2');
  expect(rect().checked).toBe(true);
  expect(host.textContent).toContain('assetRecess.noBounds');
  type(depth(), '0.1');
  expect(save().disabled).toBe(true);
});

it('reset drops the draft; a new revision re-reads the server row', () => {
  expect(reset().disabled).toBe(true); // nothing edited yet
  act(() => radio('ordinary').click());
  expect(reset().disabled).toBe(false);
  act(() => reset().click());
  expect(radio('inherit').checked).toBe(true);
  act(() => radio('ordinary').click());
  mocks.asset = asset({ recessDepth: 0.2, recessShape: 'RECTANGLE', updatedAt: '2026-10-27T10:00:05.000Z' });
  render();
  expect(radio('recessed').checked).toBe(true);
  expect(depth().value).toBe('0.2');
});

it('is available for ADMIN_REVIEW and VALIDATED but hidden for every other status', () => {
  for (const status of ['ADMIN_REVIEW', 'VALIDATED']) {
    mocks.asset = asset({ status });
    render();
    expect(host.querySelector('[data-testid="asset-recess"]')).not.toBeNull();
  }
  for (const status of ['PENDING', 'CONVERTING', 'VALIDATING', 'FAILED', 'REJECTED']) {
    mocks.asset = asset({ status });
    render();
    expect(host.querySelector('[data-testid="asset-recess"]'), status).toBeNull();
  }
});

it('disables the controls while saving and for a read-only admin role, shows a failed save', () => {
  mocks.pending = true;
  render();
  expect(radio('ordinary').matches(':disabled')).toBe(true);
  expect(save().disabled).toBe(true);
  mocks.pending = false;
  mocks.readOnly = true;
  render();
  expect(radio('ordinary').closest('fieldset')?.disabled).toBe(true);
  expect(radio('ordinary').matches(':disabled')).toBe(true);
  mocks.readOnly = false;
  mocks.isError = true;
  mocks.saveError = apiError('ASSET_REVISION_STALE', 409);
  render();
  expect(host.querySelector('[data-testid="asset-recess"] [role="alert"]')?.textContent).toBe('apiErrors.ASSET_REVISION_STALE');
});

it('T-4: shows the real RECESS_INVALID text when a save is refused', () => {
  mocks.isError = true;
  mocks.saveError = apiError('RECESS_INVALID', 400);
  render();
  expect(host.querySelector('[data-testid="asset-recess"] [role="alert"]')?.textContent).toBe('apiErrors.RECESS_INVALID');
});

it('R-01/F-01: approve sends the reviewed revision and a refused approval shows its real reason', () => {
  mocks.asset = asset({ status: 'ADMIN_REVIEW' });
  render();
  const approve = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'admin.models.approve')!;
  act(() => approve.click());
  expect(mocks.decide).toHaveBeenCalledWith({ id: 'a1', action: 'approve', expectedUpdatedAt: '2026-10-27T10:00:00.000Z' });
  for (const code of ['RECESS_INVALID', 'ASSET_REVISION_STALE']) {
    mocks.decideError = apiError(code, code === 'RECESS_INVALID' ? 400 : 409);
    render();
    expect(host.textContent).toContain(`apiErrors.${code}`);
    expect(host.textContent).not.toContain('admin.decision.failed');
  }
});

it('R-08/R-04: rejects hex and exponent depths, accepts a decimal comma, and describes the field', () => {
  act(() => radio('recessed').click());
  act(() => rect().click());
  expect(host.querySelector('[data-testid="asset-recess"] [role="alert"]')).toBeNull();
  expect(host.textContent).not.toContain('assetRecess.invalidDepth'); // nothing typed yet
  expect(depth().getAttribute('aria-describedby')).toMatch(/depth-hint$/);
  for (const bad of ['0x1', '1e-1', '0,004', '-0.2']) {
    type(depth(), bad);
    expect(save().disabled, bad).toBe(true);
    expect(host.textContent).toContain('assetRecess.invalidDepth');
    expect(depth().getAttribute('aria-invalid')).toBe('true');
    expect(depth().getAttribute('aria-describedby')).toMatch(/depth-error$/);
  }
  type(depth(), '0,005');
  expect(save().disabled).toBe(false);
  expect(depth().hasAttribute('aria-invalid')).toBe(false);
  expect(reset().disabled).toBe(false);
});
