// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PlacedItem, type RoomDocument, emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import type * as ApiClient from '../api/client';
import i18n from '../i18n';
import { type EditorProduct, fetchTemplateCatalog } from './editor.api';
import { useEditorStore } from './editor.store';
import { CostSheet } from './sheets/CostSheet';

/** CV3-01b §5/§6.1/§7 in the editor: the template catalogue from the reads, the stored baseline and the cost panel. */
const api = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof ApiClient>()), api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const payload = {
  params: { width: { min: 0.3, max: 1.2, step: 0.05 }, height: { min: 0.72, max: 0.72 }, depth: { min: 0.35, max: 0.6, step: 0.01 } },
  options: {}, finishKinds: ['frontFinish'], slots: [],
};
const options = { frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }] };
/** CV3-02a §8: the options read carries the line's six carcass defaults (here a 0.12 m plinth). */
const lineCarcass = { panelT: 0.018, backT: 0.008, plinthH: 0.12, worktopT: 0.04, toeRecess: 0.05, wallUnitBottom: 1.45 };
const product = (id: string, extra: Partial<EditorProduct> = {}): EditorProduct => ({
  displayOnly: false,
  id, slug: id, name: id === 'module' ? 'Alt modül' : 'Kanepe', price: id === 'module' ? 0 : 100, currency: 'TRY', width: 0.6, depth: 0.56,
  height: 0.72, anchorType: 'FLOOR', allowedAnchors: ['FLOOR'], categorySlug: 'x', categoryId: `cat-${id}`, fixtureType: 'NONE',
  thumbnailUrl: null, available: true, vendor: { id: `v-${id}`, slug: `v-${id}`, companyName: `V ${id}` }, variants: [],
  asset: null, assetVersions: [], ...extra,
});
const template = product('module', {
  configTemplate: { lineId: '01900000-0000-7000-8000-000000000001', lineStatus: 'ACTIVE', moduleType: 'BASE', currentRev: 2 },
  vendor: { id: 'platform', slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri' },
});
const config = { templateRev: 1, width: 0.9, height: 0.72, depth: 0.56, options: {} };
const item = (id: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'module', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const reads = (path: string) => {
  if (path.startsWith('/config-templates/revisions'))
    return Promise.resolve([1, 2].map((rev) => ({ productId: 'module', rev, payloadVersion: 1, payload })));
  if (path.startsWith('/config-lines/')) return Promise.resolve({ id: template.configTemplate!.lineId, status: 'ACTIVE', contentVersion: 1, options, carcassDefaults: lineCarcass });
  return Promise.reject(new Error(`unexpected ${path}`));
};

beforeEach(() => {
  api.mockReset();
});

describe('fetchTemplateCatalog (CV3-01b §5, §6.1)', () => {
  it('makes no request for a design without template products', async () => {
    expect((await fetchTemplateCatalog({ items: [item('s', { productId: 'sofa' })] }, [product('sofa')])).size).toBe(0);
    expect(api).not.toHaveBeenCalled();
  });

  it('reads the pinned and current revisions and the line options once, and builds the engine catalogue', async () => {
    api.mockImplementation(reads);
    const catalog = await fetchTemplateCatalog({ items: [item('m1', { config }), item('m2', { config: { ...config, templateRev: 2 } })] }, [template, product('sofa')]);
    expect(api.mock.calls.map(([path]) => decodeURIComponent(path as string))).toEqual([
      '/config-templates/revisions?pairs=module:2,module:1',
      `/config-lines/${template.configTemplate!.lineId}/options`,
    ]);
    expect(catalog.get('module')).toMatchObject({ lineStatus: 'ACTIVE', moduleType: 'BASE', currentRev: 2, available: true });
    expect([...catalog.get('module')!.revisions.keys()]).toEqual([1, 2]);
    expect(catalog.get('module')).toMatchObject({ lineCarcass, lineCarcassKnown: true });
  });

  it('asks nothing of a DRAFT line, neither its options nor its revision pairs (review C7)', async () => {
    api.mockImplementation(reads);
    const draft = { ...template, configTemplate: { ...template.configTemplate!, lineStatus: 'DRAFT' as const } };
    expect((await fetchTemplateCatalog({ items: [item('m1', { config })] }, [draft])).size).toBe(0);
    expect(api).not.toHaveBeenCalled();
  });

  it('a failed revisions or options read never stops the design from opening (review C4)', async () => {
    api.mockImplementation((path: string) => (path.startsWith('/config-templates/') ? Promise.reject(new Error('503')) : reads(path)));
    const noRevisions = await fetchTemplateCatalog({ items: [item('m1', { config })] }, [template]);
    expect(noRevisions.get('module')).toMatchObject({ currentRev: 2, revisions: new Map() });
    expect(noRevisions.get('module')!.lineOptions.frontFinish.map((o) => o.id)).toEqual(['oak']);
    api.mockImplementation((path: string) => (path.startsWith('/config-lines/') ? Promise.reject(new Error('404')) : reads(path)));
    const noOptions = await fetchTemplateCatalog({ items: [item('m1', { config })] }, [template]);
    expect(noOptions.get('module')!.lineOptions).toEqual({ frontFinish: [], handle: [], carcass: [], worktop: [] });
    // CV3-02a review 13: without the read the carcass is unknown (02b draws the proxy), not silently the defaults.
    expect(noOptions.get('module')).toMatchObject({ lineCarcass: { ...lineCarcass, plinthH: 0.1 }, lineCarcassKnown: false });
    expect([...noOptions.get('module')!.revisions.keys()]).toEqual([1, 2]);
  });
});

describe('the editor validates and prices configured modules like the server (CV3-01b §6.3, §7)', () => {
  let root: Root;
  let container: HTMLDivElement;
  const draftModule = product('draft', {
    configTemplate: null, categorySlug: 'mutfak-modulu', available: false,
    vendor: { id: 'platform', slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri' },
  });
  const load = async (customFurnitureEnabled: boolean, withSofa = true) => {
    api.mockImplementation(reads);
    const items = [item('m1', { config }), ...(withSofa ? [item('s1', { productId: 'sofa', position: { x: 4, y: 0, z: 2 } })] : [])];
    const scene = { ...emptyScene('r'), items };
    const products = [template, product('sofa'), draftModule];
    const templates = await fetchTemplateCatalog(scene, products);
    useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene, products, templates, customFurnitureEnabled });
  };
  const renderCost = () => act(() => root.render(<MemoryRouter><CostSheet onClose={() => {}} /></MemoryRouter>));
  beforeEach(async () => {
    await i18n.changeLanguage('tr');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('a stored module on a retired revision only warns; once the baseline no longer holds it, it is CONFIG_REVISION_STALE', async () => {
    await load(true);
    const configIssues = () => useEditorStore.getState().validation!.issues.filter((i) => i.code.startsWith('CONFIG_')).map((i) => `${i.code}:${i.severity}`);
    expect(configIssues()).toEqual(['CONFIG_REVISION_RETIRED:WARNING']);
    useEditorStore.getState().markSaved(2, { ...emptyScene('r'), items: [] });
    expect(configIssues()).toEqual(['CONFIG_REVISION_STALE:BLOCK']);
  });

  it('a cancelled drag keeps the template rules (review C3)', async () => {
    await load(true);
    const s = useEditorStore.getState();
    s.setDragging(true, 1);
    s.cancelDrag();
    expect(useEditorStore.getState().validation!.issues.filter((i) => i.code.startsWith('CONFIG_')).map((i) => `${i.code}:${i.severity}`)).toEqual([
      'CONFIG_REVISION_RETIRED:WARNING',
    ]);
  });

  it('a kitchen-only design does not say "no products placed" next to its configured modules (review C1)', async () => {
    await load(true, false);
    renderCost();
    expect(container.textContent).toContain('Ölçüye özel (fiyat teklifle)');
    expect(container.textContent).not.toContain(i18n.t('editor.costEmpty'));
    await act(async () => load(false, false));
    expect(container.textContent).toContain(i18n.t('editor.costEmpty'));
  });

  it('a platform product never gets a store or product link, configured, plain or of a DRAFT line (review S6)', async () => {
    await load(true);
    act(() => {
      const s = useEditorStore.getState();
      s.commit((scene) => ({ ...scene, items: [...scene.items, item('t1', { position: { x: 1, y: 0, z: 1 } }), item('d1', { productId: 'draft', position: { x: 1, y: 0, z: 3 } })] }));
    });
    renderCost();
    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((href) => href.includes('/v/v-sofa'))).toBe(true);
    expect(hrefs.filter((href) => /renoda-standart-seri|\/p\/(module|draft)\b/.test(href))).toEqual([]);
    expect(container.textContent).not.toContain('Renoda Standart Seri');
  });

  it('the cost panel lists the module under "Ölçüye özel (fiyat teklifle)" without a price or the platform vendor, only with the flag on', async () => {
    await load(true);
    renderCost();
    expect(container.textContent).toContain('Ölçüye özel (fiyat teklifle)');
    expect(container.textContent).toContain('90 × 72 × 56 cm');
    expect(container.textContent).not.toContain('Renoda Standart Seri');
    expect(container.textContent).toContain('V sofa');
    await act(async () => load(false));
    expect(container.textContent).not.toContain('Ölçüye özel (fiyat teklifle)');
    expect(container.textContent).not.toContain('Renoda Standart Seri');
  });
});
