// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useScrollReveal } from './useScrollReveal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Where the bar sits on screen; 56 = stuck under a 56 px header (its sticky `top`). */
let barTop = 200;

function Bar() {
  const bar = useRef<HTMLDivElement>(null);
  const { shown, reveal } = useScrollReveal(bar);
  return (
    <div ref={bar} style={{ position: 'sticky', top: '56px' }} data-shown={shown} onFocus={reveal}>
      <button type="button">chip</button>
    </div>
  );
}

let element: HTMLDivElement;
let root: Root;
const bar = () => element.querySelector<HTMLDivElement>('[data-shown]')!;
const scrollTo = (y: number) =>
  act(() => {
    Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
    window.dispatchEvent(new Event('scroll'));
  });

beforeEach(async () => {
  barTop = 200;
  Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => root.render(<Bar />));
  bar().getBoundingClientRect = () => ({ top: barTop }) as DOMRect;
});

afterEach(() => {
  act(() => root.unmount());
  element.remove();
});

it('stays shown while the bar has not stuck yet', () => {
  scrollTo(100);
  scrollTo(140);
  expect(bar().dataset.shown).toBe('true');
});

it('hides on scroll down once stuck and comes back on a small scroll up', () => {
  barTop = 56;
  scrollTo(400);
  scrollTo(600);
  expect(bar().dataset.shown).toBe('false');
  scrollTo(595);
  expect(bar().dataset.shown).toBe('false'); // 5 px is jitter, not intent
  scrollTo(585);
  expect(bar().dataset.shown).toBe('true');
});

it('shows again when keyboard focus moves into the hidden bar', () => {
  barTop = 56;
  scrollTo(400);
  scrollTo(600);
  expect(bar().dataset.shown).toBe('false');
  act(() => bar().querySelector('button')!.focus());
  expect(bar().dataset.shown).toBe('true');
});
