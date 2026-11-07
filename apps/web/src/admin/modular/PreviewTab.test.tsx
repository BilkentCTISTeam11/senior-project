// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ModularValidateResult } from '../modular.api';
import { detail, row } from '../modular.fixtures';
import { PreviewTab } from './PreviewTab';
import { click, tMock } from './testUtils';

const result = (): ModularValidateResult => ({
  systemId: 's',
  status: 'DRAFT',
  currentRev: 1,
  issues: ['preset-overlap:straight'],
  presets: [
    {
      key: 'straight',
      ok: false,
      reasons: ['polarity'],
      modules: [
        { itemId: 'm0', moduleKey: 'a', x: 0, z: 0, rotationY: 0, mapped: true },
        { itemId: 'm1', moduleKey: 'b', x: 1.05, z: 0, rotationY: 0, mapped: false },
      ],
      bounds: {
        rect: { minX: -0.7, minZ: -0.5, maxX: 1.4, maxZ: 0.5 },
        members: [
          { itemId: 'm0', cx: 0, cz: 0, width: 1.4, depth: 1, rotationY: 0 },
          { itemId: 'm1', cx: 1.05, cz: 0, width: 0.7, depth: 1, rotationY: 0 },
        ],
      },
    },
  ],
  coverage: [
    { moduleKey: 'a', finishKey: 'dove', state: 'mapped', productName: 'Ürün p1', footprintDeltaCm: { dw: 0, dd: 0 } },
    { moduleKey: 'b', finishKey: 'dove', state: 'missing' },
    { moduleKey: 'a', finishKey: 'linen', state: 'missing' },
  ],
  retired: [],
});
const mocks = vi.hoisted(() => ({ readOnly: false, meLoading: false, run: vi.fn(), data: undefined as unknown, canvases: 0 }));
vi.mock('../modular.api', () => ({
  useValidateModularSystem: () => ({ mutate: mocks.run, data: mocks.data, isPending: false, isError: false }),
}));
vi.mock('./ModularPresetCanvas', () => ({
  default: ({ members, top }: { members: { glbUrl: string | null }[]; top: boolean }) => {
    mocks.canvases += 1;
    return <div data-canvas data-top={String(top)} data-urls={members.map((m) => m.glbUrl ?? '-').join(',')} />;
  },
}));
vi.mock('../../api/client', async () => (await import('./testClientMock')).clientMock);
vi.mock('../access.api', () => ({ useAdminMe: () => ({ isPending: mocks.meLoading, data: mocks.meLoading ? undefined : { readOnly: mocks.readOnly } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: tMock }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const system = detail({
  mapping: [row('a', 'dove', 'p1', 1.4, 1, { product: { ...row('a', 'dove', 'p1', 1.4, 1).product, glbUrl: 'https://x/a.glb', mobileGlbUrl: 'https://x/a-m.glb' } })],
});
const render = () => act(() => root.render(<PreviewTab system={system} />));
const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;

beforeEach(async () => {
  mocks.readOnly = false;
  mocks.meLoading = false;
  mocks.run.mockClear();
  mocks.data = result();
  mocks.canvases = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  render();
  await flush();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('runs validate on open and shows payload issues and per-preset reasons in Turkish keys', () => {
  expect(mocks.run).toHaveBeenCalled();
  expect(host.querySelector('ul[aria-label="admin.modular.preview.issues"]')!.textContent).toContain('admin.modular.reasons.preset-overlap');
  const tile = host.querySelector('[data-preset="straight"]')!;
  expect(tile.textContent).toContain('admin.modular.reasons.polarity');
  expect(tile.querySelector('[data-testid="size-straight"]')!.textContent).toBe('210 × 100 cm');
});

it('shows the per-module coverage row of the selected finish and marks missing cells', () => {
  const rows = host.querySelectorAll('[data-coverage]');
  expect(rows[0]!.textContent).toContain('Ürün p1');
  expect(rows[1]!.textContent).toContain('admin.modular.preview.missing');
  const select = host.querySelector<HTMLSelectElement>('select')!;
  act(() => {
    select.value = 'linen';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.querySelector('[data-coverage="a|linen"]')!.textContent).toContain('admin.modular.preview.missing');
});

it('tiles stay thumbnails until tapped, and only one canvas is mounted at a time', async () => {
  expect(host.querySelector('[data-canvas]')).toBeNull();
  click(button('admin.modular.preview.open3d'));
  await flush();
  const canvas = host.querySelector('[data-canvas]')!;
  expect(canvas).not.toBeNull();
  // mobileGlbUrl is preferred over glbUrl; an unmapped member has none.
  expect(canvas.getAttribute('data-urls')).toBe('https://x/a-m.glb,-');
  expect(host.querySelectorAll('[data-canvas]').length).toBe(1);
  click(button('admin.modular.preview.top'));
  expect(host.querySelector('[data-canvas]')!.getAttribute('data-top')).toBe('true');
  click(button('admin.modular.preview.close3d'));
  expect(host.querySelector('[data-canvas]')).toBeNull();
});

it('a read-only role (ANALYST) gets a notice instead of a validate call', async () => {
  act(() => root.unmount());
  mocks.readOnly = true;
  mocks.run.mockClear();
  root = createRoot(host);
  render();
  await flush();
  expect(host.querySelector('[role="status"]')!.textContent).toBe('admin.modular.preview.readOnly');
  expect(mocks.run).not.toHaveBeenCalled();
  expect(host.querySelector('button')).toBeNull();
});

it('does not call validate while the admin role is still loading, then decides once it is known', async () => {
  act(() => root.unmount());
  mocks.meLoading = true;
  mocks.run.mockClear();
  root = createRoot(host);
  render();
  await flush();
  expect(mocks.run).not.toHaveBeenCalled();
  expect(host.textContent).toContain('common.loading');
  expect(host.querySelector('[data-preset]')).toBeNull();
  // The role arrives: an ANALYST deep link still never fires the refused POST.
  mocks.meLoading = false;
  mocks.readOnly = true;
  render();
  await flush();
  expect(mocks.run).not.toHaveBeenCalled();
  expect(host.querySelector('[role="status"]')!.textContent).toBe('admin.modular.preview.readOnly');
});

it('the 3D toggle buttons are touch-sized', () => {
  expect(button('admin.modular.preview.open3d').className).toContain('h-11');
});
