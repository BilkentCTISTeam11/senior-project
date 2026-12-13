// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  nextScrollState,
  registerMobileActionBar,
  useMobileActionBarOffset,
  useScrollCollapse,
} from './launcherLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('nextScrollState', () => {
  it('collapses on a real scroll down past the threshold', () => {
    expect(nextScrollState(false, 300, 200, 2000)).toEqual({ collapsed: true, anchor: 300 });
  });
  it('ignores small movement and keeps the anchor', () => {
    expect(nextScrollState(true, 304, 300, 2000)).toEqual({ collapsed: true, anchor: 300 });
  });
  it('comes back on scroll up', () => {
    expect(nextScrollState(true, 280, 300, 2000)).toEqual({ collapsed: false, anchor: 280 });
  });
  it('stays visible near the top and the bottom', () => {
    expect(nextScrollState(true, 100, 60, 2000).collapsed).toBe(false);
    expect(nextScrollState(true, 1980, 1900, 2000).collapsed).toBe(false);
  });
});

function ScrollProbe({ paused }: { paused: boolean }) {
  return <span data-collapsed={useScrollCollapse(paused)} />;
}
function OffsetProbe() {
  return <span data-offset={String(useMobileActionBarOffset())} />;
}
const attr = (name: string) => container.querySelector('span')!.getAttribute(name);

describe('useScrollCollapse', () => {
  let frames: FrameRequestCallback[] = [];
  function scrollTo(y: number) {
    act(() => {
      Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
      window.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('scroll')); // coalesced into one frame
      expect(frames).toHaveLength(1);
      frames.splice(0).forEach((cb) => cb(0));
    });
  }
  it('toggles only when the direction flips and honours pause', () => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 5000, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    act(() => root.render(<ScrollProbe paused={false} />));
    scrollTo(400);
    expect(attr('data-collapsed')).toBe('true');
    scrollTo(380);
    expect(attr('data-collapsed')).toBe('false');
    scrollTo(600);
    expect(attr('data-collapsed')).toBe('true');
    act(() => root.render(<ScrollProbe paused />));
    expect(attr('data-collapsed')).toBe('false');
  });
});

describe('useMobileActionBarOffset', () => {
  it('sits 12px above the registered bar and clears when it unmounts', () => {
    const bar = document.createElement('div');
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ top: 700, height: 100 } as DOMRect);
    Object.defineProperty(document.documentElement, 'clientHeight', { value: 844, configurable: true });
    act(() => root.render(<OffsetProbe />));
    expect(attr('data-offset')).toBe('null');
    act(() => registerMobileActionBar(bar));
    expect(attr('data-offset')).toBe(String(844 - 700 + 12));
    act(() => registerMobileActionBar(null));
    expect(attr('data-offset')).toBe('null');
  });
});
