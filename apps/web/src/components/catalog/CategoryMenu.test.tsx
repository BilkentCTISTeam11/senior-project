// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { CategoryMenu } from './CategoryMenu';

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
const categories = [
  node('oturma', 43, [node('kanepe', 14), node('koltuk', 12), node('bos', 0)]),
  node('aydinlatma', 32, [node('spot', 2)]),
];

let element: HTMLDivElement;
let root: Root;
const onSelect = vi.fn();
const $ = <T extends Element>(selector: string) => element.querySelector<T>(selector);
const trigger = () => $<HTMLButtonElement>('button[aria-expanded]')!;
const click = (target: Element) =>
  act(() => target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));

beforeEach(async () => {
  onSelect.mockReset();
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () =>
    root.render(<CategoryMenu categories={categories} selected={undefined} onSelect={onSelect} />),
  );
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

it('opens on click and lists the first category with its non-empty subcategories', () => {
  expect($('[role="region"]')).toBeNull();
  click(trigger());
  expect(trigger().getAttribute('aria-expanded')).toBe('true');
  const subs = [...element.querySelectorAll('[data-category-sub]')].map((b) =>
    b.getAttribute('data-category-sub'),
  );
  expect(subs).toEqual(['kanepe', 'koltuk']);
});

it('shows the focused top category and picks a subcategory, closing the menu', () => {
  click(trigger());
  act(() => $<HTMLButtonElement>('[data-category-top="aydinlatma"]')!.focus());
  expect($('[data-category-all]')!.getAttribute('data-category-all')).toBe('aydinlatma');
  click($('[data-category-sub="spot"]')!);
  expect(onSelect).toHaveBeenCalledWith('spot');
  expect($('[role="region"]')).toBeNull();
});

it('picks the whole top category from "see all"', () => {
  click(trigger());
  click($('[data-category-all]')!);
  expect(onSelect).toHaveBeenCalledWith('oturma');
});

it('closes on Escape and returns focus to the trigger', () => {
  click(trigger());
  act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect($('[role="region"]')).toBeNull();
  expect(document.activeElement).toBe(trigger());
});
