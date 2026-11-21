import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { RotateCcw, X } from 'lucide-react';
import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ElementRef, type MutableRefObject, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { BufferAttribute, BufferGeometry, DoubleSide, LineBasicMaterial, MeshBasicMaterial, MeshStandardMaterial, TOUCH, Vector3, type Object3D } from 'three';
import { buildingMassing, buildingMeshes, unitAtFace, type BuildingMassing } from '@keyif/scene-engine';
import type { TFunction } from 'i18next';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Chip } from '../components/ui/Chip';
import { rendererStats } from '../embed/rendererStats';
import { PerfMeter } from '../embed/PerfMeter';
import { useMediaQuery } from '../lib/useMediaQuery';
import { easeInOut, FLY_MS, FOV, isometricPosition, lerpFrame, type CameraFrame } from '../rooms/dollhouseView';
import { skinMaterials } from '../rooms/homeEnvelopeMeshes';
import { applySurroundings, SurroundingsLayer, type SurroundingsView } from '../rooms/homeSurroundings';
import { disposeLevelGeometries, levelGeometries, tintUnit, type LevelGeometry } from './buildingGeometry';
import {
  ALL_LEVELS, frameOfBounds, groundOf, labelAnchors, layoutLabels, massingBounds, massingPrismCount, massingToEngine, northArrowMesh, shownLevelIndexes, unitFlyFrame,
  type Bounds3, type LabelAnchor, type LevelFilter,
} from './buildingScene';
import type { BuildingExteriorScene } from './buildingExteriorModel';
import { useBuildingSkin, useBuildingSurroundings, type BuildingSkin } from './buildingSkin';
import { useBuildingMassing, type BuildingLevel, type MassingBody, type MassingUnitRow, type UnitWarning } from './buildings.api';
import { warningNumbers } from './UnitWarnings';

/**
 * P3-8a Rev 3 R3-6: the 3D building view. Lazy-loaded by `BuildingBody`, so three.js stays out of the buildings chunk.
 *
 * Per building level ONE merged units mesh (vertex colour by unit kind), one slab and one edge-line mesh (`buildingMeshes`), so a
 * building of 8 levels is 24 draws plus the ground and the north arrow. Everything is memoised on the massing body: a camera move
 * never re-renders React, and a selection, a level filter or a refetch of an unchanged body rebuilds no geometry (a selection only
 * rewrites one unit's vertex colours in place). Imports nothing from `editor/*` and nothing from HomeDollhouse (the boundary and the
 * probe are small copies); the camera helpers come from `rooms/dollhouseView`.
 */

const SLAB = '#e7e4dc';
const EDGE = '#6f6c66';
const GROUND = '#ecebe6';
const NORTH = '#059669';
/** A click that moved the pointer more than this many pixels is a drag (orbit), not a pick. */
const TAP_SLOP = 4;

class WebglBoundary extends Component<{ children: ReactNode; onError: () => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Dev only (`?perf=1`): copies `renderer.info` into `rendererStats` for the PerfMeter (the editor's probe is not imported from here). */
function RendererProbe() {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    rendererStats.current = { calls: 0, triangles: 0 };
    return () => { rendererStats.current = null; };
  }, []);
  useFrame(() => {
    const s = rendererStats.current;
    if (s) { s.calls = gl.info.render.calls; s.triangles = gl.info.render.triangles; }
  });
  return null;
}
const probeEnabled = (perf: boolean) => perf && import.meta.env.DEV && import.meta.env.MODE === 'development';

interface SceneApi { reset: () => void }

interface SceneProps {
  geos: readonly LevelGeometry[];
  massing: BuildingMassing;
  shown: ReadonlySet<number>;
  selectedId: string | null;
  onPick: (homeId: string) => void;
  anchors: readonly LabelAnchor[];
  layer: MutableRefObject<HTMLDivElement | null>;
  initial: { frame: ReturnType<typeof frameOfBounds>; target: [number, number, number] };
  bounds: Bounds3;
  north: ReturnType<typeof northArrowMesh> | null;
  ground: ReturnType<typeof groundOf>;
  reduced: boolean;
  perf: boolean;
  apiRef: MutableRefObject<SceneApi | null>;
  /** P3-8e: the building skin to draw (only while it is on and every level is shown), its surroundings, and the entrance marking. */
  skin: BuildingSkin | null;
  surroundings: SurroundingsView | null;
  /**
   * The entrance marking, read at click time. R3F renders the canvas tree in its own root, a beat after the page committed, so a prop would still
   * hold the previous render for a click right after "Girişi işaretle" (that click was a unit pick, not the mark). The page writes this ref in its layout phase.
   */
  mark: MutableRefObject<MarkState>;
  /** A click on the empty ground (clears the selection, like a pointer miss). */
  onClear: () => void;
}

interface MarkState {
  marking: boolean;
  onMark: ((point: { x: number; z: number }) => void) | undefined;
}

const noRaycast = () => {};

/** The surroundings of the building at full strength (sky, fog, plot, trees); the scene is put back when this unmounts. */
function BuildingSurroundings({ view }: { view: SurroundingsView }) {
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const node = useRef<Object3D | null>(null);
  const reg = useCallback((n: Object3D | null) => { node.current = n; }, []);
  useLayoutEffect(() => {
    applySurroundings(node.current, 1);
    invalidate();
    return () => invalidate();
  }, [view, scene, invalidate]);
  return <SurroundingsLayer view={view} scene={scene} reg={reg} />;
}

/** Everything inside the Canvas. */
function Scene({ geos, massing, shown, selectedId, onPick, anchors, layer, initial, bounds, north, ground, reduced, perf, apiRef, skin, surroundings, mark, onClear }: SceneProps) {
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);
  const size = useThree((s) => s.size);
  const controls = useRef<ElementRef<typeof OrbitControls>>(null);
  const tween = useRef<number | null>(null);
  const reducedRef = useRef(reduced);
  useLayoutEffect(() => { reducedRef.current = reduced; }, [reduced]);
  const latest = useRef({ massing, bounds });
  useLayoutEffect(() => { latest.current = { massing, bounds }; }, [massing, bounds]);

  // Materials once per scene, disposed with it. The units' colours are per vertex.
  const mats = useMemo(() => ({
    units: new MeshStandardMaterial({ vertexColors: true }),
    slab: new MeshStandardMaterial({ color: SLAB }),
    edge: new LineBasicMaterial({ color: EDGE }),
    ground: new MeshStandardMaterial({ color: GROUND }),
    north: new MeshBasicMaterial({ color: NORTH, side: DoubleSide }),
    // P3-8e: under the skin the unit prisms only answer taps (no colour, no depth), and so does the ground when the surroundings draw their own.
    proxy: new MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
  }), []);
  useEffect(() => () => { for (const m of Object.values(mats)) m.dispose(); }, [mats]);
  const skinMats = useMemo(() => (skin ? skinMaterials() : null), [skin]);
  useEffect(() => () => { for (const m of Object.values(skinMats ?? {})) m.dispose(); }, [skinMats]);
  const ownGround = !(skin && surroundings?.parts.some((p) => p.name === 'surroundings-ground'));
  const northGeo = useMemo(() => {
    if (!north) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(north.positions, 3));
    g.setIndex(new BufferAttribute(north.indices, 1));
    return g;
  }, [north]);
  useEffect(() => () => northGeo?.dispose(), [northGeo]);

  // The selected unit's vertex colours, in place on every level it is drawn on; put back when the selection ends or the geometry is replaced.
  useEffect(() => {
    if (!selectedId) return;
    const restores = geos.flatMap((g) => (g.units ? [tintUnit(g.units, g.ranges, selectedId)] : [])).filter((r): r is () => void => r !== null);
    invalidate();
    return () => {
      for (const r of restores) r();
      invalidate();
    };
  }, [geos, selectedId, invalidate]);

  // Labels: positioned by hand on every rendered frame (a demand loop renders exactly when the camera moved), no React render.
  const projected = useRef(new Vector3());
  const place = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    place.current = () => {
      const el = layer.current;
      if (!el) return;
      camera.updateMatrixWorld();
      const placed = new Map(layoutLabels(anchors, (a) => {
        const v = projected.current.set(a.x, a.y, a.z).project(camera);
        return { x: (v.x * 0.5 + 0.5) * size.width, y: (-v.y * 0.5 + 0.5) * size.height, visible: v.z > -1 && v.z < 1 };
      }, { w: size.width, h: size.height }).map((p) => [p.homeId, p]));
      for (const child of Array.from(el.children) as HTMLElement[]) {
        const p = placed.get(child.dataset.homeId ?? '');
        child.style.display = p ? '' : 'none';
        if (p) child.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
      }
    };
  }, [anchors, camera, layer, size.width, size.height]);
  const updateLabels = useCallback(() => place.current(), []);
  useEffect(() => { updateLabels(); }, [updateLabels, anchors, camera, size.width, size.height]);
  useFrame(updateLabels);

  const cancelTween = useCallback(() => {
    if (tween.current !== null) cancelAnimationFrame(tween.current);
    tween.current = null;
  }, []);
  useEffect(() => cancelTween, [cancelTween]);
  const apply = useCallback((f: CameraFrame) => {
    camera.position.set(f.position[0], f.position[1], f.position[2]);
    controls.current?.target.set(f.target[0], f.target[1], f.target[2]);
    controls.current?.update();
    invalidate();
  }, [camera, invalidate]);
  /** A fly of about 0.4 s (`FLY_MS`) with the dollhouse's easing; a jump under prefers-reduced-motion. */
  const flyTo = useCallback((to: CameraFrame) => {
    cancelTween();
    const t = controls.current?.target;
    const from: CameraFrame = { position: [camera.position.x, camera.position.y, camera.position.z], target: t ? [t.x, t.y, t.z] : to.target };
    if (reducedRef.current) {
      apply(to);
      return;
    }
    let start: number | null = null;
    const step = (now: number) => {
      start ??= now;
      const k = Math.min(1, (now - start) / FLY_MS);
      apply(lerpFrame(from, to, easeInOut(k)));
      tween.current = k < 1 ? requestAnimationFrame(step) : null;
    };
    tween.current = requestAnimationFrame(step);
  }, [apply, camera, cancelTween]);
  useEffect(() => {
    apiRef.current = {
      reset: () => {
        const frame = frameOfBounds(latest.current.bounds);
        flyTo({ position: isometricPosition(frame), target: frame.target });
      },
    };
    return () => { apiRef.current = null; };
  }, [apiRef, flyTo]);
  // A new selection flies to the unit; clearing it (or a refetch) never moves the camera.
  useEffect(() => {
    if (!selectedId) return;
    const b = massingBounds(latest.current.massing, { homeId: selectedId });
    if (!b) return;
    const t = controls.current?.target;
    flyTo(unitFlyFrame(b, { position: [camera.position.x, camera.position.y, camera.position.z], target: t ? [t.x, t.y, t.z] : initial.target }));
  }, [selectedId, flyTo, camera, initial.target]);

  return (
    <>
      <ambientLight intensity={0.9} />
      <directionalLight position={[6, 10, 4]} intensity={1.6} />
      <directionalLight position={[-5, 6, -6]} intensity={0.6} />
      {probeEnabled(perf) && <RendererProbe />}
      <OrbitControls
        ref={controls}
        makeDefault
        enablePan
        screenSpacePanning
        touches={{ ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN }}
        enableDamping={!reduced}
        minPolarAngle={(10 * Math.PI) / 180}
        maxPolarAngle={(85 * Math.PI) / 180}
        minDistance={initial.frame.radius * 0.1}
        maxDistance={initial.frame.radius * 6}
        target={initial.target}
        onChange={updateLabels}
        onStart={cancelTween}
      />
      {skin && skinMats && (
        <group name="building-skin">
          {skin.parts.map((p) => <mesh key={p.group} name={`building-skin-${p.group}`} geometry={p.geo} material={skinMats[p.group]} raycast={noRaycast} />)}
        </group>
      )}
      {skin && surroundings && <BuildingSurroundings view={surroundings} />}
      <mesh
        name="ground"
        position={[ground.cx, ground.y, ground.cz]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={ownGround ? mats.ground : mats.proxy}
        onClick={(e: ThreeEvent<MouseEvent>) => {
          if (e.delta > TAP_SLOP) return;
          const { marking, onMark } = mark.current;
          if (marking && onMark) { e.stopPropagation(); onMark({ x: e.point.x, z: e.point.z }); } else onClear();
        }}
      >
        <planeGeometry args={[ground.size, ground.size]} />
      </mesh>
      {northGeo && <mesh name="north-arrow" geometry={northGeo} material={mats.north} />}
      {geos.map((g, i) =>
        shown.has(i) ? (
          <group key={g.levelId}>
            {/* Only a SHOWN level has a unit mesh, so only a shown level has a click handler: a hidden level cannot be hit (three's raycaster ignores `visible`). */}
            {g.units && (
              <mesh
                name={`level-units-${g.levelId}`}
                geometry={g.units}
                material={skin ? mats.proxy : mats.units}
                onClick={(e: ThreeEvent<MouseEvent>) => {
                  if (e.delta > TAP_SLOP) return;
                  e.stopPropagation();
                  const { marking, onMark } = mark.current;
                  if (marking && onMark) { onMark({ x: e.point.x, z: e.point.z }); return; }
                  const homeId = unitAtFace(g.ranges, e.faceIndex ?? -1);
                  if (homeId) onPick(homeId);
                }}
              />
            )}
            {!skin && g.slab && <mesh name={`level-slab-${g.levelId}`} geometry={g.slab} material={mats.slab} />}
            {!skin && g.edges && <lineSegments name={`level-edges-${g.levelId}`} geometry={g.edges} material={mats.edge} />}
          </group>
        ) : null,
      )}
    </>
  );
}

/** The card's short warning texts; the numbers come from `warningNumbers` (the units table's own rounding and decimal mark). */
function warningText(t: TFunction, lng: string, w: UnitWarning, levelName: (id: string | undefined) => string, unitName: (id: string | undefined) => string): string {
  const level = levelName(w.levelId);
  const n = warningNumbers(lng, w);
  switch (w.code) {
    case 'ELEVATION_MISMATCH': return t('buildings.view3d.warning.ELEVATION_MISMATCH', { level, cm: n.cm });
    case 'CLEAR_HEIGHT': return t('buildings.view3d.warning.CLEAR_HEIGHT', { level, value: n.value, limit: n.limit });
    case 'UNMAPPED_LEVEL': return t('buildings.view3d.warning.UNMAPPED_LEVEL');
    case 'OVERLAP': return t('buildings.view3d.warning.OVERLAP', { level, other: unitName(w.otherHomeId), area: n.area });
    default: return String((w as { code: string }).code);
  }
}

function UnitCard({ unit, levelName, unitName, onClose }: { unit: MassingUnitRow; levelName: (id: string | undefined) => string; unitName: (id: string | undefined) => string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const lng = i18n.resolvedLanguage ?? 'tr';
  const name = unit.name || t('buildings.view3d.card.unnamed');
  return (
    <section data-testid="unit-card" aria-label={name} className="space-y-2 rounded-xl border border-ink-200 bg-white p-3 text-sm shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-ink-950">{name}</p>
          <p className="text-ink-700">
            {unit.unitNo ? `${t('buildings.view3d.card.number', { no: unit.unitNo })} · ` : ''}
            {t(`buildings.unitKind.${unit.kind}`)}
          </p>
          <p className="text-ink-500">{t('buildings.view3d.card.levels', { levels: unit.levels.map((l) => levelName(l.levelId)).join(', ') })}</p>
        </div>
        <Button size="sm" variant="ghost" aria-label={t('buildings.view3d.card.close')} onClick={onClose}><X className="size-4" aria-hidden /></Button>
      </div>
      {unit.warnings.length > 0 && (
        <div>
          <p className="font-medium text-warning-600">{t('buildings.view3d.card.warnings')}</p>
          <ul className="list-disc pl-5 text-ink-700">
            {unit.warnings.map((w, i) => <li key={`${w.code}-${i}`}>{warningText(t, lng, w, levelName, unitName)}</li>)}
          </ul>
        </div>
      )}
      <Button size="sm" onClick={() => void navigate(`/homes/${unit.homeId}`)}>{t('buildings.view3d.card.open')}</Button>
    </section>
  );
}

/** True when some prism of the unit is on a level the filter shows. */
const shownUnder = (massing: BuildingMassing, homeId: string, filter: LevelFilter): boolean => {
  const shown = shownLevelIndexes(massing.levels.map((l) => l.id), filter);
  return massing.levels.some((l, i) => shown.has(i) && l.prisms.some((p) => p.homeId === homeId));
};

function MassScene({ body, massing, levels, northAngle, exterior }: { body: MassingBody; massing: BuildingMassing; levels: readonly BuildingLevel[]; northAngle: number | null; exterior?: BuildingExteriorScene }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const perf = params.get('perf') === '1';
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<LevelFilter>(ALL_LEVELS);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const apiRef = useRef<SceneApi | null>(null);
  const layer = useRef<HTMLDivElement | null>(null);

  // Memo chain: body -> massing (above) -> meshes -> geometries. Nothing here depends on the camera, the selection or the level filter.
  const meshes = useMemo(() => buildingMeshes(massing), [massing]);
  const geos = useMemo(() => levelGeometries(meshes), [meshes]);
  useEffect(() => () => disposeLevelGeometries(geos), [geos]);
  const bounds = useMemo(() => massingBounds(massing)!, [massing]);
  const north = useMemo(() => (northAngle === null ? null : northArrowMesh(bounds, northAngle)), [bounds, northAngle]);
  const ground = useMemo(() => groundOf(bounds), [bounds]);
  // The first camera only: a later refetch never moves it.
  const [initial] = useState(() => {
    const frame = frameOfBounds(bounds);
    return { frame, target: frame.target, camera: { fov: FOV, near: 0.1, far: Math.max(500, frame.radius * 20), position: isometricPosition(frame) } };
  });

  const levelIds = useMemo(() => massing.levels.map((l) => l.id), [massing]);
  const shown = useMemo(() => shownLevelIndexes(levelIds, filter), [levelIds, filter]);

  // P3-8e: the exterior skin and surroundings (behind `?exterior=1` and the capability: `exterior` is only passed then). The skin shows at "all levels"; isolating
  // a level shows that level's prisms as today. A missing facade body, an empty skin or a failure leaves today's view exactly (`status` is not `on`).
  const skinState = useBuildingSkin(exterior?.model ?? null, { enabled: !!exterior, loading: exterior?.loading ?? false, lowDetail: false });
  const outside = skinState.status === 'on' && shown.size === levelIds.length;
  const surroundings = useBuildingSurroundings(exterior?.model ?? null, { enabled: outside, buildingId: exterior?.buildingId ?? '', plot: exterior?.plot ?? null, northAngle, lowDetail: false });
  // R3F builds its root a beat after React committed (react-use-measure, then an async configure): until `onCreated` the canvas is still the 300 x 150 default
  // and has no pointer handlers, so a click there is lost. The skin state above says nothing about that.
  const [sceneReady, setSceneReady] = useState(false);
  const exteriorAttrs = exterior
    ? {
        'data-exterior': skinState.status,
        'data-exterior-shown': outside ? '1' : '0',
        'data-exterior-triangles': String(skinState.skin?.triangles ?? 0),
        'data-road': outside && surroundings?.layout.path ? '1' : '0',
        'data-entrance': exterior.model?.entrance ? '1' : '0',
        // "Armed" = marking is on AND the R3F root exists (its event handlers are connected and the canvas is sized): until then a click goes nowhere.
        'data-marking': exterior.marking && sceneReady ? '1' : '0',
      }
    : {};
  const unitsById = useMemo(() => new Map(body.units.map((u) => [u.homeId, u])), [body]);
  const levelNames = useMemo(() => new Map(levels.map((l) => [l.id, l.name])), [levels]);
  const levelName = useCallback((id: string | undefined) => (id === undefined ? '' : levelNames.get(id) ?? t(`buildings.levelKind.${massing.levels.find((l) => l.id === id)?.kind ?? 'NORMAL'}`)), [levelNames, massing, t]);
  const unitName = useCallback((id: string | undefined) => {
    const u = id === undefined ? undefined : unitsById.get(id);
    return u ? u.name || u.unitNo || '' : '';
  }, [unitsById]);

  // Labels: the numbers of the units on the top shown level, hidden by overlap on screen.
  const topShown = Math.max(-1, ...shown);
  const anchors = useMemo(() => labelAnchors(massing, topShown, (id) => unitsById.get(id)?.unitNo || unitsById.get(id)?.name || ''), [massing, topShown, unitsById]);

  const selected = selectedId ? unitsById.get(selectedId) : undefined;
  const chooseFilter = (next: LevelFilter) => {
    setFilter(next);
    if (selectedId && !shownUnder(massing, selectedId, next)) setSelectedId(null); // a unit that is isolated away loses its card
  };
  const pick = useCallback((homeId: string | null) => {
    if (homeId && !shownUnder(massing, homeId, filter)) setFilter(ALL_LEVELS);
    setSelectedId(homeId);
  }, [massing, filter]);
  const clear = useCallback(() => setSelectedId(null), []);
  const markRef = useRef<MarkState>({ marking: false, onMark: undefined });
  const marking = outside && !!exterior?.marking;
  const onMark = exterior?.onMark;
  useLayoutEffect(() => { markRef.current = { marking, onMark }; }, [marking, onMark]);
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelectedId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);
  const onError = useCallback(() => setFailed(true), []);

  if (failed) {
    return <div role="alert" data-testid="building-3d-unavailable" className="grid h-64 place-items-center rounded-xl border border-ink-200 bg-ink-50 p-6 text-sm text-ink-700">{t('buildings.view3d.unavailable')}</div>;
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('buildings.view3d.levels')}>
        <Chip active={filter.levelId === null} onClick={() => chooseFilter(ALL_LEVELS)}>{t('buildings.view3d.allLevels')}</Chip>
        {massing.levels.map((l) => (
          <Chip key={l.id} active={filter.levelId === l.id} onClick={() => chooseFilter({ levelId: l.id, mode: filter.mode })}>{levelName(l.id)}</Chip>
        ))}
      </div>
      {filter.levelId !== null && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('buildings.view3d.mode')}>
          <Chip active={filter.mode === 'upTo'} onClick={() => chooseFilter({ ...filter, mode: 'upTo' })}>{t('buildings.view3d.upTo')}</Chip>
          <Chip active={filter.mode === 'only'} onClick={() => chooseFilter({ ...filter, mode: 'only' })}>{t('buildings.view3d.only')}</Chip>
        </div>
      )}
      <div className="relative">
        <div
          role="group"
          aria-label={t('buildings.view3d.label', { count: body.units.length })}
          data-testid="building-3d"
          {...exteriorAttrs}
          className="h-[30rem] touch-none overflow-hidden rounded-xl border border-ink-200 bg-ink-50 lg:h-[36rem]"
        >
          <WebglBoundary onError={onError}>
            <Canvas
              frameloop={perf ? 'always' : 'demand'}
              dpr={[1, 1.5]}
              camera={initial.camera}
              onCreated={({ gl }) => { gl.domElement.addEventListener('webglcontextlost', onError, { once: true }); setSceneReady(true); }}
              onPointerMissed={clear}
            >
              <Scene geos={geos} massing={massing} shown={shown} selectedId={selectedId} onPick={pick} anchors={anchors} layer={layer} initial={initial} bounds={bounds} north={north} ground={ground} reduced={reduced} perf={perf} apiRef={apiRef}
                skin={outside ? skinState.skin : null} surroundings={outside ? surroundings : null} mark={markRef} onClear={clear} />
            </Canvas>
          </WebglBoundary>
        </div>
        <div ref={layer} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          {anchors.map((a) => (
            <span key={a.homeId} data-testid="unit-label" data-home-id={a.homeId} style={{ display: 'none' }} className="absolute left-0 top-0 rounded bg-white/80 px-1 text-xs font-semibold text-ink-900 shadow-sm">{a.text}</span>
          ))}
        </div>
        <Button size="sm" variant="secondary" className="absolute right-2 top-2" aria-label={t('buildings.view3d.reset')} onClick={() => apiRef.current?.reset()}><RotateCcw className="size-4" aria-hidden /></Button>
      </div>
      {/* Dev instrumentation (`?perf=1`, R3.7): the fps meter over the page, continuous rendering. */}
      {perf && <PerfMeter />}
      <div className="flex flex-wrap items-center gap-3 text-sm text-ink-500">
        <span className="font-medium text-ink-700">{t('buildings.view3d.caption')}</span>
        <span>{t('buildings.view3d.hint')}</span>
        {north && <span>{t('buildings.view3d.northLegend')}</span>}
      </div>
      {outside && <p data-testid="building-exterior-approx" className="text-sm text-ink-500">{t('buildings.exterior.approx')}</p>}
      {exterior?.marking && sceneReady && <p data-testid="building-exterior-marking" role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-ink-900">{t('buildings.exterior.markingHint')}</p>}
      <label className="flex flex-wrap items-center gap-2 text-sm text-ink-700">
        {t('buildings.view3d.pickUnit')}
        <select className="h-9 rounded-lg border border-ink-200 bg-white px-2" value={selectedId ?? ''} onChange={(e) => pick(e.target.value === '' ? null : e.target.value)}>
          <option value="">{t('buildings.view3d.noUnit')}</option>
          {body.units.map((u) => <option key={u.homeId} value={u.homeId}>{u.unitNo ? `${u.unitNo} · ${u.name}` : u.name}</option>)}
        </select>
      </label>
      {selected && <UnitCard key={selected.homeId} unit={selected} levelName={levelName} unitName={unitName} onClose={clear} />}
    </div>
  );
}

/**
 * The view without the query (R3-9's perf page feeds `bodyOfSynthetic(syntheticBuilding(..))` straight in). Builds the massing once per
 * body; an empty building (no drawable prism) shows the empty state and no canvas. The geometry consumes the engine's `BuildingMassing`;
 * the labels, the unit list, the card and its warnings read the API body (names, numbers and warnings are not in the massing).
 */
export function BuildingMassView({ body, levels, northAngle, exterior }: { body: MassingBody; levels: readonly BuildingLevel[]; northAngle: number | null; exterior?: BuildingExteriorScene }) {
  const { t } = useTranslation();
  const massing = useMemo(() => buildingMassing(massingToEngine(body)), [body]);
  if (massingPrismCount(massing) === 0) {
    return (
      <div className="rounded-xl border border-ink-200 bg-ink-50 p-6 text-sm text-ink-500" data-testid="building-3d-empty">
        <p className="font-medium text-ink-700">{t('buildings.view3d.empty')}</p>
        <p>{t('buildings.view3d.emptyHint')}</p>
      </div>
    );
  }
  return <MassScene body={body} massing={massing} levels={levels} northAngle={northAngle} exterior={exterior} />;
}

export interface BuildingView3DProps {
  buildingId: string;
  /** The building's levels with their names (the massing body carries ids only). */
  levels: readonly BuildingLevel[];
  northAngle: number | null;
  /** The massing request answered 401: the embed forwards it to the host (nav /login), as it does for the building read. Called while the answer stands. */
  onUnauthorized?: () => void;
  /** P3-8e: the exterior (skin, surroundings, entrance marking); absent = today's view. */
  exterior?: BuildingExteriorScene;
}

export function BuildingView3D({ buildingId, levels, northAngle, onUnauthorized, exterior }: BuildingView3DProps) {
  const { t } = useTranslation();
  const massing = useBuildingMassing(buildingId);
  const status = isApiError(massing.error) ? massing.error.statusCode : undefined;
  const unauthorized = status === 401;
  useEffect(() => {
    if (unauthorized) onUnauthorized?.();
  }, [unauthorized, onUnauthorized]);
  if (massing.isPending || (unauthorized && onUnauthorized)) return <p className="text-ink-500" role={unauthorized ? 'status' : undefined}>{t('common.loading')}</p>;
  if (!massing.data) {
    if (status === 403 && onUnauthorized) return <Alert tone="danger">{t('buildings.errors.NOT_FOUND')}</Alert>; // like the embed's building read: not yours / gone, nothing to retry
    return (
      <Alert tone="danger">
        {t('buildings.view3d.loadFailed')}
        <Button size="sm" variant="secondary" className="ml-2" loading={massing.isFetching} onClick={() => void massing.refetch()}>{t('buildings.retry')}</Button>
      </Alert>
    );
  }
  return <BuildingMassView body={massing.data} levels={levels} northAngle={northAngle} exterior={exterior} />;
}

export default BuildingView3D;
