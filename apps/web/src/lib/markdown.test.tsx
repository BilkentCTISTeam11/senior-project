// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { Markdown } from './markdown';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});
function render(source: string) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Markdown source={source} />));
  return host;
}

it('renders headings, paragraphs, bold, nested lists and safe links', () => {
  const host = render(
    [
      '# Title',
      '',
      'Intro **bold** and `code`,',
      'second line [site](https://example.com).',
      '',
      '- one',
      '  - nested',
      '  wrapped',
      '- two',
      '',
      '## Next',
    ].join('\n'),
  );
  expect(host.querySelector('h1')?.textContent).toBe('Title');
  expect(host.querySelector('h2')?.textContent).toBe('Next');
  expect(host.querySelector('strong')?.textContent).toBe('bold');
  expect(host.querySelector('code')?.textContent).toBe('code');
  expect(host.querySelector('p')?.textContent).toBe('Intro bold and code, second line site.');
  const link = host.querySelector('a');
  expect(link?.getAttribute('href')).toBe('https://example.com');
  expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  expect(host.querySelectorAll('li')).toHaveLength(3);
  expect(host.querySelector('ul ul li')?.textContent).toBe('nested wrapped');
});

it('escapes raw HTML and refuses unsafe link targets', () => {
  const host = render(
    '<img src=x onerror=alert(1)> and [bad](javascript:alert(1)) and [proto](//evil.example) and [ok](/privacy) and [x](/\\evil.com) and [y](/\\\\evil.com)',
  );
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).toContain('<img src=x onerror=alert(1)>');
  const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(hrefs).toEqual(['/privacy']);
  expect(host.querySelector('a[href*="evil"]')).toBeNull();
  expect(host.textContent).toContain('bad');
  expect(host.textContent).toContain('proto');
});
