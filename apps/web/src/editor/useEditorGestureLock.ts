import { useEffect } from 'react';

/**
 * Task 65 (part A): while the editor page is mounted the browser page itself must not zoom, scroll or rubber-band:
 * the editor owns every gesture (the 3D canvas, the sheets and the HUD). Everything this changes is restored on
 * unmount, so every other page keeps pinch zoom (an accessibility feature).
 *
 * - viewport meta gets `minimum-scale=1, maximum-scale=1, user-scalable=no` (WKWebView and Android honour it);
 * - iOS Safari ignores the meta since iOS 10, so its `gesture*` events are cancelled instead;
 * - a stuck page zoom heals: the meta is re-asserted when `visualViewport.scale` stays above 1, and a keyboard that
 *   leaves the visual viewport shifted is scrolled back;
 * - `html` and `body` do not scroll or overscroll; `data-editor-lock` on `<html>` scopes the CSS in `styles.css`
 *   (it also reaches the portalled and sibling dialogs that sit outside the editor root).
 */
export const EDITOR_LOCK_ATTRIBUTE = 'data-editor-lock';
export const LOCKED_VIEWPORT_SUFFIX = 'minimum-scale=1, maximum-scale=1, user-scalable=no';
/** The visual viewport scale above which the page counts as zoomed (float noise stays below). */
const ZOOMED_SCALE = 1.01;
/** A visual viewport shifted by more than this (px) is out of place. */
const OFFSET_PX = 1;
/** How long the heal leaves the meta unlocked before locking it again (the browser re-reads the meta in between). */
const HEAL_GAP_MS = 60;
/** After a field blurs the keyboard still animates away: look again after this long. */
const BLUR_RECHECK_MS = 120;

const GESTURE_EVENTS = ['gesturestart', 'gesturechange', 'gestureend'] as const;

const isTextField = (element: Element | null): boolean => {
  if (!element) return false;
  const tag = element.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (element as HTMLElement).isContentEditable === true;
};

const preventDefault = (event: Event) => event.preventDefault();

/** Sets one inline style property and returns the function that puts back what was there (value and priority). */
function setInlineStyle(element: HTMLElement, property: string, value: string): () => void {
  const previous = element.style.getPropertyValue(property);
  const priority = element.style.getPropertyPriority(property);
  element.style.setProperty(property, value);
  return () => {
    if (previous === '') element.style.removeProperty(property);
    else element.style.setProperty(property, previous, priority);
  };
}

/** Locks the page for gestures; returns the function that restores everything it changed. */
export function applyEditorGestureLock(doc: Document = document, win: Window = window): () => void {
  const html = doc.documentElement;
  const body = doc.body;

  // Viewport meta: remember the exact original, or that there was none.
  let meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const createdMeta = meta === null;
  if (!meta) {
    meta = doc.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=device-width, initial-scale=1.0';
    doc.head.appendChild(meta);
  }
  const viewportMeta = meta;
  const originalContent = viewportMeta.getAttribute('content');
  const base = originalContent ?? '';
  const lockedContent = base ? `${base}, ${LOCKED_VIEWPORT_SUFFIX}` : LOCKED_VIEWPORT_SUFFIX;
  viewportMeta.setAttribute('content', lockedContent);

  // html / body: no scrolling, no rubber band, and the attribute the stylesheet keys on.
  const previousAttribute = html.getAttribute(EDITOR_LOCK_ATTRIBUTE);
  html.setAttribute(EDITOR_LOCK_ATTRIBUTE, '');
  const restoreStyles = [
    setInlineStyle(html, 'overscroll-behavior', 'none'),
    setInlineStyle(html, 'overflow', 'hidden'),
    setInlineStyle(body, 'overscroll-behavior', 'none'),
    setInlineStyle(body, 'overflow', 'hidden'),
  ];

  // Safari's pinch: its gesture events are cancellable, the meta is not honoured.
  const gestureOptions: AddEventListenerOptions = { passive: false };
  for (const type of GESTURE_EVENTS) doc.addEventListener(type, preventDefault, gestureOptions);

  // Heal: a stuck zoom, or a visual viewport the keyboard left shifted.
  const viewport = win.visualViewport;
  let healTimer: ReturnType<typeof setTimeout> | undefined;
  let blurTimer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (!viewport || isTextField(doc.activeElement)) return;
    if (viewport.scale > ZOOMED_SCALE) {
      if (healTimer !== undefined) return;
      // Re-assert the limits: unlock for a moment, then lock again, so the browser re-reads the meta.
      viewportMeta.setAttribute('content', base ? `${base}, maximum-scale=10, user-scalable=yes` : 'maximum-scale=10, user-scalable=yes');
      healTimer = setTimeout(() => {
        healTimer = undefined;
        viewportMeta.setAttribute('content', lockedContent);
      }, HEAL_GAP_MS);
    } else if (Math.abs(viewport.offsetTop) > OFFSET_PX || Math.abs(viewport.offsetLeft) > OFFSET_PX) {
      win.scrollTo(0, 0);
    }
  };
  const onFocusOut = () => {
    if (blurTimer !== undefined) clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      blurTimer = undefined;
      check();
    }, BLUR_RECHECK_MS);
  };
  viewport?.addEventListener('resize', check);
  viewport?.addEventListener('scroll', check);
  doc.addEventListener('focusout', onFocusOut);

  return () => {
    for (const type of GESTURE_EVENTS) doc.removeEventListener(type, preventDefault, gestureOptions);
    viewport?.removeEventListener('resize', check);
    viewport?.removeEventListener('scroll', check);
    doc.removeEventListener('focusout', onFocusOut);
    if (healTimer !== undefined) clearTimeout(healTimer);
    if (blurTimer !== undefined) clearTimeout(blurTimer);

    if (createdMeta) viewportMeta.remove();
    else if (originalContent === null) viewportMeta.removeAttribute('content');
    else viewportMeta.setAttribute('content', originalContent);

    if (previousAttribute === null) html.removeAttribute(EDITOR_LOCK_ATTRIBUTE);
    else html.setAttribute(EDITOR_LOCK_ATTRIBUTE, previousAttribute);
    for (const undo of restoreStyles) undo();
  };
}

/** Mount once from the editor page. */
export function useEditorGestureLock(): void {
  useEffect(() => applyEditorGestureLock(), []);
}
