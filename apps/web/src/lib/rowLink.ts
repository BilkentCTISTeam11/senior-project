import { type MouseEvent } from 'react';

/** Marks a row's main button (e.g. "select this row") when the row has no link to open. */
export const ROW_PRIMARY = { 'data-row-primary': '' } as const;

/** Row classes for a row that opens on click: pointer and hover only when the row has a link or main button. */
export const rowLinkClass =
  'has-[a[href]]:cursor-pointer has-[a[href]]:hover:bg-ink-50 has-[[data-row-primary]]:cursor-pointer has-[[data-row-primary]]:hover:bg-ink-50';

/**
 * Click handler for a table row: a click anywhere on the row acts like clicking its main button or first link, so
 * the whole row is the target and not only the name. Clicks on the row's own controls (buttons, fields, other
 * links) and text selection are left alone; Ctrl/Cmd or middle click opens a link in a new tab like the link
 * itself would. Keyboard users still reach the link or button directly.
 */
export function openRowLink(event: MouseEvent<HTMLElement>): void {
  if (event.button > 1) return;
  const target = event.target as HTMLElement;
  if (target.closest('a, button, input, select, textarea, label, summary, [role="button"]')) return;
  if (window.getSelection()?.toString()) return;
  const row = event.currentTarget;
  const primary = row.querySelector<HTMLElement>('[data-row-primary]') ?? row.querySelector<HTMLAnchorElement>('a[href]');
  if (!primary) return;
  if (primary instanceof HTMLAnchorElement && (event.ctrlKey || event.metaKey || event.button === 1)) {
    window.open(primary.href, '_blank', 'noopener');
  } else if (event.button === 0) {
    primary.click();
  }
}
