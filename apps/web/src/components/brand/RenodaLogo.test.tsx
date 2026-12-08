// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { WORDMARK_PATH, WORDMARK_VIEW_BOX } from './brandPaths';
import { RenodaLogo } from './RenodaLogo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  act(() => createRoot(host).render(node));
  return host;
}

function brandFile(name: string) {
  return readFileSync(resolve(__dirname, '../../../../../assets/brand', name), 'utf8');
}

it('draws exactly the outline of the brand files (dark and light are the same path)', () => {
  for (const name of ['renoda-wordmark.svg', 'renoda-wordmark-light.svg']) {
    const svg = brandFile(name);
    expect(svg.match(/viewBox="([^"]+)"/)?.[1]).toBe(WORDMARK_VIEW_BOX);
    expect(svg.match(/ d="([^"]+)"/)?.[1]).toBe(WORDMARK_PATH);
    expect(svg).toContain('fill-rule="evenodd"');
  }
});

it('is an image named Renoda, sized by full height, filled with the text colour', () => {
  const svg = render(<RenodaLogo size="lg" className="text-white" />).querySelector('svg')!;
  expect(svg.getAttribute('role')).toBe('img');
  expect(svg.getAttribute('aria-label')).toBe('Renoda');
  expect(svg.getAttribute('height')).toBe('30');
  expect(svg.getAttribute('width')).toBe('121');
  expect(svg.getAttribute('class')).toContain('text-white');
  const path = svg.querySelector('path')!;
  expect(path.getAttribute('fill')).toBe('currentColor');
  expect(path.getAttribute('fill-rule')).toBe('evenodd');
});

it('keeps the mono prop as a no-op', () => {
  const html = (mono: boolean) => render(<RenodaLogo mono={mono} />).innerHTML;
  expect(html(true)).toBe(html(false));
});

it('accepts a custom accessible label', () => {
  const svg = render(<RenodaLogo label="Renoda ana sayfa" />).querySelector('svg')!;
  expect(svg.getAttribute('aria-label')).toBe('Renoda ana sayfa');
});
