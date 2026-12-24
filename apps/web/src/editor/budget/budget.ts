import { useSyncExternalStore } from 'react';

/**
 * The owner's budget target of a design, in whole lira. It stays in this browser (localStorage, per design id) and is
 * deliberately not part of the scene document, so a share link never reveals it (docs/tasks/73-budget-target.md).
 */
export const budgetKey = (designId: string): string => `renoda.budget.v1.${designId}`;
/** Larger typed figures are refused; far above any room, well inside exact integers. */
export const BUDGET_MAX = 1_000_000_000;

// Only what storage refused to hold (private window, blocked storage): it lasts until the page is reloaded.
const memory = new Map<string, number | null>();
const listeners = new Set<() => void>();

const valid = (value: number): boolean => Number.isInteger(value) && value > 0 && value <= BUDGET_MAX;

export function readBudget(designId: string): number | null {
  const held = memory.get(designId);
  if (held !== undefined) return held;
  try {
    const value = Number(window.localStorage.getItem(budgetKey(designId)));
    return valid(value) ? value : null;
  } catch {
    return null;
  }
}

/** `null` clears the target. */
export function writeBudget(designId: string, value: number | null): void {
  const next = value !== null && valid(value) ? value : null;
  try {
    if (next === null) window.localStorage.removeItem(budgetKey(designId));
    else window.localStorage.setItem(budgetKey(designId), String(next));
    memory.delete(designId);
  } catch {
    memory.set(designId, next);
  }
  listeners.forEach((listener) => listener());
}

/** A typed amount in whole lira, thousands grouped or not ("50000", "50.000", "50,000 ₺"); null for anything else. */
export function parseBudget(text: string): number | null {
  const bare = text.replace(/[\s₺]|TL$/gi, '');
  if (!/^(\d+|\d{1,3}(\.\d{3})+|\d{1,3}(,\d{3})+)$/.test(bare)) return null;
  const value = Number(bare.replace(/[.,]/g, ''));
  return valid(value) ? value : null;
}

/** `total` against `budget`, to the kuruş; spending exactly the budget is not an overrun. */
export function budgetStatus(total: number, budget: number): { over: boolean; difference: number } {
  const kurus = Math.round(total * 100) - budget * 100;
  return { over: kurus > 0, difference: Math.abs(kurus) / 100 };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
};

export const useBudget = (designId: string | null): number | null =>
  useSyncExternalStore(subscribe, () => (designId ? readBudget(designId) : null), () => null);
