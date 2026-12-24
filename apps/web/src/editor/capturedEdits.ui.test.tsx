// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { EditorAnnouncements } from './capturedAccessibility';
import { CapturedObjectToolbar, HiddenCapturedList } from './CapturedObjectToolbar';
import { FloorPlanView } from './FloorPlanView';
import { CatalogSheet } from './sheets/CatalogSheet';
import { resetCatalogMemory } from './catalogMemory';
import type * as CatalogFiltersModule from './catalogFilters';
import { useEditorStore } from './editor.store';
import { handleCapturedKey } from './capturedKeyboard';

const mocks = vi.hoisted(() => ({
  products: vi.fn(),
  categories: vi.fn(),
  me: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('../catalog/catalog.api', () => ({
  useInfiniteProducts: mocks.products,
  useProducts: () => ({ data: undefined }),
  formatPrice: () => '1 TRY',
  offerPriceFormat: () => () => '1 TRY',
}));
// The category chips' result counts are not this file's subject (CatalogSheet.filters.test.tsx): an unknown count keeps a chip.
vi.mock('./catalogFilters', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogFiltersModule>()),
  useProductTotals: () => ({ totals: [], pending: false }),
}));
vi.mock('../catalog/categories.api', () => ({ useCategoryTree: mocks.categories }));
vi.mock('../auth/auth.api', () => ({ useMe: mocks.me }));
vi.mock('./editor.api', () => ({ fetchProductsBatch: mocks.fetch }));
vi.mock('../api/client', () => ({ isApiError: () => false }));
vi.mock('../configurator/modular.api', () => ({ fetchModularByProduct: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, args?: { count?: number; name?: string }) =>
      `${key}${args?.count !== undefined ? ` (${args.count})` : ''}${args?.name ? `: ${args.name}` : ''}`,
  }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const room = RoomDocumentSchema.parse({
  schemaVersion: 1,
  source: 'CAPTURE',
  originClass: 'A',
  floorPolygon: [
    [0, 0],
    [6, 0],
    [6, 5],
    [0, 5],
  ],
  ceilingHeight: 3,
  capturedObjects: [
    {
      id: 'scan',
      category: 'refrigerator',
      width: 0.6,
      depth: 0.7,
      height: 1.8,
      position: { x: 2, y: 0, z: 2 },
      rotationY: 0,
      colorHex: '#eeeeee',
    },
  ],
});
const scene = emptyScene('room');
let root: Root;
let container: HTMLDivElement;
const render = (element: React.ReactNode) => act(() => root.render(element));
const click = (label: string) =>
  act(() => {
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    );
    expect(button, label).toBeDefined();
    button!.click();
  });
beforeEach(() => {
  resetCatalogMemory();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  useEditorStore
    .getState()
    .load({ designId: 'd', roomId: 'room', name: 'D', version: 1, room, scene, products: [] });
  useEditorStore.setState({ cameraMode: 'ORBIT', sheet: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  mocks.categories.mockReturnValue({
    isSuccess: true,
    data: [
      {
        id: 'root',
        slug: 'appliances',
        name: 'Appliances',
        children: [
          {
            id: 'fridge',
            slug: 'buzdolabi',
            name: 'Fridges',
            children: [{ id: 'small', slug: 'small', name: 'Small fridges', children: [] }],
          },
        ],
      },
    ],
  });
  mocks.products.mockReturnValue({
    isPending: false,
    data: {
      pages: [
        {
          items: [
            {
              id: 'p',
              name: 'Product',
              vendor: { companyName: 'Vendor' },
              width: 0.6,
              depth: 0.6,
              height: 1.8,
              price: 1,
              currency: 'TRY',
              has3d: true,
              isBundle: false,
              bundleItemCount: 0,
            },
          ],
        },
      ],
    },
  });
  mocks.me.mockReturnValue({ data: { entitlements: { placementsPerDesign: { limit: 3 } } } });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('labels selected scan, swatches, rotate/nudge, replacement and reset with touch targets', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  render(
    <>
      <CapturedObjectToolbar />
      <EditorAnnouncements />
    </>,
  );
  expect(container.textContent).toContain('Refrigerator');
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    'editor.selectedScanned',
  );
  expect(container.querySelectorAll('fieldset button[aria-label]')).toHaveLength(12);
  for (const button of container.querySelectorAll('button'))
    expect(button.className).toMatch(/(?:size|min-h)-11/);
  click('editor.rotateRight');
  expect(useEditorStore.getState().past).toHaveLength(1);
  const x = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === 'editor.nudge.xPlus',
  )!;
  act(() => x.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })));
  expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.move?.dx).toBe(0.01);
  click('editor.resetCaptured');
  expect(useEditorStore.getState().scene).not.toHaveProperty('capturedEdits');
});
it.each(['structure.column', 'openings.door', 'surfaces.floor.wood'])(
  'renders only hide, colour and reset for %s',
  (category) => {
    act(() => {
      useEditorStore.setState({
        room: { ...room, capturedObjects: [{ ...room.capturedObjects[0]!, category }] },
      });
      useEditorStore.getState().selectCaptured('scan');
    });
    render(<CapturedObjectToolbar />);
    expect(container.textContent).toContain('editor.hideCaptured');
    expect(container.textContent).not.toContain('editor.nudge');
    expect(container.textContent).not.toContain('editor.replaceCaptured');
    expect(container.querySelector('input[type="number"]')).toBeNull();
  },
);
it('hides from the toolbar and restores from the labelled list with one undo step', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  render(
    <>
      <CapturedObjectToolbar />
      <HiddenCapturedList />
      <EditorAnnouncements />
    </>,
  );
  click('editor.hideCaptured');
  expect(container.querySelector('summary')?.textContent).toContain('(1)');
  expect(container.querySelector('fieldset')).toBeNull();
  click('editor.showCaptured');
  expect(container.querySelector('summary')).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toBe('');
  expect(useEditorStore.getState().past).toHaveLength(2);
});
it('plan selects effective polygons, uses colour and world translation, and omits hidden/replaced scans', () => {
  render(<FloorPlanView />);
  const before = container.querySelector('[data-captured-id="scan"]')!.getAttribute('points');
  act(() =>
    container
      .querySelector<SVGElement>('[data-captured-id="scan"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true })),
  );
  expect(useEditorStore.getState().selectedCapturedId).toBe('scan');
  act(() => {
    useEditorStore.getState().nudgeCaptured('scan', 0.5, 0);
    useEditorStore.getState().colorCaptured('scan', '#123456');
  });
  expect(container.querySelector('[data-captured-id="scan"]')!.getAttribute('points')).not.toBe(
    before,
  );
  expect(container.querySelector('[data-captured-id="scan"]')!.getAttribute('fill')).toBe(
    '#123456',
  );
  act(() => useEditorStore.getState().hideCaptured('scan', true));
  expect(container.querySelector('[data-captured-id]')).toBeNull();
  act(() =>
    useEditorStore.setState({
      scene: {
        ...scene,
        items: [
          {
            id: 'replacement',
            productId: 'p',
            assetVersion: 1,
            variantId: null,
            anchor: 'FLOOR',
            origin: 'MANUAL',
            position: { x: 2, y: 0, z: 2 },
            rotationY: 0,
          },
        ],
        capturedEdits: [{ capturedId: 'scan', replacedByItemId: 'replacement' }],
      },
    }),
  );
  expect(container.querySelector('[data-captured-id]')).toBeNull();
});
it('Delete/Backspace hide captured selection and leave placed items untouched; R and arrows respect permissions', () => {
  const items = [
    {
      id: 'p',
      productId: 'p',
      assetVersion: 1,
      variantId: null,
      anchor: 'FLOOR' as const,
      origin: 'MANUAL' as const,
      position: { x: 4, y: 0, z: 2 },
      rotationY: 0,
    },
  ];
  for (const key of ['Delete', 'Backspace']) {
    useEditorStore.setState({ scene: { ...scene, items }, selectedCapturedId: 'scan' });
    expect(
      handleCapturedKey({
        key,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        preventDefault: vi.fn(),
      }),
    ).toBe(true);
    expect(useEditorStore.getState().scene?.items).toEqual(items);
    expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.hidden).toBe(true);
  }
  useEditorStore.setState({ scene, selectedCapturedId: 'scan' });
  handleCapturedKey({
    key: 'ArrowRight',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
  });
  expect(useEditorStore.getState().scene?.capturedEdits?.[0]?.move?.dx).toBe(0.01);
  useEditorStore.setState({
    room: {
      ...room,
      capturedObjects: [{ ...room.capturedObjects[0]!, category: 'structure.column' }],
    },
    past: [],
  });
  handleCapturedKey({
    key: 'r',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
  });
  expect(useEditorStore.getState().past).toHaveLength(0);
});
it('starts at a non-root branch, exposes children, sends the anchor to server and excludes bundles', () => {
  render(
    <CatalogSheet
      onClose={vi.fn()}
      branch="buzdolabi"
      mode="replace"
      replaceTarget={{ kind: 'captured', id: 'scan' }}
      allowsAnchor="FLOOR"
    />,
  );
  expect(mocks.products).toHaveBeenLastCalledWith(
    expect.objectContaining({ category: 'buzdolabi', allowsAnchor: 'FLOOR', pageSize: 40 }),
    expect.anything(),
  );
  expect(container.textContent).toContain('Small fridges');
  expect(container.textContent).toContain('editor.capturedSurfaceNote');
  click('Small fridges');
  expect(mocks.products).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'small' }), expect.anything());
});
it('an unknown start branch keeps its query scope, retains anchor; captured quota disables picking but item replacement does not', () => {
  mocks.me.mockReturnValue({ data: { entitlements: { placementsPerDesign: { limit: 0 } } } });
  render(
    <CatalogSheet
      onClose={vi.fn()}
      branch="renamed"
      mode="replace"
      replaceTarget={{ kind: 'captured', id: 'scan' }}
      allowsAnchor="WALL"
    />,
  );
  expect(mocks.products).toHaveBeenLastCalledWith(
    expect.objectContaining({ category: 'renamed', allowsAnchor: 'WALL' }),
    expect.anything(),
  );
  const productButton = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Product'),
    )!;
  expect(productButton().disabled).toBe(true);
  expect(container.textContent).toContain('editor.placementLimit');
  render(
    <CatalogSheet
      onClose={vi.fn()}
      mode="replace"
      replaceTarget={{ kind: 'item', id: 'item' }}
      allowsAnchor="WALL"
    />,
  );
  expect(productButton().disabled).toBe(false);
});
it('does not client-filter SURFACE cards returned by server; bundles alone are excluded', () => {
  mocks.products.mockReturnValue({
    data: {
      pages: [
        {
          items: [
            {
              id: 'surface',
              name: 'Surface result',
              vendor: { companyName: 'V' },
              width: 1,
              depth: 1,
              height: 1,
              anchorType: 'SURFACE',
              bundleItemCount: 0,
            },
            { id: 'bundle', name: 'Bundle', isBundle: true, vendor: { companyName: 'V' } },
          ],
        },
      ],
    },
  });
  render(
    <CatalogSheet
      onClose={vi.fn()}
      mode="replace"
      replaceTarget={{ kind: 'captured', id: 'scan' }}
      allowsAnchor="FLOOR"
    />,
  );
  expect(mocks.products).toHaveBeenLastCalledWith(expect.objectContaining({ allowsAnchor: 'FLOOR' }), expect.anything());
  expect(container.textContent).toContain('Surface result');
  expect(container.textContent).not.toContain('Bundle');
});

it('keeps one initially empty live region, announces selection and hide, and restores focus to the menu trigger', () => {
  render(
    <>
      <button data-editor-menu-trigger>Menu</button>
      <EditorAnnouncements />
      <CapturedObjectToolbar />
    </>,
  );
  const region = container.querySelector('[role="status"]')!;
  expect(region.textContent).toBe('');
  act(() => useEditorStore.getState().selectCaptured('scan'));
  expect(container.querySelector('[role="status"]')).toBe(region);
  expect(region.textContent).toContain('editor.selectedScanned');
  const hide = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent === 'editor.hideCaptured',
  )!;
  act(() => hide.focus());
  click('editor.hideCaptured');
  expect(container.querySelector('[role="status"]')).toBe(region);
  expect(region.textContent).toBe('editor.hiddenCapturedNotice');
  expect(document.activeElement).toBe(container.querySelector('[data-editor-menu-trigger]'));
});
it('shows applied swatch rings and accessible colour names, and closes the palette before deselecting', () => {
  act(() => useEditorStore.getState().selectCaptured('scan'));
  render(<CapturedObjectToolbar />);
  const selected = container.querySelector<HTMLButtonElement>('fieldset [aria-pressed="true"]')!;
  expect(selected.className).toContain('ring-2');
  expect(selected.getAttribute('aria-label')).toContain('editor.capturedColours.');
  expect(selected.getAttribute('aria-label')).not.toContain('#');
  expect(selected.querySelector('span')!.className).toContain('border-2');
  const details = container.querySelector('details')!;
  act(() => {
    details.open = true;
    selected.focus();
    selected.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  });
  expect(details.open).toBe(false);
  expect(useEditorStore.getState().selectedCapturedId).toBe('scan');
  expect(document.activeElement).toBe(container.querySelector('summary'));
  act(() => useEditorStore.setState({ cameraMode: 'FLOOR_PLAN' }));
  expect(container.querySelector('fieldset')).toBeNull();
});
it.each(['loading', 'error', 'missing'])(
  'keeps the start branch scope during %s, also when the loaded tree lacks the slug',
  (status) => {
    mocks.categories.mockReturnValue({ isSuccess: status === 'missing', data: undefined });
    render(<CatalogSheet onClose={vi.fn()} branch="dekorasyon" />);
    expect(mocks.products).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: 'dekorasyon' }),
      expect.anything(),
    );
  },
);
it('captured keys respect open sheets and dialog focus and do not prevent defaults for forbidden/no-op edits', () => {
  useEditorStore.getState().selectCaptured('scan');
  const event = () => ({
    key: 'Delete',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault: vi.fn(),
  });
  useEditorStore.getState().openSheet('catalog');
  const sheetKey = event();
  expect(handleCapturedKey(sheetKey)).toBe(false);
  expect(sheetKey.preventDefault).not.toHaveBeenCalled();
  useEditorStore.getState().openSheet(null);
  render(
    <div role="dialog" tabIndex={-1}>
      Dialog
    </div>,
  );
  act(() => container.querySelector<HTMLElement>('[role="dialog"]')!.focus());
  const dialogKey = event();
  expect(handleCapturedKey(dialogKey)).toBe(false);
  expect(dialogKey.preventDefault).not.toHaveBeenCalled();
  render(<div />);
  useEditorStore.setState({
    room: {
      ...room,
      capturedObjects: [{ ...room.capturedObjects[0]!, category: 'structure.column' }],
    },
  });
  const rotate = { ...event(), key: 'r' };
  expect(handleCapturedKey(rotate)).toBe(false);
  expect(rotate.preventDefault).not.toHaveBeenCalled();
  const nudge = { ...event(), key: 'ArrowUp' };
  expect(handleCapturedKey(nudge)).toBe(false);
  expect(nudge.preventDefault).not.toHaveBeenCalled();
});
it.each(['success', 'anchor', 'quota', 'gone'])(
  'handles %s after a captured replacement product fetch',
  async (result) => {
    const onClose = vi.fn();
    let resolve!: (products: unknown[]) => void;
    mocks.fetch.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render(
      <>
        <button data-editor-menu-trigger>Menu</button>
        <CatalogSheet
          onClose={onClose}
          mode="replace"
          replaceTarget={{ kind: 'captured', id: 'scan' }}
          allowsAnchor="FLOOR"
        />
      </>,
    );
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Product'),
    )!;
    act(() => button.click());
    if (result === 'quota')
      act(() =>
        mocks.me.mockReturnValue({ data: { entitlements: { placementsPerDesign: { limit: 0 } } } }),
      );
    if (result === 'quota') {
      // The original limit was 3; fill the scene during the pending request.
      act(() =>
        useEditorStore.setState({
          scene: {
            ...scene,
            items: Array.from({ length: 3 }, (_, i) => ({
              id: String(i),
              productId: 'p',
              assetVersion: 1,
              variantId: null,
              anchor: 'FLOOR',
              origin: 'MANUAL',
              position: { x: 4, y: 0, z: 3 },
              rotationY: 0,
            })),
          },
        }),
      );
    }
    if (result === 'gone')
      act(() => useEditorStore.setState({ room: { ...room, capturedObjects: [] } }));
    await act(async () =>
      resolve([
        {
          id: 'p',
          name: 'P',
          width: 0.6,
          depth: 0.6,
          height: 1.8,
          anchorType: result === 'anchor' ? 'WALL' : 'FLOOR',
          fixtureType: 'NONE',
          asset: { version: 1, glbUrl: 'p.glb' },
          assetVersions: [],
        },
      ]),
    );
    if (result === 'quota') {
      expect(container.textContent).toContain('editor.placementLimit');
      expect(onClose).not.toHaveBeenCalled();
    } else if (result === 'anchor') {
      expect(container.textContent).toContain('editor.replaceAnchorRefused');
      expect(onClose).not.toHaveBeenCalled();
    } else {
      expect(onClose).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(container.querySelector('[data-editor-menu-trigger]'));
    }
  },
);

it.each([false, true])(
  'uses direction labels with desktop-only shift hints (touch=%s)',
  (touch) => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: touch })),
    );
    act(() => useEditorStore.getState().selectCaptured('scan'));
    render(<CapturedObjectToolbar />);
    const nudge = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent === 'editor.nudge.xPlus',
    )!;
    expect(nudge.textContent).not.toContain('5 cm');
    expect(nudge.getAttribute('title')).toBe(touch ? null : 'editor.capturedNudgeHint');
    expect(container.textContent).toContain('editor.capturedRotationDegrees');
  },
);
