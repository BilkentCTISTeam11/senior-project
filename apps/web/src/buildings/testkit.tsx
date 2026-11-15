import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { testI18n } from '../test-i18n';

/** Test helpers for the buildings screens (jsdom, no testing-library in this package). */
export async function mount(routes: RouteObject[], entry: string, lng: 'tr' | 'en' = 'en') {
  const i18n = await testI18n(lng);
  const router = createMemoryRouter(routes, { initialEntries: [entry] });
  const element = document.createElement('div');
  document.body.appendChild(element);
  const root = createRoot(element);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
        <I18nextProvider i18n={i18n}>
          <RouterProvider router={router} />
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
  return { element, router, done: () => { act(() => root.unmount()); element.remove(); } };
}

export const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

export async function click(el: Element | null) {
  if (!el) throw new Error('element not found');
  await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
  await flush();
}

export async function type(el: Element | null, value: string) {
  if (!el) throw new Error('element not found');
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

export const byLabel = (root: Element, text: string): HTMLInputElement | HTMLSelectElement | null => {
  const label = [...root.querySelectorAll('label')].find((l) => l.textContent === text);
  return label ? (root.ownerDocument.getElementById(label.htmlFor) as HTMLInputElement | HTMLSelectElement | null) : null;
};
export const buttonByText = (root: Element, text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) ?? null;
