// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { FAMILY, FAMILY_MEMBERS, member } from '../../catalog/family.fixtures';
import { type FamilyMember } from '../../catalog/family';
import { testI18n } from '../../test-i18n';
import { FamilyPicker } from './FamilyPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];
async function mount(
  props: Partial<React.ComponentProps<typeof FamilyPicker>> = {},
  lng: 'tr' | 'en' = 'tr',
) {
  const i18n = await testI18n(lng);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const onSelect = vi.fn<(m: FamilyMember) => void>();
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <FamilyPicker family={FAMILY} selectedId="m-gri" onSelect={onSelect} {...props} />
      </I18nextProvider>,
    );
  });
  return { container, onSelect };
}
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
});
const radios = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>('[role="radio"]'));

it('renders a labelled radiogroup with the union-axis heading and one radio per picker member', async () => {
  const { container } = await mount();
  const group = container.querySelector('[role="radiogroup"]')!;
  expect(group.getAttribute('aria-labelledby')).toBeTruthy();
  expect(document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent).toBe(
    'Renk · Malzeme · Boyut',
  );
  expect(radios(container).map((r) => r.getAttribute('aria-label'))).toEqual([
    'Gri',
    'Bej',
    'Deri',
    '460 cm',
    'Seçenek 5',
  ]);
});

it('shows English headings in English', async () => {
  const { container } = await mount({}, 'en');
  expect(container.querySelector('[role="radiogroup"]')!.previousElementSibling!.textContent).toBe(
    'Colour · Material · Size',
  );
});

it('marks the selected option with aria-checked and a visible check, and gives it the only tab stop', async () => {
  const { container } = await mount();
  const [gri, bej] = radios(container);
  expect(gri!.getAttribute('aria-checked')).toBe('true');
  expect(gri!.tabIndex).toBe(0);
  expect(gri!.querySelector('svg')).not.toBeNull(); // the check: selection is never colour alone
  expect(bej!.getAttribute('aria-checked')).toBe('false');
  expect(bej!.tabIndex).toBe(-1);
  expect(bej!.querySelector('svg')).toBeNull();
});

it('renders the chip kind from the API chip field, not from the label text', async () => {
  const { container } = await mount();
  const byLabel = Object.fromEntries(
    radios(container).map((r) => [r.getAttribute('aria-label')!, r]),
  );
  expect(byLabel['Gri']!.dataset.chip).toBe('colour');
  expect((byLabel['Gri']!.querySelector('[aria-hidden]') as HTMLElement).style.background).not.toBe(
    '',
  );
  expect(byLabel['Deri']!.dataset.chip).toBe('text');
  expect(byLabel['Deri']!.querySelector('img')).toBeNull();
  expect(byLabel['Seçenek 5']!.dataset.chip).toBe('photo');
  expect(byLabel['Seçenek 5']!.querySelector('img')?.getAttribute('src')).toBe(
    'https://img.test/sofa-foto.jpg',
  );
  // A label that LOOKS like an ordinal but whose chip is `text` stays a text chip (the label is never parsed).
  const { container: c2 } = await mount({
    family: {
      ...FAMILY,
      members: [
        member({
          productId: 'a',
          slug: 'a',
          label: 'Seçenek 3',
          chip: 'text',
          axis: 'OTHER',
          colourHex: null,
        }),
        FAMILY_MEMBERS[0]!,
      ],
    },
  });
  expect(radios(c2)[0]!.dataset.chip).toBe('text');
  expect(radios(c2)[0]!.querySelector('img')).toBeNull();
});

it('shows dimensions on a size axis and the price delta against the selected option', async () => {
  const { container } = await mount();
  const text = (label: string) =>
    radios(container).find((r) => r.getAttribute('aria-label') === label)!;
  const describedBy = (el: HTMLElement) =>
    document.getElementById(el.getAttribute('aria-describedby')!)!.textContent!;
  expect(describedBy(text('460 cm'))).toContain('G 460 · D 88 · Y 84 cm');
  expect(describedBy(text('460 cm'))).toMatch(/\+₺41\.000/);
  // Same price as the selected one: no delta text at all.
  expect(text('Bej').hasAttribute('aria-describedby') ? describedBy(text('Bej')) : '').not.toMatch(
    /[+−]₺/,
  );
  // The selected option has no delta against itself.
  expect(text('Gri').hasAttribute('aria-describedby') ? describedBy(text('Gri')) : '').not.toMatch(
    /[+−]₺/,
  );
});

it('shows dimensions only on options whose own axis has a size flag', async () => {
  const { container } = await mount();
  const gri = radios(container).find((r) => r.getAttribute('aria-label') === 'Gri')!;
  expect(gri.textContent).not.toContain('Y 84');
  expect(container.textContent).toContain('G 460');
  expect(container.textContent?.match(/Y 84/g)).toHaveLength(1);
});

it('chooses on click, but not the selected or a disabled option', async () => {
  const { container, onSelect } = await mount({
    optionState: (m) =>
      m.productId === 'm-deri' ? { disabled: true, reason: 'Duvara sığmaz' } : undefined,
  });
  const [gri, bej, deri] = radios(container);
  await act(async () => gri!.click());
  expect(onSelect).not.toHaveBeenCalled();
  await act(async () => deri!.click());
  expect(onSelect).not.toHaveBeenCalled();
  expect(deri!.getAttribute('aria-disabled')).toBe('true');
  expect(container.textContent).toContain('Duvara sığmaz'); // announced, not silently dropped
  await act(async () => bej!.click());
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ productId: 'm-bej' }));
});

it('moves focus with the arrow keys, wraps, and Home / End jump (roving focus)', async () => {
  const { container } = await mount();
  const list = radios(container);
  const press = async (el: HTMLElement, key: string) =>
    act(async () => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
  list[0]!.focus();
  await press(list[0]!, 'ArrowRight');
  expect(document.activeElement).toBe(list[1]);
  await press(list[1]!, 'ArrowLeft');
  await press(list[0]!, 'ArrowLeft');
  expect(document.activeElement).toBe(list[4]); // wraps
  await press(list[4]!, 'Home');
  expect(document.activeElement).toBe(list[0]);
  await press(list[0]!, 'End');
  expect(document.activeElement).toBe(list[4]);
});

it('never offers a non-picker axis and renders nothing with fewer than two options', async () => {
  const { container } = await mount({
    family: {
      ...FAMILY,
      members: [
        FAMILY_MEMBERS[0]!,
        member({ productId: 'mount', slug: 'mount', label: 'Duvar', axis: 'MOUNT' as never }),
      ],
    },
  });
  expect(container.querySelector('[role="radiogroup"]')).toBeNull();
});

it('treats an unavailable member as disabled with the generic reason', async () => {
  const { container } = await mount({
    family: {
      ...FAMILY,
      members: [
        FAMILY_MEMBERS[0]!,
        member({ productId: 'x', slug: 'x', label: 'Mor', available: false }),
      ],
    },
  });
  const mor = radios(container).find((r) => r.getAttribute('aria-label') === 'Mor')!;
  expect(mor.getAttribute('aria-disabled')).toBe('true');
  expect(container.textContent).toContain('Şu an yok');
});

it('keeps the full label (with the mount phrase) as the accessible name of a photo chip', async () => {
  const label = 'Seçenek 6 · Duvara monte';
  const { container } = await mount({
    family: {
      ...FAMILY,
      members: [
        FAMILY_MEMBERS[0]!,
        member({
          productId: 'p6',
          slug: 'p6',
          label,
          axis: 'OTHER',
          chip: 'photo',
          colourHex: null,
        }),
      ],
    },
  });
  const chip = radios(container).find((r) => r.dataset.chip === 'photo')!;
  expect(chip.getAttribute('aria-label')).toBe(label);
  expect(chip.querySelector('img')).not.toBeNull();
  expect(chip.textContent).toContain(label);
});

it('dims only the chip face of a disabled option; the reason stays at full strength', async () => {
  const { container } = await mount({
    optionState: (m) =>
      m.productId === 'm-bej' ? { disabled: true, reason: 'Duvara sığmaz' } : undefined,
  });
  const bej = radios(container).find((r) => r.getAttribute('aria-label') === 'Bej')!;
  expect(bej.className).not.toContain('opacity');
  const reason = document.getElementById(bej.getAttribute('aria-describedby')!)!;
  expect(reason.textContent).toContain('Duvara sığmaz');
  expect(reason.className).not.toContain('opacity');
  // colour dot ring is the 3:1 ink-500, not the pale ink-300
  const dot = bej.querySelector<HTMLElement>('span[aria-hidden].rounded-full')!;
  expect(dot.className).toContain('border-ink-500');
  expect(dot.className).toContain('opacity-50');
});
