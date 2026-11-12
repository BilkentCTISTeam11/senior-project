// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { testI18n } from '../../test-i18n';
import { type ProductDetail } from '../products.api';
import { CurtainTypePanel } from './CurtainTypePanel';

const mocks = vi.hoisted(() => ({ readOnly: false, mutate: vi.fn(), isPending: false, isError: false }));
vi.mock('../access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
vi.mock('../products.api', () => ({
  useUpdateCurtainType: () => ({ mutate: mocks.mutate, isPending: mocks.isPending, isError: mocks.isError }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const product = (curtain: ProductDetail['curtain']) => ({ id: 'p1', curtain }) as ProductDetail;

let root: Root;
let host: HTMLDivElement;
async function mount(p: ProductDetail, lng: 'tr' | 'en' = 'tr') {
  const i18n = await testI18n(lng);
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <CurtainTypePanel product={p} />
      </I18nextProvider>,
    );
  });
}
const select = () => host.querySelector('select') as HTMLSelectElement;
const save = () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Kaydet')!;
const choose = (value: string) =>
  act(async () => {
    select().value = value;
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });

beforeEach(() => {
  mocks.readOnly = false;
  mocks.isPending = false;
  mocks.isError = false;
  mocks.mutate.mockReset();
  host = document.createElement('div');
  host.style.width = '375px'; // phone width: one column, a full-width select
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('lists Belirtilmemiş, Tül, Fon and Karartma and shows the stored type', async () => {
  await mount(product({ curtainType: 'DRAPE' }));
  expect(Array.from(select().options).map((o) => o.textContent)).toEqual(['Belirtilmemiş', 'Tül', 'Fon', 'Karartma (blackout)']);
  expect(select().value).toBe('DRAPE');
  expect(save().disabled).toBe(true);
  expect(host.querySelectorAll('select')).toHaveLength(1);
});

it('saves a changed type through the audited PATCH body { curtain: { curtainType } }', async () => {
  await mount(product(null));
  expect(select().value).toBe('');
  await choose('SHEER');
  expect(save().disabled).toBe(false);
  await act(async () => save().click());
  expect(mocks.mutate).toHaveBeenCalledWith({ id: 'p1', curtain: { curtainType: 'SHEER' } }, expect.any(Object));
});

it('removing the type sends curtain: null', async () => {
  await mount(product({ curtainType: 'BLACKOUT' }));
  await choose('');
  await act(async () => save().click());
  expect(mocks.mutate).toHaveBeenCalledWith({ id: 'p1', curtain: null }, expect.any(Object));
});

it('a read-only admin role cannot change anything (disabled fieldsets)', async () => {
  mocks.readOnly = true;
  await mount(product(null));
  expect(host.querySelectorAll('fieldset[disabled]').length).toBeGreaterThan(0);
});

it('shows the English copy and an error line', async () => {
  mocks.isError = true;
  await mount(product(null), 'en');
  expect(host.textContent).toContain('Curtain type');
  expect(host.textContent).toContain('The curtain type could not be saved.');
});
