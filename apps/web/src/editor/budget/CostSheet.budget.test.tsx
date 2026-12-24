// @vitest-environment jsdom
/** Task 73: the budget field of the cost sheet and its warning, on the editor's own computed total. */
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { type } from '../../buildings/testkit';
import { useEditorStore } from '../editor.store';
import { guestProducts, guestRoom, guestScene, placed, sofaProduct, tableProduct } from '../guests.fixtures';
import { CostSheet } from '../sheets/CostSheet';
import { budgetKey, writeBudget } from './budget';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const input = () => q('cost-budget-input') as HTMLInputElement;
// Table 100 + sofa 100.
const load = (designId = 'd1', readOnly = false) =>
  act(() => useEditorStore.getState().load({
    designId, roomId: 'room', name: 'D', version: 1, room: guestRoom,
    scene: guestScene([placed('table', tableProduct.id), placed('sofa', sofaProduct.id, { position: { x: 6, y: 0, z: 3 } })]),
    products: guestProducts, readOnly,
  }));
const render = () => act(() => root.render(<MemoryRouter><CostSheet onClose={() => {}} /></MemoryRouter>));
const enter = async (value: string) => {
  await type(input(), value);
  await act(async () => {
    input().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
};

beforeEach(async () => {
  window.localStorage.clear();
  await i18n.changeLanguage('tr');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('cost sheet budget (task 73)', () => {
  it('shows what is left, then the overrun in TL, and removing a product clears it', async () => {
    load();
    render();
    expect(q('cost-budget-over')).toBeNull();
    await enter('250');
    expect(q('cost-budget-remaining')!.textContent).toBe('Bütçeden kalan: ₺50');
    await enter('150');
    const over = q('cost-budget-over')!;
    expect(over.textContent).toBe('Bütçe ₺50 aşıldı');
    expect(over.querySelector('svg')).not.toBeNull();
    expect(over.closest('[role="status"]')).not.toBeNull();
    act(() => useEditorStore.getState().removeItem('sofa'));
    expect(q('cost-budget-over')).toBeNull();
    expect(q('cost-budget-remaining')!.textContent).toBe('Bütçeden kalan: ₺50');
  });

  it('does not warn when exactly on budget, clears on request and refuses a broken figure', async () => {
    load();
    render();
    await enter('200');
    expect(q('cost-budget-over')).toBeNull();
    await enter('12,5');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('Tam lira olarak bir tutar yazın.');
    expect(window.localStorage.getItem(budgetKey('d1'))).toBe('200');
    await act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'Temizle')!.click();
    });
    expect(window.localStorage.getItem(budgetKey('d1'))).toBeNull();
    expect(input().value).toBe('');
    expect(q('cost-budget-remaining')).toBeNull();
  });

  it('follows the design that is open, and stays out of the scene document', async () => {
    writeBudget('d2', 120);
    load();
    render();
    await enter('1000');
    expect(JSON.stringify(useEditorStore.getState().scene)).not.toContain('1000');
    load('d2');
    expect(input().value).toBe('120');
    expect(q('cost-budget-over')!.textContent).toBe('Bütçe ₺80 aşıldı');
  });

  it('is not shown on a shared or read-only view', () => {
    writeBudget('d1', 10);
    load('d1', true);
    render();
    expect(q('cost-budget')).toBeNull();
    expect(q('cost-excel')).toBeNull();
  });
});
