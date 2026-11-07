// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RailCmField, railCm } from './RailCmField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const onCommit = vi.fn();
const input = () => container.querySelector<HTMLInputElement>('input')!;
const type = (value: string) =>
  act(() => {
    const el = input();
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (k: string) =>
  act(() => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
const render = (metres: number) =>
  act(() => root.render(<><RailCmField label="Height" metres={metres} min="50" onCommit={onCommit} /><button>other</button></>));

beforeEach(() => {
  onCommit.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('shows the stored value exactly, to the mm', () => {
  expect(railCm(2.325)).toBe('232.5');
  expect(railCm(2.2)).toBe('220');
  render(2.325);
  expect(input().value).toBe('232.5');
});

it('commits the typed draft on Enter, once', () => {
  render(2.2);
  type('240');
  key('Enter');
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(onCommit).toHaveBeenCalledWith(2.4);
  // A later blur (e.g. an unrelated click) does not commit it again.
  act(() => input().blur());
  act(() => container.querySelector('button')!.click());
  expect(onCommit).toHaveBeenCalledTimes(1);
});

it('commits the typed draft on blur', () => {
  render(2.2);
  type('245');
  act(() => input().blur());
  expect(onCommit).toHaveBeenCalledExactlyOnceWith(2.45);
});

it('drops the draft on Escape, shows the stored value and leaves without committing', () => {
  render(2.2);
  type('999');
  key('Escape');
  expect(input().value).toBe('220');
  expect(document.activeElement).not.toBe(input());
  act(() => input().blur());
  act(() => container.querySelector('button')!.click());
  expect(onCommit).not.toHaveBeenCalled();
});

it('ignores an empty draft', () => {
  render(2.2);
  type('');
  key('Enter');
  expect(onCommit).not.toHaveBeenCalled();
});
