// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { defaultSurface, type SurfaceSpec } from './products.api';
import { SurfaceSpecFields, surfaceWasteProblems } from './SurfaceSpecFields';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let latest: SurfaceSpec;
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
function Harness({ initial, slug }: { initial: SurfaceSpec; slug?: string }) {
  const [v, setV] = useState(initial);
  const change = (next: SurfaceSpec) => {
    latest = next;
    setV(next);
  };
  return <SurfaceSpecFields value={v} onChange={change} productId="p" categorySlug={slug} />;
}
const render = (initial: SurfaceSpec, slug?: string) =>
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Harness initial={initial} slug={slug} />
      </QueryClientProvider>,
    ),
  );
const input = (label: string) =>
  [...container.querySelectorAll('label')]
    .find((l) => l.textContent === label)
    ?.parentElement?.querySelector('input') as HTMLInputElement | undefined;
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('CV2-18 vendor surface fields', () => {
  it('shows waste and pack fields for M2 only', () => {
    render(defaultSurface());
    expect(input('Fire payı (%)')).toBeTruthy();
    expect(input('Kutu / rulo başına m²')).toBeTruthy();
    act(() => root.unmount());
    root = createRoot(container);
    render({
      ...defaultSurface(),
      priceUnit: 'LITRE',
      paintHex: '#ffffff',
      coverageM2PerLitre: 10,
    });
    expect(input('Fire payı (%)')).toBeUndefined();
    expect(input('Kutu / rulo başına m²')).toBeUndefined();
  });
  it('placeholder shows the category default; empty input is null, not 0', () => {
    render({ ...defaultSurface(), wastePct: 5 }, 'fayans');
    const waste = input('Fire payı (%)')!;
    expect(waste.placeholder).toBe('Boş bırakırsan kategori varsayılanı: %10');
    expect(waste.value).toBe('5');
    type(waste, '');
    expect(latest.wastePct).toBeNull();
    type(waste, '12');
    expect(latest.wastePct).toBe(12);
    const pack = input('Kutu / rulo başına m²')!;
    type(pack, '1.2');
    expect(latest.packM2).toBe(1.2);
    type(pack, '');
    expect(latest.packM2).toBeNull();
  });
  it('out-of-range values show Turkish field errors with aria-invalid; 12.25 is accepted', () => {
    render(defaultSurface());
    const waste = input('Fire payı (%)')!;
    const pack = input('Kutu / rulo başına m²')!;
    expect(waste.getAttribute('aria-invalid')).toBeNull();
    type(waste, '45');
    expect(input('Fire payı (%)')!.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('0–30 arası');
    type(waste, '12.25');
    expect(latest.wastePct).toBe(12.25);
    expect(input('Fire payı (%)')!.getAttribute('aria-invalid')).toBeNull();
    type(pack, '1.234');
    expect(input('Kutu / rulo başına m²')!.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('0,1–50 arası, en fazla 2 ondalık');
    type(pack, '0.05');
    expect(container.textContent).toContain('0,1–50 arası');
    type(pack, '2.88');
    expect(input('Kutu / rulo başına m²')!.getAttribute('aria-invalid')).toBeNull();
    expect(surfaceWasteProblems({ priceUnit: 'LITRE', wastePct: 99 })).toEqual({});
  });
});
