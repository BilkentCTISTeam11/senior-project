// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { type DiscoverFilters, FilterSidebar } from './FilterSidebar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));

const node = (slug: string, productCount: number, children: CategoryNode[] = []): CategoryNode => ({
  id: slug,
  name: slug,
  nameEn: null,
  slug,
  depth: children.length ? 0 : 1,
  productCount,
  children,
});
const categories = [node('oturma', 43, [node('kanepe', 14), node('bos', 0)]), node('masa', 23)];
const facets = {
  colours: ['ekru', 'bej', 'antrasit', 'krem', 'kum', 'mercan', 'hardal', 'kiremit'],
  materials: ['meşe'],
  styles: [],
  cities: ['Ankara'],
};

let element: HTMLDivElement;
let root: Root;
const onChange = vi.fn();
const render = (filters: DiscoverFilters) =>
  act(() =>
    root.render(
      <FilterSidebar
        filters={filters}
        facets={facets}
        categories={categories}
        onChange={onChange}
      />,
    ),
  );
const labels = (list: string) =>
  [...element.querySelectorAll(`[data-filter-list="${list}"] label`)].map((l) => l.textContent);

beforeEach(() => {
  onChange.mockReset();
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

it("lists top categories without a choice, and the chosen one's subcategories once picked", () => {
  render({});
  const names = () =>
    [...element.querySelectorAll('section:first-child ul button')].map((b) => b.textContent);
  expect(names()).toEqual(['oturma43', 'masa23']);
  render({ category: 'kanepe' });
  expect(names()).toEqual(['catalog.categoryMenu.seeAll:oturma43', 'kanepe14']);
});

it('shows six colours sorted, then the rest behind "show more"; a pick toggles the value', () => {
  render({ colour: ['bej'] });
  expect(labels('colour')).toEqual(['antrasit', 'bej', 'ekru', 'hardal', 'kiremit', 'krem']);
  act(() =>
    [...element.querySelectorAll('button')]
      .find((b) => b.textContent === 'discover.filters.showMore')!
      .click(),
  );
  expect(labels('colour')).toHaveLength(8);
  act(() =>
    [
      ...element.querySelectorAll<HTMLLabelElement>('[data-filter-list="colour"] label'),
    ][2]!.click(),
  );
  expect(onChange).toHaveBeenLastCalledWith({ colour: ['bej', 'ekru'] });
  act(() =>
    [
      ...element.querySelectorAll<HTMLLabelElement>('[data-filter-list="colour"] label'),
    ][1]!.click(),
  );
  expect(onChange).toHaveBeenLastCalledWith({ colour: undefined });
});

it('keeps a picked value listed even when the options no longer carry it, and hides empty lists', () => {
  render({ material: ['ceviz'] });
  expect(labels('material')).toEqual(['ceviz', 'meşe']);
  expect(element.querySelector('[data-filter-list="style"]')).toBeNull();
});

it('applies the price range on submit, swapping a reversed range', () => {
  render({});
  const [low, high] = [...element.querySelectorAll<HTMLInputElement>('form input')];
  const type = (input: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  type(low!, '20000');
  type(high!, '10000');
  act(() => element.querySelector('form')!.requestSubmit());
  expect(onChange).toHaveBeenLastCalledWith({ priceMin: 10000, priceMax: 20000 });
});
