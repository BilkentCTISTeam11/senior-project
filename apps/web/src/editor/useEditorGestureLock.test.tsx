// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyEditorGestureLock, EDITOR_LOCK_ATTRIBUTE, LOCKED_VIEWPORT_SUFFIX, useEditorGestureLock } from './useEditorGestureLock';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ORIGINAL = 'width=device-width, initial-scale=1.0, viewport-fit=cover';

/** A controllable `window.visualViewport`. */
class FakeViewport extends EventTarget {
  scale = 1;
  offsetTop = 0;
  offsetLeft = 0;
}

let meta: HTMLMetaElement;
let viewport: FakeViewport;
let scrollTo: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  meta = document.createElement('meta');
  meta.name = 'viewport';
  meta.content = ORIGINAL;
  document.head.append(meta);
  viewport = new FakeViewport();
  Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true });
  scrollTo = vi.fn();
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  document.documentElement.style.overflow = 'clip';
  document.body.style.overflow = 'scroll';
});

afterEach(() => {
  vi.useRealTimers();
  meta.remove();
  document.documentElement.removeAttribute('style');
  document.body.removeAttribute('style');
  document.documentElement.removeAttribute(EDITOR_LOCK_ATTRIBUTE);
  Reflect.deleteProperty(window, 'visualViewport');
});

describe('applyEditorGestureLock', () => {
  it('locks the viewport meta, html attribute and html/body styles, and restores them exactly', () => {
    const setProperty = vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty');
    const removeProperty = vi.spyOn(CSSStyleDeclaration.prototype, 'removeProperty');
    const restore = applyEditorGestureLock();
    expect(meta.getAttribute('content')).toBe(`${ORIGINAL}, ${LOCKED_VIEWPORT_SUFFIX}`);
    expect(document.documentElement.hasAttribute(EDITOR_LOCK_ATTRIBUTE)).toBe(true);
    expect(document.documentElement.style.overflow).toBe('hidden');
    expect(document.body.style.overflow).toBe('hidden');
    // jsdom does not know overscroll-behavior: the property is checked on the way in and out instead.
    expect(setProperty).toHaveBeenCalledWith('overscroll-behavior', 'none');
    expect(setProperty.mock.instances.length).toBeGreaterThanOrEqual(4);

    restore();
    expect(meta.getAttribute('content')).toBe(ORIGINAL);
    expect(document.documentElement.hasAttribute(EDITOR_LOCK_ATTRIBUTE)).toBe(false);
    expect(document.documentElement.style.overflow).toBe('clip');
    expect(document.body.style.overflow).toBe('scroll');
    expect(removeProperty).toHaveBeenCalledWith('overscroll-behavior');
    setProperty.mockRestore();
    removeProperty.mockRestore();
  });

  it('creates a viewport meta when the page has none and removes it again', () => {
    meta.remove();
    const restore = applyEditorGestureLock();
    const created = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    expect(created?.content).toContain('user-scalable=no');
    restore();
    expect(document.querySelector('meta[name="viewport"]')).toBeNull();
    document.head.append(meta);
  });

  it('cancels the Safari gesture events while locked and adds and removes the same non-passive listeners', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const restore = applyEditorGestureLock();
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      expect(add).toHaveBeenCalledWith(type, expect.any(Function), { passive: false });
      const event = new Event(type, { cancelable: true });
      document.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    restore();
    for (const [type, handler, options] of add.mock.calls.filter(([type]) => String(type).startsWith('gesture')))
      expect(remove).toHaveBeenCalledWith(type, handler, options);
    expect(remove).toHaveBeenCalledWith('focusout', expect.any(Function));
    const after = new Event('gesturestart', { cancelable: true });
    document.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
    add.mockRestore();
    remove.mockRestore();
  });

  it('heals a stuck zoom by unlocking the meta for a moment and locking it again', () => {
    const restore = applyEditorGestureLock();
    const locked = meta.getAttribute('content');
    viewport.scale = 1.6;
    viewport.dispatchEvent(new Event('resize'));
    expect(meta.getAttribute('content')).not.toBe(locked);
    expect(meta.getAttribute('content')).toContain('user-scalable=yes');
    viewport.dispatchEvent(new Event('scroll')); // a second event during the gap does not stack timers
    vi.advanceTimersByTime(100);
    expect(meta.getAttribute('content')).toBe(locked);
    restore();
  });

  it('does not touch the meta while a text field is focused (the keyboard zooms the visual viewport)', () => {
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    const restore = applyEditorGestureLock();
    const locked = meta.getAttribute('content');
    viewport.scale = 1.6;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(200);
    expect(meta.getAttribute('content')).toBe(locked);
    restore();
    input.remove();
  });

  it('scrolls the page back when the keyboard leaves the visual viewport shifted', () => {
    const input = document.createElement('input');
    document.body.append(input);
    const restore = applyEditorGestureLock();
    input.focus();
    viewport.offsetTop = 40;
    input.blur();
    vi.advanceTimersByTime(200);
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockClear();
    viewport.offsetTop = 0.5; // within tolerance
    viewport.dispatchEvent(new Event('resize'));
    expect(scrollTo).not.toHaveBeenCalled();
    restore();
    input.remove();
  });

  it('stops listening to the visual viewport once restored', () => {
    const restore = applyEditorGestureLock();
    restore();
    viewport.scale = 2;
    viewport.offsetTop = 30;
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(300);
    expect(meta.getAttribute('content')).toBe(ORIGINAL);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('clears a pending heal timer on restore so the meta is not locked again afterwards', () => {
    const restore = applyEditorGestureLock();
    viewport.scale = 2;
    viewport.dispatchEvent(new Event('resize'));
    restore();
    vi.advanceTimersByTime(300);
    expect(meta.getAttribute('content')).toBe(ORIGINAL);
  });
});

describe('useEditorGestureLock', () => {
  let host: HTMLDivElement;
  let root: Root;
  function Probe() {
    useEditorGestureLock();
    return null;
  }
  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => host.remove());

  it('applies while mounted and restores on unmount', () => {
    act(() => root.render(<Probe />));
    expect(document.documentElement.hasAttribute(EDITOR_LOCK_ATTRIBUTE)).toBe(true);
    expect(meta.getAttribute('content')).toContain('maximum-scale=1');
    act(() => root.unmount());
    expect(document.documentElement.hasAttribute(EDITOR_LOCK_ATTRIBUTE)).toBe(false);
    expect(meta.getAttribute('content')).toBe(ORIGINAL);
  });
});
