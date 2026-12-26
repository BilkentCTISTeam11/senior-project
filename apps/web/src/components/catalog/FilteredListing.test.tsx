// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FilteredListing } from './FilteredListing';
import type { DiscoverFilters } from './FilterSidebar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let element: HTMLDivElement;
let root: Root;

const render = (filters: DiscoverFilters = {}, locationFiltering = false) =>
  act(() =>
    root.render(
      <FilteredListing
        filters={filters}
        onChange={(next) => render(next, locationFiltering)}
        facets={{ colours: ['bej'], materials: [], styles: [], cities: [] }}
        categories={[]}
        total={1}
        cleared={(f) => ({ sort: f.sort })}
        locationFiltering={locationFiltering}
      >
        grid
      </FilteredListing>,
    ),
  );
const toggle = () => element.querySelector<HTMLButtonElement>('[data-filter-toggle]')!;
const aside = () => element.querySelector('aside')!;
const open = () => !aside().hidden;
const press = () => act(() => toggle().click());

beforeEach(() => {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
});
afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

it('is closed when nothing is filtered, and sorting alone does not open it', () => {
  render();
  expect(open()).toBe(false);
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  expect(toggle().getAttribute('aria-controls')).toBe(aside().id);
  render({ sort: 'price_asc' });
  expect(open()).toBe(false);
});

it.each<[string, DiscoverFilters, boolean]>([
  ['a query text', { q: 'masa' }, false],
  ['a category', { category: 'oturma' }, false],
  ['a price', { priceMin: 10 }, false],
  ['a colour', { colour: ['bej'] }, false],
  ['3D', { has3d: true }, false],
  ['a filtering location', {}, true],
])('opens by itself for %s', (_name, filters, location) => {
  render();
  render(filters, location);
  expect(open()).toBe(true);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
});

it('starts open for a filtered URL', () => {
  render({ category: 'oturma' });
  expect(open()).toBe(true);
});

it('keeps a manual collapse while the filters change, and forgets it once filtering is cleared', () => {
  render({ category: 'oturma' });
  press();
  expect(open()).toBe(false);
  render({ category: 'oturma', colour: ['bej'] });
  expect(open()).toBe(false);
  render({});
  expect(open()).toBe(false);
  render({ category: 'masa' });
  expect(open()).toBe(true);
});

it('opens by hand with nothing filtered, and closes again after filtering is cleared', () => {
  render();
  press();
  expect(open()).toBe(true);
  render({ colour: ['bej'] });
  expect(open()).toBe(true);
  render({});
  expect(open()).toBe(false);
});

it('still opens for a filter after it was opened and closed by hand with nothing filtered', () => {
  render();
  press();
  press();
  expect(open()).toBe(false);
  render({ category: 'oturma' });
  expect(open()).toBe(true);
});

it('hands the focus to the toggle when clearing closes the panel under it', () => {
  render({ colour: ['bej'] });
  const box = aside().querySelector<HTMLInputElement>('[data-filter-list="colour"] input')!;
  act(() => box.focus());
  act(() => box.click());
  expect(open()).toBe(false);
  expect(document.activeElement).toBe(toggle());
});

it('keeps the phone sheet closed until its button is pressed', () => {
  render({ category: 'oturma' });
  expect(element.querySelector('[role="dialog"]')).toBeNull();
  act(() => element.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
  expect(element.querySelector('[role="dialog"]')).not.toBeNull();
});
