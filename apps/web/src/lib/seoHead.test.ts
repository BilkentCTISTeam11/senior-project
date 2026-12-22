// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { dropServerHeadOnNavigate } from './seoHead';

type Listener = (state: { location: { pathname: string } }) => void;
const fakeRouter = () => {
  let listener: Listener | null = null;
  return {
    subscribe: (l: Listener) => {
      listener = l;
      return () => (listener = null);
    },
    go: (pathname: string) => listener?.({ location: { pathname } }),
    get subscribed() {
      return listener !== null;
    },
  };
};

it('removes the server head tags and the title on the first navigation away from the landing page', () => {
  window.history.replaceState(null, '', '/p/oslo-koltuk');
  document.title = 'Oslo Koltuk | Ev Mobilya | Renoda';
  document.head.innerHTML =
    '<meta name="description" content="x" data-seo /><link rel="canonical" href="https://renoda.app/p/oslo-koltuk" data-seo />' +
    '<script type="application/ld+json" data-seo>{}</script><meta name="theme-color" content="#000" />';
  const r = fakeRouter();
  dropServerHeadOnNavigate(r.subscribe);
  r.go('/p/oslo-koltuk');
  expect(document.head.querySelectorAll('[data-seo]')).toHaveLength(3);
  r.go('/search');
  expect(document.head.querySelectorAll('[data-seo]')).toHaveLength(0);
  expect(document.head.querySelector('meta[name="theme-color"]')).not.toBeNull();
  expect(document.title).toBe('Renoda');
  expect(r.subscribed).toBe(false);
});

it('does nothing on a plain SPA load', () => {
  document.head.innerHTML = '';
  const r = fakeRouter();
  dropServerHeadOnNavigate(r.subscribe);
  expect(r.subscribed).toBe(false);
});
