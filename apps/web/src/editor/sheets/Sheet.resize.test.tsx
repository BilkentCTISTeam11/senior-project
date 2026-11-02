// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as I18n from 'react-i18next';
import { cn } from '../../lib/cn';
import { FLOAT_SHADOW } from '../chrome/Fab';
import { Sheet, type SheetSnap } from './Sheet';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof I18n>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'tr' } }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** AI-12 F1: wrapper 800 px, header 56, footer 120, no safe-area inset (top gap 12). */
const sizes = { H: 800, header: 56, footer: 120 };
const media = { md: false, short: false, reduced: false };
let clock = 0;
let root: Root;
let host: HTMLDivElement;
const restore: (() => void)[] = [];

function stub<T extends object, K extends keyof T>(target: T, key: K, value: T[K]) {
  const had = Object.prototype.hasOwnProperty.call(target, key);
  const previous = target[key];
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  restore.push(() => (had ? Object.defineProperty(target, key, { configurable: true, writable: true, value: previous }) : delete target[key]));
}

beforeEach(() => {
  Object.assign(sizes, { H: 800, header: 56, footer: 120 });
  Object.assign(media, { md: false, short: false, reduced: false });
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches:
      (query.includes('min-width: 768px') && media.md) ||
      (query.includes('max-height: 480px') && media.short) ||
      (query.includes('prefers-reduced-motion') && media.reduced),
    addEventListener() {},
    removeEventListener() {},
  }));
  stub(HTMLElement.prototype, 'getBoundingClientRect', function (this: HTMLElement) {
    const height = this.getAttribute('role') === 'dialog' ? sizes.H : this.hasAttribute('data-sheet-header') ? sizes.header : this.hasAttribute('data-sheet-footer') ? sizes.footer : 0;
    return { x: 0, y: 0, top: 0, left: 0, bottom: height, right: 0, width: 0, height, toJSON() {} } as DOMRect;
  });
  stub(HTMLElement.prototype, 'setPointerCapture', function () {});
  stub(HTMLElement.prototype, 'releasePointerCapture', function () {});
  stub(HTMLElement.prototype, 'hasPointerCapture', function () {
    return true;
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  while (restore.length) restore.pop()!();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface Options {
  resizable?: boolean;
  defaultSnap?: SheetSnap;
  snapKey?: string;
  footer?: boolean;
  keyboardInset?: boolean;
  modeless?: boolean;
  onClose?: () => void;
}
function render({ resizable = true, defaultSnap = 'half', snapKey = 'a', footer = true, keyboardInset, modeless = true, onClose = vi.fn() }: Options = {}) {
  act(() =>
    root.render(
      <Sheet title="AI" onClose={onClose} resizable={resizable} defaultSnap={defaultSnap} snapKey={snapKey} modeless={modeless} keyboardInset={keyboardInset} largeClose testId="ai-sheet">
        <textarea data-testid="brief" />
        {footer && <footer data-sheet-footer>footer</footer>}
      </Sheet>,
    ),
  );
  return onClose;
}

const dialog = () => host.querySelector<HTMLElement>('[data-testid="ai-sheet"]')!;
const handle = () => host.querySelector<HTMLElement>('[data-testid="ai-sheet-handle"]');
const card = () => dialog().querySelector<HTMLElement>(':scope > div.pointer-events-auto')!;
const sheetHeight = () => card().style.getPropertyValue('--sheet-h');
const closeButton = () => host.querySelector<HTMLElement>('[data-sheet-header] button')!;
const title = () => host.querySelector<HTMLElement>('[data-sheet-header] h2')!;

function pointer(target: Element, type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture', clientY: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: 0 });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'touch' } });
  act(() => {
    target.dispatchEvent(event);
  });
}
/** Drags `target` from y0 by `dy` (negative: up) in `steps` moves `msPerStep` apart, then releases after `holdMs`. */
function dragBy(target: Element, dy: number, { steps = 4, msPerStep = 200, holdMs = 10, y0 = 400 } = {}) {
  pointer(target, 'pointerdown', y0);
  for (let i = 1; i <= steps; i += 1) {
    clock += msPerStep;
    pointer(target, 'pointermove', y0 + (dy * i) / steps);
  }
  clock += holdMs;
  pointer(target, 'pointerup', y0 + dy);
}
const key = (k: string) =>
  act(() => {
    handle()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });

// peek = max(0.30·800, 56 + 120 + 8) = 240; half = 0.52·800 = 416; full = 800 − 12 = 788.
const HEIGHTS = { peek: '240px', half: '416px', full: '788px' };

describe('snaps', () => {
  it('opens at the default snap of its snapKey, keeps the user snap, and resets when snapKey changes', () => {
    render({ defaultSnap: 'full', snapKey: 'idle' });
    expect(dialog().dataset.snap).toBe('full');
    expect(sheetHeight()).toBe(HEIGHTS.full);
    key('Home');
    expect(dialog().dataset.snap).toBe('peek');
    render({ defaultSnap: 'full', snapKey: 'idle' });
    expect(dialog().dataset.snap).toBe('peek');
    render({ defaultSnap: 'half', snapKey: 'review' });
    expect(dialog().dataset.snap).toBe('half');
    expect(sheetHeight()).toBe(HEIGHTS.half);
    render({ defaultSnap: 'peek', snapKey: 'applied' });
    expect(dialog().dataset.snap).toBe('peek');
    expect(sheetHeight()).toBe(HEIGHTS.peek);
  });

  it('peek has a 220 px floor without a footer', () => {
    sizes.H = 640;
    render({ defaultSnap: 'peek', footer: false });
    expect(sheetHeight()).toBe('220px');
  });

  it('dragging up from half reaches full', () => {
    render({ defaultSnap: 'half' });
    dragBy(handle()!, -380);
    expect(dialog().dataset.snap).toBe('full');
    expect(sheetHeight()).toBe(HEIGHTS.full);
  });

  it('the title row is a drag zone too', () => {
    render({ defaultSnap: 'half' });
    dragBy(title(), -380);
    expect(dialog().dataset.snap).toBe('full');
  });

  it('a slow release between two snaps goes to the nearest one', () => {
    render({ defaultSnap: 'half' });
    dragBy(handle()!, -100); // 516: nearer half (416) than full (788)
    expect(dialog().dataset.snap).toBe('half');
    expect(sheetHeight()).toBe(HEIGHTS.half);
    dragBy(handle()!, -260); // 676: nearer full
    expect(dialog().dataset.snap).toBe('full');
    dragBy(handle()!, 500); // 288: nearer peek (240)
    expect(dialog().dataset.snap).toBe('peek');
  });

  it('a fling moves one snap in its direction', () => {
    render({ defaultSnap: 'peek' });
    dragBy(handle()!, -60, { steps: 2, msPerStep: 20 }); // 300, 3 px/ms up: next snap above is half
    expect(dialog().dataset.snap).toBe('half');
    dragBy(handle()!, 60, { steps: 2, msPerStep: 20 }); // 356 down: next snap below is peek
    expect(dialog().dataset.snap).toBe('peek');
  });

  it('a downward fling from peek calls onClose exactly once', () => {
    const onClose = render({ defaultSnap: 'peek' });
    dragBy(handle()!, 40, { steps: 2, msPerStep: 10 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a slow release more than 64 px below peek closes; less does not', () => {
    const onClose = render({ defaultSnap: 'peek' });
    dragBy(handle()!, 50); // 190 ≥ 176: back to peek
    expect(onClose).not.toHaveBeenCalled();
    expect(sheetHeight()).toBe(HEIGHTS.peek);
    dragBy(handle()!, 80); // 160 < 176
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the height follows the finger within [0.6·peek, full] during the drag, with the transition off', () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 0; // already ran
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    render({ defaultSnap: 'peek' });
    pointer(handle()!, 'pointerdown', 400);
    pointer(handle()!, 'pointermove', 600);
    expect(sheetHeight()).toBe('144px'); // 0.6 · 240
    expect(card().dataset.dragging).toBe('true');
    expect(card().className).toContain('data-[dragging=true]:transition-none');
    pointer(handle()!, 'pointermove', -1000);
    expect(sheetHeight()).toBe(HEIGHTS.full);
    pointer(handle()!, 'pointercancel', -1000);
    expect(card().dataset.dragging).toBeUndefined();
    expect(sheetHeight()).toBe(HEIGHTS.peek);
  });

  it('a lost pointer capture ends the drag and restores the snap', () => {
    const onClose = render({ defaultSnap: 'half' });
    pointer(handle()!, 'pointerdown', 400);
    pointer(handle()!, 'pointermove', 100);
    pointer(handle()!, 'lostpointercapture', 100);
    expect(card().dataset.dragging).toBeUndefined();
    expect(sheetHeight()).toBe(HEIGHTS.half);
    // The drag is over: a stray release neither snaps nor closes, and a new tap works.
    pointer(handle()!, 'pointerup', 900);
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog().dataset.snap).toBe('half');
    pointer(handle()!, 'pointerdown', 400);
    pointer(handle()!, 'pointerup', 400);
    expect(dialog().dataset.snap).toBe('full');
  });
});

describe('tap and keys', () => {
  it('a tap on the grab bar and Enter/Space cycle peek → half → full → peek', () => {
    render({ defaultSnap: 'peek' });
    const order: (string | undefined)[] = [];
    for (let i = 0; i < 3; i += 1) {
      pointer(handle()!, 'pointerdown', 400);
      pointer(handle()!, 'pointermove', 403); // under 6 px: still a tap
      pointer(handle()!, 'pointerup', 403);
      order.push(dialog().dataset.snap);
    }
    expect(order).toEqual(['half', 'full', 'peek']);
    key('Enter');
    expect(dialog().dataset.snap).toBe('half');
    key(' ');
    expect(dialog().dataset.snap).toBe('full');
    key('Enter');
    expect(dialog().dataset.snap).toBe('peek');
  });

  it('a tap on the title does nothing (it is no longer a button)', () => {
    render({ defaultSnap: 'half' });
    expect(title().closest('button')).toBeNull();
    pointer(title(), 'pointerdown', 400);
    pointer(title(), 'pointerup', 400);
    expect(dialog().dataset.snap).toBe('half');
  });

  it('Arrow, Home and End update aria-valuenow and aria-valuetext', () => {
    render({ defaultSnap: 'half' });
    const h = handle()!;
    expect(h.getAttribute('role')).toBe('slider');
    expect(h.getAttribute('aria-orientation')).toBe('vertical');
    expect(h.getAttribute('aria-label')).toBe('editor.sheet.resize');
    expect(h.getAttribute('aria-valuemin')).toBe('0');
    expect(h.getAttribute('aria-valuemax')).toBe('2');
    expect(h.tabIndex).toBe(0);
    expect(h.className).toContain('size-11');
    const state = () => [handle()!.getAttribute('aria-valuenow'), handle()!.getAttribute('aria-valuetext')];
    expect(state()).toEqual(['1', 'editor.sheet.snap.half']);
    key('ArrowUp');
    expect(state()).toEqual(['2', 'editor.sheet.snap.full']);
    key('ArrowUp');
    expect(state()).toEqual(['2', 'editor.sheet.snap.full']);
    key('ArrowDown');
    key('ArrowDown');
    expect(state()).toEqual(['0', 'editor.sheet.snap.peek']);
    key('ArrowDown');
    expect(state()).toEqual(['0', 'editor.sheet.snap.peek']);
    key('End');
    expect(state()).toEqual(['2', 'editor.sheet.snap.full']);
    expect(sheetHeight()).toBe(HEIGHTS.full);
    key('Home');
    expect(state()).toEqual(['0', 'editor.sheet.snap.peek']);
  });

  it('tapping X calls onClose once and leaves the snap unchanged (m1)', () => {
    const onClose = render({ defaultSnap: 'half' });
    const x = closeButton();
    pointer(x, 'pointerdown', 400);
    pointer(x, 'pointermove', 380);
    pointer(x, 'pointerup', 380);
    act(() => x.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog().dataset.snap).toBe('half');
    expect(sheetHeight()).toBe(HEIGHTS.half);
  });
});

describe('motion, keyboard and layouts', () => {
  it('animates snaps, but not with reduced motion', () => {
    render();
    expect(card().className).toContain('transition-[height]');
    expect(card().className).toContain('motion-reduce:transition-none');
    act(() => root.unmount());
    root = createRoot(host);
    media.reduced = true;
    render();
    expect(card().className).not.toContain('transition');
  });

  it('keyboard (M1): the card keeps its full height and only the --kb-inset padding lifts the content', () => {
    sizes.H = 640;
    stub(window, 'innerHeight', 640);
    vi.stubGlobal('visualViewport', { height: 340, offsetTop: 0, addEventListener() {}, removeEventListener() {} });
    render({ defaultSnap: 'full', keyboardInset: true, modeless: false });
    const topGap = 12;
    expect(dialog().style.getPropertyValue('--kb-inset')).toBe('300px');
    expect(sheetHeight()).toBe(`${640 - topGap}px`);
    // (jsdom drops `var()` from inline styles, so the card's `paddingBottom: var(--kb-inset)` is not readable here.)
    const contentBox = parseFloat(sheetHeight()) - parseFloat(dialog().style.getPropertyValue('--kb-inset'));
    expect(contentBox).toBe(640 - topGap - 300);
  });

  it('on a sheet with keyboard padding, focusing a text field at peek or half moves the sheet to full first', () => {
    render({ defaultSnap: 'half', keyboardInset: true });
    act(() => host.querySelector<HTMLTextAreaElement>('[data-testid="brief"]')!.focus());
    expect(dialog().dataset.snap).toBe('full');
    expect(sheetHeight()).toBe(HEIGHTS.full);
  });

  it('without keyboard padding a focused text field keeps the snap', () => {
    render({ defaultSnap: 'half' });
    act(() => host.querySelector<HTMLTextAreaElement>('[data-testid="brief"]')!.focus());
    expect(dialog().dataset.snap).toBe('half');
  });

  it('re-applies the snap height when the footer resizes (ResizeObserver), but not mid-drag', () => {
    const observers: { callback: () => void; targets: Element[]; disconnected: boolean }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        entry: { callback: () => void; targets: Element[]; disconnected: boolean };
        constructor(callback: () => void) {
          this.entry = { callback, targets: [], disconnected: false };
          observers.push(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.push(target);
        }
        disconnect() {
          this.entry.disconnected = true;
        }
      },
    );
    sizes.H = 640; // peek = max(192, 56 + footer + 8)
    render({ defaultSnap: 'peek' });
    expect(sheetHeight()).toBe('192px');
    const live = observers.filter((o) => !o.disconnected).at(-1)!;
    expect(live.targets[0]!.hasAttribute('data-sheet-footer')).toBe(true);
    sizes.footer = 200;
    act(() => live.callback());
    expect(sheetHeight()).toBe('264px');
    pointer(handle()!, 'pointerdown', 400);
    pointer(handle()!, 'pointermove', 300);
    sizes.footer = 120;
    act(() => live.callback());
    expect(sheetHeight()).toBe('264px'); // the drag owns the height
    pointer(handle()!, 'pointercancel', 300);
  });

  it('works without ResizeObserver (jsdom)', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    render({ defaultSnap: 'peek' });
    expect(sheetHeight()).toBe(HEIGHTS.peek);
  });

  // The card classes exactly as the pre-AI-12 Sheet built them (non-compact).
  const PHONE_CARD = cn(
    'pointer-events-auto relative flex w-full flex-col bg-ink-50 shadow-xl',
    cn('rounded-t-[20px] md:max-h-[calc(100vh-200px)] md:rounded-[20px]', 'max-h-[78%]'),
    FLOAT_SHADOW,
  );
  const SHORT_CARD = cn('pointer-events-auto relative flex w-full flex-col bg-ink-50 shadow-xl', 'max-h-full rounded-[20px]', FLOAT_SHADOW);

  // The card's children as before AI-12: grab bar, title row, scroll body (no wrapper, no overscroll class).
  const PLAIN_CHILDREN = [
    'mx-auto mt-2 h-1 w-10 rounded-full bg-ink-300 md:hidden',
    'flex items-center gap-2 px-5 pb-2 pt-3 md:pt-5',
    'min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1',
  ];
  const cardChildren = () => [...card().children].map((child) => child.getAttribute('class'));

  it('a resizable phone sheet contains the scroll body with overscroll-contain', () => {
    render();
    expect(card().lastElementChild!.className).toContain('overscroll-contain');
  });

  it('layouts (M2): a non-resizable sheet renders exactly as before', () => {
    render({ resizable: false });
    expect(card().className).toBe(PHONE_CARD);
    expect(cardChildren()).toEqual(PLAIN_CHILDREN);
    expect(handle()).toBeNull();
    expect(sheetHeight()).toBe('');
    expect(dialog().dataset.snap).toBeUndefined();
  });

  it.each([
    ['md', 'md' as const, PHONE_CARD],
    ['short', 'short' as const, SHORT_CARD],
  ])('layouts (M2): a resizable sheet at %s renders like a non-resizable one', (_name, layout, expected) => {
    media[layout] = true;
    render({ resizable: false });
    const plain = card().className;
    act(() => root.unmount());
    root = createRoot(host);
    render({ resizable: true });
    expect(card().className).toBe(plain);
    expect(card().className).toBe(expected);
    expect(cardChildren()).toEqual(PLAIN_CHILDREN);
    expect(card().className).not.toContain('h-[var(--sheet-h)]');
    expect(handle()).toBeNull();
    expect(sheetHeight()).toBe('');
  });
});
