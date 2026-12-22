// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { FrontStylePicture, HubPicture, TypePicture } from './StoragePictures';

/** 09m3: the storage pictures are plain, decorative SVG; each type and style draws something different, and the markup is stable (DOM snapshot, not pixels). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
const html = async (node: React.ReactNode) => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(node));
  return container.innerHTML;
};
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('storage pictures', () => {
  it('draws a different, aria-hidden picture for every wardrobe type', async () => {
    const seen = new Set<string>();
    for (const type of ['wardrobe-hinged', 'wardrobe-sliding', 'wardrobe-open'] as const) {
      const out = await html(<TypePicture type={type} />);
      expect(out).toContain('aria-hidden="true"');
      seen.add(out);
      await act(async () => root.unmount());
      container.remove();
    }
    expect(seen.size).toBe(3);
  });

  it('draws a different picture for every front style and every hub type, none for the kitchen', async () => {
    const styles = new Set<string>();
    for (const style of ['flat', 'shaker', 'fluted', 'cane']) {
      styles.add(await html(<FrontStylePicture style={style} />));
      await act(async () => root.unmount());
      container.remove();
    }
    expect(styles.size).toBe(4);
    const hub = new Set<string>();
    for (const art of ['wardrobe', 'bookcase', 'tv', 'vestiyer'] as const) {
      hub.add(await html(<HubPicture art={art} />));
      await act(async () => root.unmount());
      container.remove();
    }
    expect(hub.size).toBe(4);
    expect(await html(<HubPicture art="kitchen" />)).toBe('');
  });

  it('keeps its markup small and stable', async () => {
    const out = await html(
      <>
        <TypePicture type="wardrobe-hinged" />
        <FrontStylePicture style="shaker" />
      </>,
    );
    expect(out).toMatchInlineSnapshot(`"<svg width="72" height="100" viewBox="0 0 72 100" class="text-ink-950" aria-hidden="true" focusable="false"><rect x="6" y="4" width="60" height="88" rx="2" class="fill-ink-100" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round" stroke-linecap="round"></rect><rect x="9" y="7" width="26" height="82" class="fill-white" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round" stroke-linecap="round"></rect><rect x="37" y="7" width="26" height="82" class="fill-white" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round" stroke-linecap="round"></rect><circle cx="31" cy="50" r="1.8" fill="currentColor"></circle><circle cx="41" cy="50" r="1.8" fill="currentColor"></circle><line x1="10" y1="96" x2="62" y2="96" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round" stroke-linecap="round"></line></svg><svg width="22" height="28" viewBox="0 0 28 36" aria-hidden="true" focusable="false" data-testid="front-style-shaker"><rect x="2" y="2" width="24" height="32" rx="1.5" fill="currentColor" fill-opacity="0.1" stroke="currentColor" stroke-width="2"></rect><rect x="7" y="7" width="14" height="22" fill="none" stroke="currentColor" stroke-width="1.6"></rect></svg>"`);
  });
});
