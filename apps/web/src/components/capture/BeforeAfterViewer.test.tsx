// @vitest-environment jsdom
import type { CaptureReviewView } from '@keyif/scene-schema';
import type { i18n as I18n } from 'i18next';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BeforeAfterViewer } from './BeforeAfterViewer';
import { captureTestI18n } from './captureTestI18n';
import { repairPhasesOf, useRepairPanes } from './repairPanes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom'] as const;
/** `repairReview` as `repairReviewMetadata` builds it (apps/api/src/assets/vendor-assets.controller.ts): every link signed anew per response. */
const repairReview = (signature: number, phases: readonly ('before' | 'after')[] = ['before', 'after'], extra: Record<string, unknown> = {}) => ({
  sourceAssetId: 'root', state: 'DONE',
  analysis: { openBase: true, strategy: 'CAP', skipReasons: [], boundaryEdgeCount: 12, nonManifoldEdgeCount: 3 },
  previews: Object.fromEntries(phases.map((phase) => [phase, VIEWS.map((view) => ({ view, width: 256, height: 256, contentType: 'image/webp', url: `https://storage.test/review/${phase}/${view}.webp?X-Amz-Signature=${signature}` }))])),
  ...extra,
});

const retry = vi.fn();
function Harness({ review, identity = 'a1:t1', initial = 'front' }: { review: unknown; identity?: string; initial?: CaptureReviewView }) {
  const [view, setView] = useState<CaptureReviewView>(initial);
  const { panes, both } = useRepairPanes(review);
  return (
    <div data-both={both}>
      <BeforeAfterViewer identity={identity} panes={panes} selectedView={view} onSelectView={setView} onRetry={retry} />
    </div>
  );
}

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
const show = (review: unknown, props: { identity?: string; initial?: CaptureReviewView } = {}, instance = i18n) =>
  act(async () => root.render(<I18nextProvider i18n={instance}><Harness review={review} {...props} /></I18nextProvider>));
const images = () => [...host.querySelectorAll('img')];
const visible = () => images().filter((img) => !img.hidden);
const radios = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
const checked = () => radios().find((r) => r.getAttribute('aria-checked') === 'true')?.textContent;
const key = (name: string) => act(async () => {
  (document.activeElement ?? radios()[0]!).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
});
const fire = (img: HTMLImageElement, type: 'load' | 'error') => act(async () => { img.dispatchEvent(new Event(type)); });

beforeEach(async () => {
  retry.mockClear();
  i18n = await captureTestI18n({ lng: 'en' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('BeforeAfterViewer: panes', () => {
  it('a repaired version: "Before repair" beside "After repair", both showing the same view', async () => {
    await show(repairReview(1));
    expect([...host.querySelectorAll('figcaption')].map((c) => c.textContent)).toEqual(['Before repair', 'After repair']);
    expect(host.querySelector('[data-both="true"]')).not.toBeNull();
    expect(visible().map((img) => img.alt)).toEqual(['Before repair, Front view', 'After repair, Front view']);
    expect(visible().map((img) => new URL(img.src).pathname)).toEqual(['/review/before/front.webp', '/review/after/front.webp']);
    // Side by side from 640 px, stacked below.
    expect(host.querySelector('.grid')!.className).toContain('sm:grid-cols-2');
    expect(host.querySelector('.grid')!.className).not.toMatch(/(^| )grid-cols-2/);
  });

  it('one phase: a single pane "Renders of the scan", in one column', async () => {
    await show(repairReview(1, ['before']));
    expect([...host.querySelectorAll('figcaption')].map((c) => c.textContent)).toEqual(['Renders of the scan']);
    expect(host.querySelector('[data-both="false"]')).not.toBeNull();
    expect(host.querySelector('.grid')!.className).not.toContain('grid-cols-2');
    expect(visible().map((img) => img.alt)).toEqual(['Renders of the scan, Front view']);
  });

  it.each([undefined, null, {}, { previews: {} }, { previews: { before: [] } }, { previews: 'x' }, 'x'])('no renders (%j): nothing is drawn', async (review) => {
    await show(review);
    expect(host.querySelector('[data-both]')!.innerHTML).toBe('');
  });

  it('every image has an alt text from pane and view, its size, and the axes caption is shown; it is not a slider', async () => {
    await show(repairReview(1));
    expect(images()).toHaveLength(12);
    expect(new Set(images().map((img) => img.alt)).size).toBe(12);
    for (const img of images()) {
      expect(img.alt).toMatch(/^(Before|After) repair, (Front|Back|Left|Right|Top|Bottom) view$/);
      expect([img.width, img.height]).toEqual([256, 256]);
    }
    expect(host.textContent).toContain('Views follow the file\'s axes. On a repaired model "front" can show the back, and before and after can be turned against each other.');
    expect(host.querySelector('input[type="range"], [role="slider"]')).toBeNull();
  });

  it('reads previews and nothing else: analysis numbers and unknown fields never reach the page', async () => {
    await show(repairReview(1, ['before', 'after'], { score: 34, flaws: [{ code: 'HOLE' }], noteTr: 'gizli' }));
    expect(host.textContent).not.toMatch(/12|34|CAP|HOLE|gizli|openBase/);
  });

  it('the parser leaves out unknown views, repeated views, and anything that is not an http(s) link', () => {
    const { before, after } = repairPhasesOf({
      previews: {
        before: [
          { view: 'top', url: 'https://s.test/top' }, { view: 'front', url: 'https://s.test/front', width: 256, height: -1 }, { view: 'front', url: 'https://s.test/front2' },
          { view: 'inside', url: 'https://s.test/x' }, { view: 'back', url: 'javascript:alert(1)' }, { view: 'left' }, null, 'x',
        ],
        after: 'none',
      },
    });
    expect(before).toEqual([{ view: 'front', source: { url: 'https://s.test/front' }, width: 256, height: undefined }, { view: 'top', source: { url: 'https://s.test/top' }, width: undefined, height: undefined }]);
    expect(after).toEqual([]);
  });
});

describe('BeforeAfterViewer: the view buttons are a radio group', () => {
  it('six radios with one checked and one tab stop; clicking switches both panes', async () => {
    await show(repairReview(1));
    expect(host.querySelector('[role="radiogroup"]')!.getAttribute('aria-label')).toBe('View');
    expect(radios().map((r) => r.textContent)).toEqual(['Front', 'Back', 'Left', 'Right', 'Top', 'Bottom']);
    expect(checked()).toBe('Front');
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);
    await act(async () => radios()[4]!.click());
    expect(checked()).toBe('Top');
    expect(visible().map((img) => img.alt)).toEqual(['Before repair, Top view', 'After repair, Top view']);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, -1, -1, -1, 0, -1]);
  });

  it('arrow keys move the selection and the focus, wrapping; Home and End jump', async () => {
    await show(repairReview(1));
    radios()[0]!.focus();
    await key('ArrowRight');
    expect(checked()).toBe('Back');
    expect(document.activeElement).toBe(radios()[1]);
    await key('ArrowDown');
    expect(checked()).toBe('Left');
    await key('ArrowLeft');
    await key('ArrowUp');
    expect(checked()).toBe('Front');
    await key('ArrowLeft');
    expect(checked()).toBe('Bottom');
    expect(document.activeElement).toBe(radios()[5]);
    await key('ArrowRight');
    expect(checked()).toBe('Front');
    await key('End');
    expect(checked()).toBe('Bottom');
    await key('Home');
    expect(checked()).toBe('Front');
    expect(document.activeElement).toBe(radios()[0]);
    await key('a');
    expect(checked()).toBe('Front');
  });

  it('the buttons are at least 44 px high (new controls on vendor pages, D10)', async () => {
    await show(repairReview(1));
    for (const radio of radios()) expect(radio.className).toMatch(/\bmin-h-11\b/);
  });

  it('a view only one pane has: the other pane says so; a selected view no pane has falls to the first', async () => {
    const review = repairReview(1);
    (review.previews.after as unknown[]).splice(1, 1); // the after phase has no "back"
    await show(review, { initial: 'back' });
    expect(checked()).toBe('Back');
    expect(visible().map((img) => img.alt)).toEqual(['Before repair, Back view']);
    expect(host.querySelector('[data-review-pane="after"]')!.textContent).toContain('No render for this view.');

    const frontOnly = { previews: { before: [{ view: 'front', url: 'https://s.test/f', width: 256, height: 256 }] } };
    await show(frontOnly, { initial: 'top', identity: 'a2:t1' });
    expect(radios().map((r) => r.textContent)).toEqual(['Front']);
    expect(checked()).toBe('Front');
    expect(visible()).toHaveLength(1);
  });
});

describe('BeforeAfterViewer: signed links are held by identity (D3)', () => {
  it('two responses with different links for the same version cause no second image load', async () => {
    await show(repairReview(1));
    const first = images();
    const firstLinks = first.map((img) => img.src);
    expect(firstLinks.every((src) => src.endsWith('X-Amz-Signature=1'))).toBe(true);
    await show(repairReview(2));
    await show(repairReview(3));
    // The same elements with the same links: nothing was remounted and no `src` changed, so the browser loads nothing.
    expect(images()).toEqual(first);
    expect(images().map((img) => img.src)).toEqual(firstLinks);
  });

  it('switching the view loads nothing either: every view is mounted from the start', async () => {
    await show(repairReview(1));
    const first = images();
    await act(async () => radios()[3]!.click());
    await show(repairReview(2));
    expect(images()).toEqual(first);
    expect(images().every((img) => img.src.endsWith('X-Amz-Signature=1'))).toBe(true);
    expect(visible().map((img) => img.alt)).toEqual(['Before repair, Right view', 'After repair, Right view']);
  });

  it('a new version (another identity) takes the new links', async () => {
    await show(repairReview(1));
    await show(repairReview(2), { identity: 'a1:t2' });
    expect(images().every((img) => img.src.endsWith('X-Amz-Signature=2'))).toBe(true);
  });

  it('an error takes the link of the next response once, for that image only, and asks for nothing itself', async () => {
    await show(repairReview(1));
    const others = images().slice(1);
    await fire(images()[0]!, 'error');
    expect(retry).not.toHaveBeenCalled();
    // Until a response brings another link the image says it could not be loaded.
    expect(host.querySelector('[data-review-pane="before"] [role="alert"]')?.textContent).toBe('The image could not be loaded.');
    expect(images()).toEqual(others);
    await show(repairReview(2));
    const again = visible()[0]!;
    expect(again.src).toBe('https://storage.test/review/before/front.webp?X-Amz-Signature=2');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    // The eleven that had not failed kept their element and their first link.
    expect(images().slice(1)).toEqual(others);
    expect(others.every((img) => img.src.endsWith('X-Amz-Signature=1'))).toBe(true);
  });

  it('a second failure shows "could not be loaded" with a retry that refetches; later links are not tried on their own', async () => {
    await show(repairReview(1));
    await fire(images()[0]!, 'error');
    await show(repairReview(2));
    await fire(visible()[0]!, 'error');
    const failed = host.querySelector('[data-review-image-failed]')!;
    expect(failed.querySelector('[role="alert"]')!.textContent).toBe('The image could not be loaded.');
    await show(repairReview(3));
    expect(images()).toHaveLength(11);
    const button = failed.querySelector('button')!;
    expect(button.textContent).toBe('Try again');
    expect(button.className).toMatch(/\bmin-h-11\b/);
    await act(async () => button.click());
    expect(retry).toHaveBeenCalledTimes(1);
    await show(repairReview(4));
    expect(visible()[0]!.src).toBe('https://storage.test/review/before/front.webp?X-Amz-Signature=4');
    expect(images()).toHaveLength(12);
  });

  it('a loaded image keeps its link for good', async () => {
    await show(repairReview(1));
    for (const img of images()) await fire(img, 'load');
    const first = images();
    await show(repairReview(2));
    expect(images()).toEqual(first);
    expect(images().every((img) => img.src.endsWith('X-Amz-Signature=1'))).toBe(true);
  });
});

describe('BeforeAfterViewer with missing texts (D7; the instance falls back to tr as production does)', () => {
  const noKey = () => {
    expect(host.innerHTML).not.toMatch(/captureReview\.|captureAdvice\./);
  };

  it('a view label no language holds: that view has no button and no image; the rest stays', async () => {
    await show(repairReview(1), {}, await captureTestI18n({ missing: ['captureReview.view.top'] }));
    expect(radios().map((r) => r.textContent)).toEqual(['Front', 'Back', 'Left', 'Right', 'Bottom']);
    expect(images()).toHaveLength(10);
    noKey();
  });

  it('a pane label no language holds: that pane is left out', async () => {
    await show(repairReview(1), {}, await captureTestI18n({ missing: ['captureReview.pane.before'] }));
    expect([...host.querySelectorAll('figcaption')].map((c) => c.textContent)).toEqual(['After repair']);
    noKey();
  });

  it('the caption, the group label, the alt pattern and the failure texts missing: dropped, never printed as keys', async () => {
    const instance = await captureTestI18n({ missing: ['captureReview.axesNote', 'captureReview.viewsLabel', 'captureReview.alt', 'captureReview.loadFailed', 'captureReview.retry', 'captureReview.noView'] });
    await show(repairReview(1), {}, instance);
    expect(host.querySelector('[role="radiogroup"]')!.hasAttribute('aria-label')).toBe(false);
    expect(visible()[0]!.alt).toBe('Before repair · Front');
    await fire(images()[0]!, 'error');
    expect(host.querySelector('[data-review-image-failed]')!.textContent).toBe('');
    noKey();
  });

  it('every label missing: nothing is drawn', async () => {
    await show(repairReview(1), {}, await captureTestI18n({ missing: ['captureReview'] }));
    expect(host.querySelector('[data-both]')!.innerHTML).toBe('');
  });

  it('a label only English lacks is shown in Turkish', async () => {
    await show(repairReview(1), {}, await captureTestI18n({ lng: 'en', missingInEn: ['captureReview.pane.before', 'captureReview.view.front'] }));
    expect(host.querySelector('figcaption')!.textContent).toBe('Onarımdan önce');
    expect(radios()[0]!.textContent).toBe('Ön');
  });
});
