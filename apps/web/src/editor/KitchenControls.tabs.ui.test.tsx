// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Tabs, tabIds } from './KitchenControls';

/** 09m2: the segmented tabs of the wardrobe editor (WAI-ARIA tabs, automatic activation, 44 px targets). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
type V = 'a' | 'b' | 'c';
function Harness({ onChange }: { onChange?: (v: V) => void }) {
  const [v, setV] = useState<V>('a');
  return (
    <>
      <Tabs<V> label="Sekmeler" idBase="x" value={v} onChange={(n) => { setV(n); onChange?.(n); }} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }]} />
      <div role="tabpanel" id={tabIds('x', v).panel} aria-labelledby={tabIds('x', v).tab} data-testid="panel">{v}</div>
    </>
  );
}
const mount = async (node: React.ReactNode) => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(node));
};
const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('Tabs', () => {
  it('a tablist with one tab stop (the selected tab), aria-selected and a panel labelled by its tab', async () => {
    await mount(<Harness />);
    expect(container.querySelector('[role="tablist"]')!.getAttribute('aria-label')).toBe('Sekmeler');
    expect(tabs().map((t) => [t.getAttribute('aria-selected'), t.tabIndex])).toEqual([['true', 0], ['false', -1], ['false', -1]]);
    const panel = container.querySelector('[data-testid="panel"]')!;
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs()[0]!.id);
    expect(tabs()[0]!.getAttribute('aria-controls')).toBe(panel.id);
  });

  it('arrow keys, Home and End move focus and select; a click selects', async () => {
    const seen: V[] = [];
    await mount(<Harness onChange={(v) => seen.push(v)} />);
    key(tabs()[0]!, 'ArrowRight');
    expect(document.activeElement).toBe(tabs()[1]);
    expect(tabs()[1]!.getAttribute('aria-selected')).toBe('true');
    key(tabs()[1]!, 'End');
    expect(tabs()[2]!.getAttribute('aria-selected')).toBe('true');
    key(tabs()[2]!, 'ArrowRight');
    expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true');
    key(tabs()[0]!, 'ArrowLeft');
    expect(tabs()[2]!.getAttribute('aria-selected')).toBe('true');
    key(tabs()[2]!, 'Home');
    act(() => tabs()[1]!.click());
    expect(seen).toEqual(['b', 'c', 'a', 'c', 'a', 'b']);
    expect(container.querySelector('[data-testid="panel"]')!.textContent).toBe('b');
  });

  it('every tab is a 44 px target (h-11)', async () => {
    await mount(<Harness />);
    expect(tabs().every((t) => t.className.includes('h-11'))).toBe(true);
  });
});
