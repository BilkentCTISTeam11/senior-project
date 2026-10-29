// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { RenodaLogo } from './RenodaLogo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function render(node: React.ReactNode) {
  const host = document.createElement('div');
  document.body.append(host);
  act(() => createRoot(host).render(node));
  return host;
}

it('is an image named Renoda, sized by cap height, and follows the text colour', () => {
  const svg = render(<RenodaLogo size="lg" className="text-white" />).querySelector('svg')!;
  expect(svg.getAttribute('role')).toBe('img');
  expect(svg.getAttribute('aria-label')).toBe('Renoda');
  expect(svg.getAttribute('height')).toBe('24');
  expect(svg.getAttribute('class')).toContain('text-white');
  expect(svg.querySelector('g')?.getAttribute('stroke')).toBe('currentColor');
});

it('draws the dot in the copper accent, or in currentColor when mono', () => {
  const dot = (mono: boolean) =>
    render(<RenodaLogo mono={mono} />).querySelector('svg > circle')?.getAttribute('fill');
  expect(dot(false)).toContain('--color-copper-500');
  expect(dot(true)).toBe('currentColor');
});

it('accepts a custom accessible label', () => {
  const svg = render(<RenodaLogo label="Renoda ana sayfa" />).querySelector('svg')!;
  expect(svg.getAttribute('aria-label')).toBe('Renoda ana sayfa');
});
