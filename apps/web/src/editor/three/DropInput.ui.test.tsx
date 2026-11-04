// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { chandelier, hung, item as placed, resetStore, roomOf } from '../roomHeight.testFixtures';
import { DropInput } from './DropInput';

/** Task 61-D: the "Sarkma (cm)" toolbar field of a chandelier. */

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key),
  }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const state = () => useEditorStore.getState();
const y = () => state().scene!.items.find((i) => i.id === 'c')!.position.y;
const input = () => container.querySelector<HTMLInputElement>('input')!;
function render() {
  const item = state().scene!.items.find((i) => i.id === 'c')!;
  act(() => root.render(<DropInput item={item} product={chandelier} />));
}
function type(value: string) {
  act(() => {
    input().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const key = (k: string) =>
  act(() => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });

beforeEach(() => {
  resetStore([hung()]);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('DropInput', () => {
  it('shows the drop in cm with its label and range', () => {
    expect(input().value).toBe('30');
    expect(input().getAttribute('aria-label')).toBe('editor.roomHeight.dropLabel');
    expect(input().hasAttribute('title')).toBe(false);
    expect(input().min).toBe('0');
    expect(input().max).toBe('125'); // 285 − 60 − 100 cm
    expect(input().step).toBe('1');
  });

  it('Enter commits one undo entry, snapped to whole cm', () => {
    type('45.4');
    key('Enter');
    expect(y()).toBeCloseTo(2.85 - 0.6 - 0.45, 6);
    expect(state().past).toHaveLength(1);
    render();
    expect(input().value).toBe('45');
  });

  it('flush within 3 cm and clamped to the maximum', () => {
    type('2');
    key('Enter');
    expect(y()).toBeCloseTo(2.25, 6);
    type('400');
    key('Enter');
    expect(y()).toBeCloseTo(1.0, 6);
    expect(state().past).toHaveLength(2);
    // 61-G: 3 cm itself (and 3.4, which reads 3) goes flush too, with the snap notice.
    type('3');
    key('Enter');
    expect(y()).toBeCloseTo(2.25, 6);
    expect(container.querySelector('[data-testid="drop-notice"]')!.textContent).toBe('editor.roomHeight.dropAdjusted{"cm":0}');
    type('40');
    key('Enter');
    type('3.4');
    key('Enter');
    expect(y()).toBeCloseTo(2.25, 6);
  });

  it('Escape cancels the draft', () => {
    type('80');
    key('Escape');
    expect(y()).toBeCloseTo(1.95, 6);
    expect(input().value).toBe('30');
    expect(state().past).toHaveLength(0);
  });

  it('A-S4: a <label> with the visible word, a range hint and a polite notice when the value is changed', () => {
    const label = input().closest('label')!;
    expect(label).not.toBeNull();
    expect(label.textContent).toContain('editor.roomHeight.dropWord');
    const hint = document.getElementById(input().getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toBe('editor.roomHeight.dropHint{"min":0,"max":125}');
    expect(hint.className).toContain('sr-only');
    // A-B3: a visible focus ring on the wrapper.
    expect(label.className).toContain('focus-within:ring-2');
    const notice = container.querySelector('[data-testid="drop-notice"]')!;
    expect(notice.getAttribute('aria-live')).toBe('polite');
    type('45');
    key('Enter');
    expect(notice.textContent).toBe('');
    type('400');
    key('Enter');
    expect(notice.textContent).toBe('editor.roomHeight.dropClamped{"max":125}');
    type('2');
    key('Enter');
    expect(notice.textContent).toBe('editor.roomHeight.dropAdjusted{"cm":0}');
  });

  it('renders nothing without a room', () => {
    act(() => useEditorStore.setState({ room: null }));
    render();
    expect(container.querySelector('input')).toBeNull();
  });

  it('N4: a drop kept across a move onto a podium can exceed the new maximum; the field stays valid, the commit clamps', () => {
    // A 120 cm drop (bottom 1.05 m) over a 30 cm podium: the range there is 0–95 cm.
    const podium = roomOf(2.85, { raisedAreas: [{ id: 'p', x: 1, z: 1, width: 2, depth: 2, elevation: 0.3 }] });
    resetStore([placed('c', 'chandelier', { position: { x: 2, y: 1.05, z: 2 } })], podium);
    render();
    expect(input().value).toBe('120');
    expect(Number(input().max)).toBeGreaterThanOrEqual(120);
    expect(input().validity.rangeOverflow).toBe(false);
    expect(input().validity.valid).toBe(true);
    const hint = document.getElementById(input().getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toBe('editor.roomHeight.dropHint{"min":0,"max":95}');
    type('110');
    key('Enter');
    expect(y()).toBeCloseTo(2.85 - 0.6 - 0.95, 6);
    render();
    expect(input().value).toBe('95');
    expect(input().max).toBe('95');
    expect(container.querySelector('[data-testid="drop-notice"]')!.textContent).toBe('editor.roomHeight.dropClamped{"max":95}');
  });
});
