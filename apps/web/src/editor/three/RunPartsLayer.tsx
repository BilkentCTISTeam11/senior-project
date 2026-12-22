/**
 * CV3-04 §8.3–§8.7 — the run parts (worktop, plinth with returns, cornice) of every attached run, drawn from the one
 * memoised `runPartsFor` selector (M1). One `<group>` per run, one mesh per `group:materialKey` (≤ 2 per BASE run, ≤ 1 per
 * WALL run). Geometry is rebuilt on the run's parts, materials on their looks; both are disposed on change and unmount.
 *
 * Fade (D10 parity): a run on a room wall fades with that wall, exactly as its modules (`itemFadeAlpha`, after the shell's
 * fade loop, through `applyItemFade` and its transparent-flip recompile); while one of its members (or a guest of one) is
 * selected it stays at least half visible. Runs on interior-wall faces never fade. The meshes never take a pointer, so a
 * tap on the worktop reaches the module under it (m11: a tap on the overhang falls through to the floor). The worktop
 * casts and receives shadows; plinth and cornice only receive.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { type BufferGeometry, Group, Mesh, type MeshStandardMaterial } from 'three';
import { runPartGroup, runPartsToMeshData, type RunPart, type TemplateCatalog } from '@keyif/scene-engine';
import { cabinetLookOf, type CabinetLook } from '../materials';
import { selectRunParts, useEditorStore } from '../editor.store';
import { runFade } from '../runs';
import { createCabinetMaterial, useCabinetEnvIntensity, useCabinetEnvironment } from './cabinetMaterials';
import { requestLampShadowRefresh } from './lampShadows';
import { toGeometry } from './meshData';
import { renderTag } from '../render/renderTags';
import { applyItemFade, itemFadeAlpha, shellFade } from './shellFade';

const noRaycast = () => undefined;

/** The look of one mesh: a worktop key, or a front key for plinth and cornice; the option's own colour as a fallback. */
function lookOf(group: string, part: RunPart, templates: TemplateCatalog, lineId: string | null): CabinetLook {
  const kind = group === 'worktop' ? 'worktop' : 'frontFinish';
  let colourHex: string | undefined;
  if (part.finishId !== null && lineId !== null)
    for (const entry of templates.values())
      if (entry.lineId === lineId) {
        colourHex = entry.lineOptions[kind].find((o) => o.id === part.finishId)?.colourHex;
        break;
      }
  return cabinetLookOf(group === 'worktop' ? 'worktop' : 'front', { materialKey: part.materialKey, ...(colourHex ? { colourHex } : {}) });
}

export function RunPartsLayer() {
  const selection = useEditorStore(selectRunParts);
  return (
    <>
      {[...selection.result.runs].map(([runId, { parts }]) =>
        parts.length ? (
          <RunPartsGroup
            key={runId}
            runId={runId}
            parts={parts}
            fadeWall={selection.layout.runs.get(runId)?.frame?.roomWallIndex ?? null}
            lineId={selection.layout.runs.get(runId)?.members.find((m) => m.lineId !== null)?.lineId ?? null}
          />
        ) : null,
      )}
    </>
  );
}

function RunPartsGroup({ runId, parts, fadeWall, lineId }: { runId: string; parts: readonly RunPart[]; fadeWall: number | null; lineId: string | null }) {
  const templates = useEditorStore((s) => s.templates);
  const geometryKey = JSON.stringify(parts.map((p) => [p.key, p.role, p.materialKey, p.quad, p.y, p.cutouts, p.frame]));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `geometryKey` names every input the geometry reads
  const geometries = useMemo(() => new Map([...runPartsToMeshData(parts)].map(([key, mesh]) => [key, toGeometry(mesh)] as const)), [geometryKey]);
  const looksKey = JSON.stringify([lineId, parts.map((p) => [runPartGroup(p), p.materialKey, p.finishId])]);
  const looks = useMemo(() => {
    const out = new Map<string, CabinetLook>();
    for (const part of parts) {
      const group = runPartGroup(part);
      const key = `${group}:${part.materialKey}`;
      if (!out.has(key)) out.set(key, lookOf(group, part, templates, lineId));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `looksKey` and the catalogue name every input
  }, [looksKey, templates]);
  // Per run, never shared: the fade writes opacity (§8.4). Grain textures are shared per key by `createCabinetMaterial`.
  const environment = useCabinetEnvironment();
  const materials = useMemo(() => new Map([...looks].map(([key, look]) => [key, createCabinetMaterial(look, environment)] as const)), [looks, environment]);
  useCabinetEnvIntensity(materials);
  useEffect(() => () => geometries.forEach((g: BufferGeometry) => g.dispose()), [geometries]);
  useEffect(() => () => materials.forEach((m: MeshStandardMaterial) => m.dispose()), [materials]);
  const group = useMemo(() => {
    const g = new Group();
    g.name = `run-parts:${runId}`;
    // LV-8i: the wall fade hides this group (`applyItemFade`); the render draws it. A fresh object per instance (the fade writes userData).
    g.userData = renderTag('keep');
    for (const [key, geometry] of geometries) {
      const material = materials.get(key);
      if (!material) continue;
      const kind = key.slice(0, key.indexOf(':'));
      const mesh = new Mesh(geometry, material);
      mesh.name = `run-part:${runId}:${kind}`;
      mesh.userData.runPart = kind;
      mesh.castShadow = kind === 'worktop';
      mesh.receiveShadow = true;
      // m11: never a pointer target; `applyItemFade` keeps whatever raycast it finds, so this stays off.
      mesh.raycast = noRaycast;
      g.add(mesh);
    }
    return g;
  }, [geometries, materials, runId]);
  // The sun's map is drawn on demand: a geometry change (a store change too, but be explicit) redraws it. Not while
  // dragging (04c review 5): `Lights` redraws every frame then anyway.
  useEffect(() => {
    if (!useEditorStore.getState().dragging) requestLampShadowRefresh();
  }, [geometries]);
  // §8.5: at least half visible while one of its members, or a guest of one, is selected (m10: accepted look).
  const selected = useEditorStore((s) => {
    const id = s.selectedId;
    if (!id) return false;
    const root = runFade(s.room, s.scene, s.templates).roots.get(id) ?? id;
    return selectRunParts(s).layout.memberOf.get(root) === runId;
  });
  const faded = useRef(1);
  useFrame(() => {
    const base = fadeWall === null ? 1 : itemFadeAlpha({ anchor: 'FLOOR' }, shellFade, fadeWall);
    const alpha = selected ? Math.max(0.5, base) : base;
    if (alpha === 1 && faded.current === 1) return;
    faded.current = alpha;
    applyItemFade(group, alpha);
  });
  return <primitive object={group} />;
}
