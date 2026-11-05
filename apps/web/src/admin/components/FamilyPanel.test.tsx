// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { testI18n } from '../../test-i18n';
import { type AdminFamily, type AdminFamilyMember } from '../family';
import { FamilyPanel } from './FamilyPanel';

const mocks = vi.hoisted(() => ({
  readOnly: false,
  mutate: vi.fn(),
  isPending: false,
  error: null as Error | null,
}));
vi.mock('../access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
vi.mock('../products.api', () => ({
  useUpdateFamilyMember: () => ({ mutate: mocks.mutate, isPending: mocks.isPending, error: mocks.error, isError: mocks.error !== null }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const m = (over: Partial<AdminFamilyMember> & Pick<AdminFamilyMember, 'id' | 'label'>): AdminFamilyMember => ({
  slug: `s-${over.id}`,
  name: `Koltuk, ${over.label}`,
  axis: 'COLOUR',
  colourHex: '#8e8e8e',
  isDefault: false,
  sortOrder: 0,
  status: 'ACTIVE',
  takenDown: false,
  visible: true,
  thumbnailUrl: null,
  ...over,
});
const family = (over: Partial<AdminFamily> = {}): AdminFamily => ({
  id: 'fam',
  axis: 'COLOUR_MATERIAL',
  visibleCount: 2,
  members: [
    m({ id: 'gri', label: 'Gri', isDefault: true, sortOrder: 0 }),
    m({ id: 'bej', label: 'Bej', colourHex: '#d8c8a8', sortOrder: 1, name: 'Koltuk, Krem' }),
    m({ id: 'deri', label: 'Deri', axis: 'MATERIAL', colourHex: null, sortOrder: 2, status: 'INACTIVE', visible: false }),
    m({ id: 'kald', label: 'Kaldırıldı', takenDown: true, visible: false, sortOrder: 3 }),
    m({ id: 'sil', label: 'Silinmiş', status: 'DELETED', visible: false, sortOrder: 4 }),
  ],
  ...over,
});

let root: Root;
let host: HTMLDivElement;
async function mount(f: AdminFamily = family(), lng: 'tr' | 'en' = 'tr', currentId = 'gri') {
  const i18n = await testI18n(lng);
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <FamilyPanel currentId={currentId} family={f} />
        </MemoryRouter>
      </I18nextProvider>,
    );
  });
}
const row = (id: string) => host.querySelector<HTMLElement>(`[data-testid="family-member-${id}"]`)!;
const form = () => host.querySelector<HTMLFormElement>('[data-testid="family-member-form"]');
const byLabel = (text: string) => Array.from(host.querySelectorAll<HTMLElement>('label')).find((l) => l.textContent?.startsWith(text))!;
const field = (labelText: string) => host.querySelector<HTMLInputElement>(`#${byLabel(labelText).getAttribute('for')}`)!;
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const buttonIn = (scope: Element, text: string) => Array.from(scope.querySelectorAll('button')).find((b) => b.textContent === text)!;

beforeEach(() => {
  mocks.readOnly = false;
  mocks.isPending = false;
  mocks.error = null;
  mocks.mutate.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('lists every member, hidden and deleted ones too, with status chips, the default and this product marked', async () => {
  await mount();
  const items = Array.from(host.querySelectorAll('li[data-testid^="family-member-"]'));
  expect(items.map((li) => li.getAttribute('data-testid'))).toEqual(['gri', 'bej', 'deri', 'kald', 'sil'].map((id) => `family-member-${id}`));
  expect(row('gri').textContent).toContain('Varsayılan');
  expect(row('gri').textContent).toContain('Bu ürün');
  expect(row('deri').textContent).toContain('Pasif');
  expect(row('kald').textContent).toContain('Yayından kaldırıldı');
  expect(row('sil').textContent).toContain('Silinmiş');
  expect(host.textContent).toContain('5 üye · 2 tanesi müşterilere görünür');
  expect(host.querySelector('[role="note"]')).toBeNull();
});

it('warns when fewer than two members are visible, and shows English copy', async () => {
  await mount(family({ visibleCount: 1 }));
  expect(host.querySelector('[role="note"]')?.textContent).toContain('en az iki görünür üye');
  await mount(family(), 'en');
  expect(host.textContent).toContain('Product family');
  expect(host.textContent).toContain('5 members · 2 visible to customers');
});

it('shows the product name beside the label and flags a name whose tail differs from the label', async () => {
  await mount();
  expect(row('gri').textContent).toContain('Ürün adı: Koltuk, Gri');
  expect(row('gri').textContent).not.toContain('Ad ve etiket farklı');
  expect(row('bej').textContent).toContain('Ad ve etiket farklı');
  // a sibling links to its own admin page, this product and a deleted one do not
  expect(row('bej').querySelector('a')?.getAttribute('href')).toBe('/admin/products/bej');
  expect(row('gri').querySelector('a')).toBeNull();
  expect(row('sil').querySelector('a')).toBeNull();
});

it('offers an edit button per member (not for a deleted one) named after the option', async () => {
  await mount();
  expect(row('bej').querySelector('button')?.getAttribute('aria-label')).toBe('Bej seçeneğini düzenle');
  expect(row('sil').querySelector('button')).toBeNull();
});

it('opens a labelled form with the label focused, the rename note, and closes with Escape returning focus', async () => {
  await mount();
  const edit = row('bej').querySelector('button')!;
  await click(edit);
  const f = form()!;
  expect(f.getAttribute('aria-labelledby')).toBeTruthy();
  expect(document.getElementById(f.getAttribute('aria-labelledby')!)?.textContent).toBe('Bej seçeneğini düzenle');
  expect(document.activeElement).toBe(field('Seçenek etiketi'));
  expect(host.querySelector('[data-testid="family-rename-note"]')?.textContent).toContain('ürün adı “Koltuk, Krem” olarak kalır');
  await act(async () => {
    f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(form()).toBeNull();
  expect(document.activeElement).toBe(row('bej').querySelector('button'));
});

it('sends only the changed label (cleaned) with the product id, and reports the save', async () => {
  mocks.mutate.mockImplementation((_vars, options: { onSuccess: () => void }) => options.onSuccess());
  await mount();
  await click(row('bej').querySelector('button')!);
  expect(buttonIn(form()!, 'Kaydet').disabled).toBe(true);
  await type(field('Seçenek etiketi'), '  Açık Bej ');
  expect(buttonIn(form()!, 'Kaydet').disabled).toBe(false);
  await click(buttonIn(form()!, 'Kaydet'));
  expect(mocks.mutate).toHaveBeenCalledTimes(1);
  expect(mocks.mutate.mock.calls[0]![0]).toEqual({ id: 'bej', label: 'Açık Bej' });
  expect(form()).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toBe('“Açık Bej” kaydedildi.');
});

it('an axis without colour disables the colour field, says the colour will be dropped, and sends colourHex null', async () => {
  await mount();
  await click(row('bej').querySelector('button')!);
  const axis = host.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    axis.value = 'SIZE';
    axis.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.querySelector('fieldset[disabled]')).not.toBeNull();
  expect(host.textContent).toContain('kayıtlı renk kaydederken silinir');
  await click(buttonIn(form()!, 'Kaydet'));
  expect(mocks.mutate.mock.calls[0]![0]).toEqual({ id: 'bej', axis: 'SIZE', colourHex: null });
});

it('lists the eight picker axes and never MOUNT', async () => {
  await mount();
  await click(row('bej').querySelector('button')!);
  const values = Array.from(host.querySelectorAll<HTMLOptionElement>('select option')).map((o) => o.value);
  expect(values).toHaveLength(8);
  expect(values).not.toContain('MOUNT');
});

it('validates before sending: empty label, bad colour and out-of-range order block the save and are announced', async () => {
  await mount();
  await click(row('bej').querySelector('button')!);
  await type(field('Seçenek etiketi'), '');
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Etiket boş olamaz.');
  expect(field('Seçenek etiketi').getAttribute('aria-invalid')).toBe('true');
  await type(field('Seçenek etiketi'), 'Bej');
  await type(host.querySelector<HTMLInputElement>('input[placeholder="#rrggbb"]')!, 'kirmizi');
  expect(host.textContent).toContain('Renk #rrggbb biçiminde olmalı');
  await type(field('Sıra'), '5000');
  expect(host.textContent).toContain('Sıra 0 ile 1000 arasında');
  expect(buttonIn(form()!, 'Kaydet').disabled).toBe(true);
  expect(mocks.mutate).not.toHaveBeenCalled();
});

it('the default member cannot be unset from its own form; another member can be made the default', async () => {
  await mount();
  await click(row('gri').querySelector('button')!);
  const own = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(own.checked).toBe(true);
  expect(own.disabled).toBe(true);
  expect(host.textContent).toContain('zaten varsayılan');
  await click(buttonIn(form()!, 'Vazgeç'));
  await click(row('bej').querySelector('button')!);
  const other = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(other.disabled).toBe(false);
  await click(other);
  await click(buttonIn(form()!, 'Kaydet'));
  expect(mocks.mutate.mock.calls[0]![0]).toEqual({ id: 'bej', isDefault: true });
});

it.each([
  ['FAMILY_LABEL_TAKEN', 409, 'Ailedeki başka bir seçenek bu etiketi zaten kullanıyor.'],
  ['FAMILY_DEFAULT_REQUIRED', 400, 'Varsayılan seçenek, başka bir seçenek varsayılan yapılmadan kaldırılamaz.'],
  ['FAMILY_COLOUR_AXIS', 400, 'Bu eksen renk örneği taşımaz; rengi kaldırın veya renk içeren bir eksen seçin.'],
  ['SOMETHING_ELSE', 409, 'Aile başka biri tarafından değiştirilmiş olabilir'],
])('shows a server %s as words in an alert and keeps the form open', async (code, statusCode, text) => {
  mocks.error = new ApiError({ statusCode, code, message: 'x' });
  await mount();
  await click(row('bej').querySelector('button')!);
  const alert = host.querySelector('[data-testid="family-form-error"]')!;
  expect(alert.getAttribute('role')).toBe('alert');
  expect(alert.textContent).toContain(text);
  expect(form()).not.toBeNull();
  // the focus lands on the alert, since the disabled form lost it while saving
  expect(document.activeElement).toBe(alert);
});

it('cannot make a member that customers do not see the default, and says why', async () => {
  await mount();
  await click(row('deri').querySelector('button')!);
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.disabled).toBe(true);
  expect(box.checked).toBe(false);
  expect(host.textContent).toContain('müşterilere görünmüyor');
});

it('keeps the save announcement in a live region that exists before the text', async () => {
  mocks.mutate.mockImplementation((_vars, options: { onSuccess: () => void }) => options.onSuccess());
  await mount();
  const region = host.querySelector('[role="status"]')!;
  expect(region.textContent).toBe('');
  await click(row('bej').querySelector('button')!);
  await type(field('Seçenek etiketi'), 'Açık Bej');
  await click(buttonIn(form()!, 'Kaydet'));
  expect(host.querySelector('[role="status"]')).toBe(region);
  expect(region.textContent).toBe('“Açık Bej” kaydedildi.');
});

it('a read-only role (analyst) sees the family and why it cannot edit, as text rather than a hover hint', async () => {
  mocks.readOnly = true;
  await mount();
  expect(host.textContent).toContain('Analist rolü değişiklik yapamaz.');
  await mount(family(), 'en');
  expect(host.textContent).toContain('The analyst role cannot change anything.');
  expect(row('bej').querySelector('fieldset')?.disabled).toBe(true);
  expect(row('bej').querySelector('button')?.closest('fieldset')?.disabled).toBe(true);
});
