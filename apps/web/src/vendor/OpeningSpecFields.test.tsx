// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../i18n';
import { OpeningSpecFields, openingSpecBody, openingSpecProblems } from './OpeningSpecFields';
import { type OpeningSpec } from './products.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const door: OpeningSpec = { openingType: 'DOOR', operation: 'SINGLE_LEAF' };
const outer = { width: 1.04, height: 2.17 };

it('has no problem for an empty spec or a consistent one', () => {
  expect(openingSpecProblems(door, outer)).toEqual({});
  expect(openingSpecProblems({ ...door, clearWidth: 0.9, clearHeight: 2.1, sillHeight: 0 }, outer)).toEqual({});
  expect(openingSpecProblems({ ...door, operation: 'SLIDING', slideDepth: 0.1, stackHint: 'LEFT' }, outer)).toEqual({});
});

it('flags a clear size over the outer size, a door sill, the sliding-only fields and the track depth range', () => {
  expect(openingSpecProblems({ ...door, clearWidth: 1.1 }, outer)).toEqual({ clearWidth: 'CLEAR_EXCEEDS_OUTER' });
  expect(openingSpecProblems({ ...door, clearHeight: 0 }, outer)).toEqual({ clearHeight: 'POSITIVE' });
  expect(openingSpecProblems({ ...door, sillHeight: 0.2 }, outer)).toEqual({ sillHeight: 'DOOR_SILL_ZERO' });
  expect(openingSpecProblems({ openingType: 'WINDOW', operation: 'FIXED', sillHeight: 0.9 }, outer)).toEqual({});
  expect(openingSpecProblems({ ...door, slideDepth: 0.1, stackHint: 'RIGHT' }, outer)).toEqual({ slideDepth: 'SLIDING_ONLY', stackHint: 'SLIDING_ONLY' });
  expect(openingSpecProblems({ ...door, operation: 'SLIDING', slideDepth: 0.31 }, outer)).toEqual({ slideDepth: 'SLIDE_DEPTH_RANGE' });
  // while the outer size is unknown, only the absolute rules apply
  expect(openingSpecProblems({ ...door, clearWidth: 5 }, { width: null, height: null })).toEqual({});
});

let root: Root;
let container: HTMLDivElement;
beforeEach(async () => {
  await i18n.changeLanguage('tr');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function Harness({ initial }: { initial: OpeningSpec }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <OpeningSpecFields value={value} onChange={setValue} outer={outer} />
      <output data-testid="value">{JSON.stringify(value)}</output>
    </>
  );
}
const type = async (input: HTMLInputElement, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const stored = () => JSON.parse(container.querySelector('output')!.textContent!) as OpeningSpec;
const inputByLabel = (label: string) =>
  [...container.querySelectorAll('label')].find((l) => l.textContent === label)!.control as HTMLInputElement;

it('edits the clear size in cm, stores metres and shows the Turkish field error', async () => {
  await act(async () => root.render(<Harness initial={door} />));
  await type(inputByLabel('Net geçiş genişliği (cm)'), '90');
  await type(inputByLabel('Net geçiş yüksekliği (cm)'), '210');
  expect(stored()).toMatchObject({ clearWidth: 0.9, clearHeight: 2.1 });
  await type(inputByLabel('Net geçiş genişliği (cm)'), '120');
  expect(container.textContent).toContain('Net ölçü, çerçeve dahil dış ölçüden büyük olamaz.');
  await type(inputByLabel('Yerden yükseklik (cm)'), '30');
  expect(container.textContent).toContain('Kapıda yerden yükseklik 0 olmalı ya da boş bırakılmalı.');
});

it('shows the track depth and stack side only for a sliding product and clears them when it stops sliding', async () => {
  await act(async () => root.render(<Harness initial={{ ...door, operation: 'SLIDING', slideDepth: 0.1, stackHint: 'LEFT' }} />));
  expect(container.textContent).toContain('Sürgü rayı derinliği (cm)');
  expect(inputByLabel('Sürgü rayı derinliği (cm)').value).toBe('10');
  const select = container.querySelector('select') as HTMLSelectElement;
  await act(async () => {
    select.value = 'SINGLE_LEAF';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(container.textContent).not.toContain('Sürgü rayı derinliği (cm)');
  expect(stored()).toMatchObject({ operation: 'SINGLE_LEAF', slideDepth: null, stackHint: null });
});

it('sends only the vendor fields: never productId or the importer-only slideMode (CV2-16g1b-1a-i), nulls kept', () => {
  const hydrated = {
    productId: 'p',
    openingType: 'DOOR',
    operation: 'SLIDING',
    clearWidth: 0.9,
    clearHeight: 2.1,
    sillHeight: 0,
    slideDepth: 0.1,
    stackHint: null,
    slideMode: 'SURFACE',
  } as unknown as OpeningSpec;
  const body = openingSpecBody(hydrated);
  expect(body).toEqual({ openingType: 'DOOR', operation: 'SLIDING', clearWidth: 0.9, clearHeight: 2.1, sillHeight: 0, slideDepth: 0.1, stackHint: null });
  expect('slideMode' in body).toBe(false);
  expect('productId' in body).toBe(false);
  expect(openingSpecBody({ openingType: 'WINDOW', operation: 'FIXED' })).toEqual({ openingType: 'WINDOW', operation: 'FIXED' });
});
