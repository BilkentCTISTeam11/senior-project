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
const product = (id: string, extra: Partial<EditorProduct> = {}): EditorProduct => ({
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
  if (path.startsWith('/config-lines/')) return Promise.resolve({ id: template.configTemplate!.lineId, status: 'ACTIVE', contentVersion: 1, options });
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
  });

  it('asks nothing of a DRAFT line (its reads are never served)', async () => {
    api.mockImplementation(reads);
    const draft = { ...template, configTemplate: { ...template.configTemplate!, lineStatus: 'DRAFT' as const } };
    await fetchTemplateCatalog({ items: [item('m1', { config })] }, [draft]);
    expect(api.mock.calls.map(([path]) => String(path)).some((path) => path.startsWith('/config-lines/'))).toBe(false);
  });
});

describe('the editor validates and prices configured modules like the server (CV3-01b §6.3, §7)', () => {
  let root: Root;
  let container: HTMLDivElement;
  const load = async (customFurnitureEnabled: boolean) => {
    api.mockImplementation(reads);
    const scene = { ...emptyScene('r'), items: [item('m1', { config }), item('s1', { productId: 'sofa', position: { x: 4, y: 0, z: 2 } })] };
    const templates = await fetchTemplateCatalog(scene, [template, product('sofa')]);
    useEditorStore.getState().load({
      designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene, products: [template, product('sofa')], templates, customFurnitureEnabled,
    });
  };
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

  it('the cost panel lists the module under "Ölçüye özel (fiyat teklifle)" without a price or the platform vendor, only with the flag on', async () => {
    await load(true);
    act(() => root.render(<MemoryRouter><CostSheet onClose={() => {}} /></MemoryRouter>));
    expect(container.textContent).toContain('Ölçüye özel (fiyat teklifle)');
    expect(container.textContent).toContain('90 × 72 × 56 cm');
    expect(container.textContent).not.toContain('Renoda Standart Seri');
    expect(container.textContent).toContain('V sofa');
    await act(async () => load(false));
    expect(container.textContent).not.toContain('Ölçüye özel (fiyat teklifle)');
    expect(container.textContent).not.toContain('Renoda Standart Seri');
  });
});
