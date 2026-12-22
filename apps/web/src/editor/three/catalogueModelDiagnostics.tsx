import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Box3, type Mesh, type MeshStandardMaterial, type Object3D, Vector3 } from 'three';
import { create } from 'zustand';
import { localCatalogueEnabled } from '../../lib/localCatalogueAssets';

export type CatalogueModelIdentity = { readonly id: string; readonly name: string; readonly url: string };
interface ModelGeometry {
  readonly meshes: number;
  readonly texturedMeshes: number;
  readonly modelSize: readonly number[];
  readonly worldPosition: readonly number[];
  readonly worldYaw: number;
  readonly modelWorldPosition: readonly number[];
}
type ModelRow = CatalogueModelIdentity & {
  state: 'loading' | 'unavailable' | 'error' | 'loaded';
  geometry?: ModelGeometry;
};
interface Observations {
  rows: Record<string, { token: symbol; row: ModelRow }>;
  put: (token: symbol, row: ModelRow) => void;
  remove: (id: string, token: symbol) => void;
}
export const useCatalogueModelStatus = create<Observations>((set) => ({
  rows: {},
  put: (token, row) => set(({ rows }) => ({ rows: { ...rows, [row.id]: { token, row } } })),
  remove: (id, token) => set((state) => {
    if (state.rows[id]?.token !== token) return state;
    const rows = { ...state.rows };
    delete rows[id];
    return { rows };
  }),
}));

export function useCatalogueModelEvidence(identity: CatalogueModelIdentity | undefined, root?: Object3D, original?: Object3D,
  state: ModelRow['state'] = 'loaded') {
  const id = identity?.id, name = identity?.name, url = identity?.url;
  useEffect(() => {
    if (!localCatalogueEnabled() || id === undefined || name === undefined || url === undefined) return;
    const token = Symbol(id);
    let geometry: ModelGeometry | undefined;
    if (root && original) {
      let meshes = 0, texturedMeshes = 0;
      root.updateWorldMatrix(true, true);
      original.traverse((object) => {
        const mesh = object as Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        meshes++;
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        if (materials.some((mat) => (mat as MeshStandardMaterial).map?.image)) texturedMeshes++;
      });
      let placed = root;
      while (placed.parent && placed.name !== `placed-item-${id}`) placed = placed.parent;
      const box = new Box3().setFromObject(original);
      const modelSize = box.getSize(new Vector3()).toArray();
      if (meshes > 0 && !box.isEmpty() && modelSize.every(Number.isFinite)) geometry = {
        meshes, texturedMeshes, modelSize, worldPosition: placed.getWorldPosition(new Vector3()).toArray(),
        worldYaw: Math.atan2(placed.matrixWorld.elements[8]!, placed.matrixWorld.elements[10]!),
        modelWorldPosition: root.getWorldPosition(new Vector3()).toArray(),
      };
    }
    const store = useCatalogueModelStatus.getState();
    let publicUrl = '';
    try { const parsed = new URL(url); publicUrl = parsed.origin + parsed.pathname; } catch { /* No reportable absolute URL. */ }
    store.put(token, { id, name, url: publicUrl, state: state === 'loaded' && !geometry ? 'error' : state, ...(geometry ? { geometry } : {}) });
    return () => store.remove(id, token);
  }, [id, name, url, root, original, state]);
}

export function CatalogueFallbackEvidence({ identity, state }: { identity: CatalogueModelIdentity; state: 'loading' | 'unavailable' | 'error' }) {
  useCatalogueModelEvidence(identity, undefined, undefined, state);
  return null;
}

export function CatalogueModelDiagnostics() {
  const { i18n } = useTranslation();
  const all = useCatalogueModelStatus((state) => state.rows);
  const tr = i18n.language?.startsWith('tr');
  if (!localCatalogueEnabled()) return null;
  const rows = Object.values(all).map(({ row }) => row).sort((a, b) => a.id.localeCompare(b.id));
  if (!rows.length) return null;
  const loaded = rows.filter(({ state }) => state === 'loaded').length;
  const pending = rows.some(({ state }) => state === 'loading');
  return (
    <details className="absolute bottom-16 left-3 z-20 max-w-80 rounded-lg bg-white/90 px-2 py-1 text-xs text-ink-800 shadow" data-testid="catalogue-model-summary">
      <summary className="cursor-pointer" data-loaded={loaded} data-total={rows.length} data-loading={pending}>
        {tr ? `Katalog modelleri: ${loaded}/${rows.length} yüklendi` : `Catalogue models: ${loaded}/${rows.length} loaded`}
      </summary>
      <ul>
        {rows.map(({ id, name, state, geometry }) => (
          <li key={id} data-testid="catalogue-model-row" data-item-id={id} data-model-name={name} data-state={state} data-geometry={geometry && JSON.stringify(geometry)}>
            {name} · {state === 'loaded' ? (tr ? '3B model' : '3D model') : state === 'loading' ? (tr ? 'Yükleniyor' : 'Loading')
              : state === 'unavailable' ? (tr ? 'Model yok. Yer tutucu gösteriliyor.' : 'No model. Showing placeholder.')
                : (tr ? 'Model kullanılamıyor. Yer tutucu gösteriliyor.' : 'Model unavailable. Showing placeholder.')}
          </li>
        ))}
      </ul>
    </details>
  );
}
