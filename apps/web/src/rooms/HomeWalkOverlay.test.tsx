// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HomeWalkOverlay, WALK_HINT_MS } from './HomeWalkOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}:${Object.values(o).join(',')}` : key) }) }));
vi.mock('../editor/chrome/WalkthroughControls', () => ({ WalkthroughControls: () => <div data-testid="walkthrough-controls" /> }));

const rooms = [
  { id: 'a', name: 'Salon', levelName: 'Zemin' },
  { id: 'b', name: 'Yatak', levelName: '1. kat' },
];
const onTeleport = vi.fn();
const onExit = vi.fn();
const onReset = vi.fn();
let root: ReturnType<typeof createRoot>;
let element: HTMLElement;
const q = (id: string) => element.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const mount = async (lifts: { connectionId: string; toSpaceId: string; toLevelName: string }[] = []) => {
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => {
    root.render(<HomeWalkOverlay rootRef={{ current: null }} rooms={rooms} showLevels currentId="a" currentName="Salon" levelName="Zemin" onStair={false} lifts={lifts} onTeleport={onTeleport} onExit={onExit} onReset={onReset} />);
  });
};
const media = (touch: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: touch && query.includes('pointer: coarse'), media: query, addEventListener() {}, removeEventListener() {} }));

beforeEach(() => { vi.useFakeTimers(); onTeleport.mockClear(); onExit.mockClear(); onReset.mockClear(); });
afterEach(() => { act(() => root.unmount()); element.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('one slim row: Çık, Başa dön, the status, the level chip and Odalar; the room list is collapsed', async () => {
  await mount();
  const bar = q('walk-bar')!;
  for (const id of ['walk-exit', 'walk-reset', 'walk-status', 'walk-level', 'walk-rooms-toggle']) expect(bar.querySelector(`[data-testid="${id}"]`), id).not.toBeNull();
  expect(q('walk-rooms')).toBeNull();
  expect(q('walk-rooms-toggle')!.getAttribute('aria-expanded')).toBe('false');
  expect(bar.className).not.toContain('flex-wrap'); // one row
});

it('Odalar opens a sheet of 44 px buttons; a pick teleports and closes it; the toggle closes it too', async () => {
  await mount();
  await act(async () => { q('walk-rooms-toggle')!.click(); });
  expect(q('walk-rooms-toggle')!.getAttribute('aria-expanded')).toBe('true');
  const buttons = q('walk-rooms')!.querySelectorAll('button');
  expect(buttons).toHaveLength(2);
  for (const b of buttons) expect(b.className).toContain('min-h-11');
  expect(q('walk-room-a')!.getAttribute('aria-current')).toBe('true');
  await act(async () => { q('walk-room-b')!.click(); });
  expect(onTeleport).toHaveBeenCalledWith('b');
  expect(q('walk-rooms-sheet')).toBeNull();
  await act(async () => { q('walk-rooms-toggle')!.click(); });
  await act(async () => { q('walk-rooms-toggle')!.click(); });
  expect(q('walk-rooms-sheet')).toBeNull();
});

it('Escape closes an open sheet first and does not reach the walk\'s own Escape (leave)', async () => {
  await mount();
  const walkEscape = vi.fn();
  window.addEventListener('keydown', walkEscape);
  await act(async () => { q('walk-rooms-toggle')!.click(); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', cancelable: true })); });
  expect(q('walk-rooms-sheet')).toBeNull();
  expect(walkEscape).not.toHaveBeenCalled();
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', cancelable: true })); });
  expect(walkEscape).toHaveBeenCalledTimes(1); // no sheet: it passes through
  window.removeEventListener('keydown', walkEscape);
});

it('a lift is offered in the sheet and teleports', async () => {
  await mount([{ connectionId: 'c1', toSpaceId: 'b', toLevelName: '1. kat' }]);
  expect(q('walk-lift-c1')).toBeNull();
  await act(async () => { q('walk-rooms-toggle')!.click(); });
  await act(async () => { q('walk-lift-c1')!.click(); });
  expect(onTeleport).toHaveBeenCalledWith('b');
});

it('the key hint shows on entry and is gone after 4 s', async () => {
  media(false);
  await mount();
  expect(q('walk-hint')!.textContent).toBe('homes.overview.walkHint');
  await act(async () => { vi.advanceTimersByTime(WALK_HINT_MS - 1); });
  expect(q('walk-hint')).not.toBeNull();
  await act(async () => { vi.advanceTimersByTime(2); });
  expect(q('walk-hint')).toBeNull();
});

it('a touch-only device gets "left: walk, right: look" instead of the key hint, also auto-hiding', async () => {
  media(true);
  await mount();
  expect(q('walk-hint')!.textContent).toBe('homes.overview.walkHintTouch');
  await act(async () => { vi.advanceTimersByTime(WALK_HINT_MS + 1); });
  expect(q('walk-hint')).toBeNull();
});

it('the top row respects the safe areas', async () => {
  await mount();
  const cls = q('walk-bar')!.parentElement!.className;
  expect(cls).toContain('safe-area-inset-top');
  expect(cls).toContain('safe-area-inset-left');
  expect(cls).toContain('safe-area-inset-right');
});
