// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../i18n';
import { CurtainTypeField } from './CurtainTypeField';
import { type CurtainType } from './products.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  container = document.createElement('div');
  container.style.width = '375px'; // phone width: a single full-width control, no side-by-side columns
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function Harness({ initial, error }: { initial: CurtainType | ''; error?: string }) {
  const [value, setValue] = useState<CurtainType | ''>(initial);
  return (
    <>
      <CurtainTypeField value={value} onChange={setValue} error={error} />
      <output data-testid="value">{value}</output>
    </>
  );
}

it('offers Tül, Fon and Karartma (blackout) under the label "Perde türü" with the help text', async () => {
  await act(async () => root.render(<Harness initial="" />));
  expect(container.textContent).toContain('Perde türü');
  expect([...container.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Seçin', 'Tül', 'Fon', 'Karartma (blackout)']);
  expect(container.textContent).toContain('Editörde perdelerin korniş katmanlarına sıralanmasında ve gün ışığında kullanılır.');
  // one control, no grid: fits a 375 px column
  expect(container.querySelectorAll('select')).toHaveLength(1);
  expect(container.querySelector('.grid')).toBeNull();
});

it('stores the enum value and shows the "Perde türünü seçin." error next to the field', async () => {
  await act(async () => root.render(<Harness initial="" error="Perde türünü seçin." />));
  expect(container.textContent).toContain('Perde türünü seçin.');
  const select = container.querySelector('select') as HTMLSelectElement;
  await act(async () => {
    select.value = 'BLACKOUT';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(container.querySelector('output')!.textContent).toBe('BLACKOUT');
  await act(async () => {
    select.value = '';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(container.querySelector('output')!.textContent).toBe('');
});

it('shows the hydrated type', async () => {
  await act(async () => root.render(<Harness initial="SHEER" />));
  expect((container.querySelector('select') as HTMLSelectElement).value).toBe('SHEER');
});
