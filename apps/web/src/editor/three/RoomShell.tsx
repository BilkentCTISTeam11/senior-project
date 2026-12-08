import { keepRef } from '../render/keepRef';
import { renderExclude, renderKeep, renderTag } from '../render/renderTags';
import { type ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  type Group,
  MathUtils,
  type Material,
  Mesh,
  Plane,
  Vector3,
} from 'three';
import { DESIGN_ID_PREFIX, type RoomDocument, type RoomOpening, type SceneDocument, type StructureOpening } from '@keyif/scene-schema';
import {
  baseboardGeometry,
  DEFAULT_BASEBOARD_THICKNESS,
  doorSwingPolygon,
  designOf,
  designWallNiches,
  isDesignedOpeningId,
  withDesignedOpenings,
  effectiveRoom,
  extrudeRoom,
  interiorWallAxis,
  interiorWallFaces,
  slideFaceOf,
  swingArc,
  structureBaseboards,
  railMount,
  DEFAULT_FIXTURE_COLOR,
  validateStructures,
  type OpeningRect,
  type WallSegment,
  ceilingVisible,
  nextWallVisibility,
  openingFrameCaster,
  surfaceVisible,
  WALL_THICKNESS,
  wallThicknessOf,
  wallsOf,
  barnRailBoxes,
  SLIDING_TRACK,
  applyStairwellCut,
  mergeMeshData,
  cutCeilingForStairwell,
  EMPTY_ROOM_STAIR_VIEW,
  stairwellWarn,
  type RoomStairView,
} from '@keyif/scene-engine';
import { DEFAULT_CEILING_KEY, materialByKey, resolveCeilingKey } from '../materials';
import { shellWallThicknesses } from '../wallThicknessGate';
import { fittedOpeningIds, isSlidingDoor, resolveOpeningFinish, resolveOpeningProduct, type ResolvedOpeningFinish } from '../openings';
import { Line } from '@react-three/drei';
import { takeClick } from './clickGesture';
import { ItemOutline, ShellEdgesLine, HOVERED_OUTLINE_COLOR, SELECTED_OUTLINE_COLOR } from './ItemOutline';
import { frontmost, shellHandlers } from './shellPointer';
import { sameShell, type ShellSelection } from '../shellSelection';
import { DraggableOpening } from './DraggableOpening';
import { OpeningMesh } from './OpeningMesh';
import { Model, type ModelGlass } from './PlacedItemMesh';
import { ModelErrorBoundary } from './ModelErrorBoundary';
import { SHADOW_ONLY_LAYER } from './shadowLayers';
import { registerOpeningGlass, useOpeningGlass } from './glazedOpenings';
import { inspectFade, SHELL_FADE_PRIORITY, shellFade } from './shellFade';
import { type InspectShellTreatment, inspectShellTreatment, inspectSubject } from './inspectRigPlan';
import { CeilingKornis } from './CeilingKornis';
import { WallRail } from './WallRail';
import { CeilingHolePreview } from './CeilingHolePreview';
import { DesignFloorZones } from './DesignFloorZones';
import { DesignCeilingZones } from './DesignCeilingZones';
import { DesignWallZones, isTreatedZone, treatedZoneDropsSkirting } from './DesignWallZones';
import { ceilingColorOf, refColorOf, resolveSurface, structureSurfaceRef, surfaceRef, wallBodyColorOf } from '../surfaceProducts';
import { type EditorProduct } from '../editor.api';
import { surfaceVariantAppearance, useProductSurfaceMaps } from './productSurfaceTextures';
import { surfaceMaps } from './surfaceTextures';
import { isPaintProduct, PAINT_NORMAL_SCALE, usePaintRelief } from './paintRelief';
import { dimsOf, useEditorStore } from '../editor.store';
import { runFade } from '../runs';
import { selectCeilingHoles } from '../ceilingHoleSelectors';
import { ceilingPlaneGeometry } from './ceilingHoleGeometry';
import { arcVisible } from './doorArc';
import { doorIsOpen, slidePose, slideSpecOf, type SlidePose, type SlideProductSpec } from './slidingProduct';
import { draggedStructure } from '../structures';
import { toGeometry } from './meshData';
import { frameTopDraw } from './frameTopDraw';
import { SkylightWells } from './skylight/SkylightWells';
import { useSkylightStatus } from './skylight/skylightStatus';
import { SkylightSkyCard } from './skylight/SkylightSkyCard';
import { ceilingCutRings, skylightMeshes, skylightRings } from './skylight/skylightGeometry';
import { requestLampShadowRefresh } from './lampShadows';
import { isMultiTouchGesture } from './touchGesture';
import { PlacementHintLine } from './PlacementHintLine';

const FADE_SPEED = 10; // per second
const MATERIAL_TRANSITION_MS = 300;

function SurfaceMaterial({
  materialKey,
  wall = false,
  opacity = 1,
  fading = false,
  transparent = false,
  doubleSided = false,
  polygonOffset = false,
  materialRef,
  highlighted = false,
  product,
  variantId,
  colorHex,
}: {
  materialKey: string;
  /** LV-8 ADR-1 `MaterialRef.colorHex`: a free sRGB colour; wins over the key and any product, no texture. */
  colorHex?: string;
  product?: EditorProduct;
  variantId?: string;
  wall?: boolean;
  opacity?: number;
  /** A leaving surface: three compiles an opaque material without alpha, so it must start transparent. */
  fading?: boolean;
  /** A surface whose opacity is driven per frame from outside (the ceiling), so it must start transparent. */
  transparent?: boolean;
  /** A surface seen from its back face (the ceiling reuses the upward-facing floor geometry). */
  doubleSided?: boolean;
  /**
   * LV-8c: a surface lying exactly on a wall's inner face (the wall caps of a platform or a dropped ceiling): pushed back in
   * depth so the opaque wall always wins where both are drawn, instead of z-fighting with it.
   */
  polygonOffset?: boolean | number;
  materialRef?: (material: Material | null) => void;
  highlighted?: boolean;
}) {
  const material = materialByKey(materialKey);
  const maps = surfaceMaps(materialKey);
  const productMaps = useProductSurfaceMaps(product, variantId);
  const paint = product?.surface?.priceUnit === 'LITRE' ? product.surface : undefined;
  // CV2-16b1a: every paint gets the shared plaster relief; null while loading or after a failed load (plain colour).
  const relief = usePaintRelief(isPaintProduct(product));
  const tint = product ? surfaceVariantAppearance(product, variantId).tint : '#ffffff';
  if (colorHex !== undefined)
    return (
      <meshStandardMaterial
        ref={materialRef}
        color={colorHex}
        roughness={wall ? 0.9 : materialKey.startsWith('floor/') ? 0.6 : 0.95}
        emissive="#34d399"
        emissiveIntensity={highlighted ? 0.3 : 0}
        transparent={transparent || wall || fading || opacity < 1}
        {...(doubleSided ? { side: DoubleSide } : {})}
        {...(polygonOffset ? { polygonOffset: true, polygonOffsetFactor: typeof polygonOffset === 'number' ? polygonOffset : 1, polygonOffsetUnits: typeof polygonOffset === 'number' ? polygonOffset : 1 } : {})}
        opacity={opacity}
        depthWrite={opacity >= 1 && !fading}
        userData={wall ? { base: opacity } : transparent ? { renderRest: { opacity } } : undefined}
      />
    );
  return (
    <meshStandardMaterial
      // A normal map appearing on an already compiled material needs a new shader program (USE_NORMALMAP): remount the
      // material when the paint relief arrives or goes, instead of mutating it in place (CV2-16b1a review).
      key={relief ? 'paint-relief' : 'plain'}
      ref={materialRef}
      color={paint?.paintHex ?? (productMaps ? tint : '#ffffff')}
      map={paint ? null : productMaps?.map ?? maps.map}
      normalMap={relief?.normalMap ?? productMaps?.normalMap ?? null}
      normalScale={relief ? [PAINT_NORMAL_SCALE, PAINT_NORMAL_SCALE] : [1, 1]}
      roughnessMap={relief?.roughnessMap ?? productMaps?.roughnessMap ?? null}
      bumpMap={paint || productMaps?.normalMap ? null : maps.bumpMap}
      bumpScale={maps.bumpScale}
      roughness={paint ? materialByKey('wall/paint-white').roughness : material.roughness}
      metalness={paint ? 0 : material.metalness ?? 0}
      emissive="#34d399"
      emissiveIntensity={highlighted ? 0.3 : 0}
      transparent={transparent || wall || fading || opacity < 1}
      {...(doubleSided ? { side: DoubleSide } : {})}
      {...(polygonOffset ? { polygonOffset: true, polygonOffsetFactor: typeof polygonOffset === 'number' ? polygonOffset : 1, polygonOffsetUnits: typeof polygonOffset === 'number' ? polygonOffset : 1 } : {})}
      opacity={opacity}
      depthWrite={opacity >= 1 && !fading}
      userData={wall ? { base: opacity } : transparent ? { renderRest: { opacity } } : undefined}
    />
  );
}

/** Keeps the previous surface texture alive above the new one until it has faded away. */
function SurfaceTransitionOverlay({ geometry, materialKey, wall = false }: { geometry: BufferGeometry; materialKey: string; wall?: boolean }) {
  const previousKey = useRef(materialKey);
  const [leaving, setLeaving] = useState<string | null>(null);
  const reducedMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  useLayoutEffect(() => {
    if (previousKey.current === materialKey) return;
    setLeaving(reducedMotion ? null : previousKey.current);
    previousKey.current = materialKey;
  }, [materialKey, reducedMotion]);
  return leaving ? (
    <FadingSurfaceMesh
      key={leaving}
      geometry={geometry}
      materialKey={leaving}
      wall={wall}
      onFinished={() => setLeaving(null)}
    />
  ) : null;
}

function FadingSurfaceMesh({ geometry, materialKey, wall, onFinished }: { geometry: BufferGeometry; materialKey: string; wall: boolean; onFinished: () => void }) {
  const material = useRef<(Material & { userData: { base?: number } }) | null>(null);
  const startedAt = useRef<number | null>(null);
  const done = useRef(false);
  useFrame(() => {
    if (!material.current || done.current) return;
    if (startedAt.current === null) startedAt.current = performance.now();
    const opacity = Math.max(0, 1 - (performance.now() - startedAt.current) / MATERIAL_TRANSITION_MS);
    // Written directly: the wall fade loop only touches walls whose own alpha is still moving.
    // (`base` keeps that loop consistent when it does run.)
    material.current.opacity = opacity;
    if (wall) material.current.userData.base = opacity;
    if (opacity === 0) {
      done.current = true;
      onFinished();
    }
  });
  return (
    <mesh geometry={geometry} receiveShadow raycast={() => null} renderOrder={1} {...renderExclude('leaving')}>
      <SurfaceMaterial
        materialKey={materialKey}
        wall={wall}
        fading
        materialRef={(node) => {
          material.current = node as (Material & { userData: { base?: number } }) | null;
        }}
      />
    </mesh>
  );
}

/**
 * Task 50-A: a door/window product fitted into an opening, drawn in place of the procedural frame.
 * Its model's origin is the bottom centre with the front facing +z (the WALL-anchor convention),
 * so it is set down on the opening's sill and centred in the wall's thickness. Until the model
 * has loaded, or if it fails, the procedural frame stands in.
 */
/**
 * 55-B / CV2-16g1a: where an opening product's leaf pivots. The hinge sits at `hingeX` (RIGHT swings: +width/2); an open
 * leaf turns 90 degrees about it; a RIGHT swing of a DOOR also mirrors the (hinge-left) model.
 */
export function openingProductPose(
  swingIn: string | undefined,
  open: boolean | undefined,
  width: number,
  type?: string,
  slide?: null,
): { hingeX: number; angle: number; mirror: boolean };
/** CV2-16g1b-1b-render: a slide product (a SLIDING product with a `slideMode`) never pivots: it slides (`slidePose`). */
export function openingProductPose(
  swingIn: string | undefined,
  open: boolean | undefined,
  width: number,
  type: string | undefined,
  slide: SlideProductSpec,
  face?: 0 | 1,
): SlidePose;
export function openingProductPose(
  swingIn: string | undefined,
  open: boolean | undefined,
  width: number,
  type: string = 'DOOR',
  slide?: SlideProductSpec | null,
  face: 0 | 1 = 0,
): { hingeX: number; angle: number; mirror: boolean } | SlidePose {
  if (slide) return slidePose(swingIn, open, slide, face);
  const swing = swingIn ?? 'NONE';
  const rightHinged = swing.endsWith('RIGHT');
  // Only door models are modelled hinge-left and mirrored for a right swing; a window product is never mirrored.
  const mirror = rightHinged && type === 'DOOR';
  const hingeX = rightHinged ? width / 2 : -width / 2;
  const angle =
    open && swing !== 'NONE'
      ? (hingeX < 0 ? -1 : 1) * (swing.startsWith('OUTWARD') ? -1 : 1) * (Math.PI / 2)
      : 0;
  return { hingeX, angle, mirror };
}

/**
 * CV2-16g1a: the opening group's frame has z = 0 on the wall's INNER face with +z into the room (OpeningMesh; the wall
 * body occupies z in [-thickness, 0]). Every opening product GLB (the seeded fixtures and the CV2-16g1a doors) is
 * modelled z-centred: model z = 0 is the WALL CENTRE, +z toward the room. So the model's origin goes to
 * z = -wallThickness / 2, and a door leaf turns about that same wall-centre line.
 */
export function openingProductWallCentreZ(wallThickness: number): number {
  return -wallThickness / 2;
}

export function OpeningProduct({
  opening,
  finish,
  url,
  wallThickness = WALL_THICKNESS,
  leaf = {},
  slide = null,
  face = 0,
}: {
  opening: Pick<RoomOpening, 'id' | 'type' | 'width' | 'height' | 'sillHeight'>;
  finish: ResolvedOpeningFinish;
  url: string;
  /** CV2-16g1b-1b-render: set for a SLIDING product with a `slideMode` (`slideSpecOf`): it slides instead of pivoting. */
  slide?: SlideProductSpec | null;
  /**
   * CV2-16g1b-1c: the interior-wall face this product is drawn in (`slideFaceOf`; the caller puts the group in that face's frame). Only a slide
   * product reads it: the frame of face 1 runs against the wall's along axis, so the model mirrors once more (`slidePose`).
   */
  face?: 0 | 1;
  /** The product's outer depth; kept for callers, no longer used for placement (the model is z-centred). */
  depth?: number;
  wallThickness?: number;
  leaf?: LeafState;
}) {
  const fallback = <OpeningMesh opening={opening} finish={finish} {...leaf} />;
  // Task 57-A/B: the model's glass (its bounds in the opening's frame) decides a door's window fill and
  // its sun-shadow stand-in. Re-reported for each design, since loading one drops every report.
  const openingId = opening.id;
  const height = opening.height;
  const slidePosed = slide ? openingProductPose(leaf.swing, leaf.open, opening.width, opening.type, slide, face) : null;
  const swingPosed = slidePosed ? null : openingProductPose(leaf.swing, leaf.open, opening.width, opening.type);
  // The glass bounds are reported in the wall's along frame (face 0's x), so a face-1 slide product uses its along mirror, not the face-frame one.
  const mirror = slidePosed ? slidePosed.alongMirror : swingPosed!.mirror;
  const designId = useEditorStore((s) => s.designId);
  const unregisterGlass = useRef<(() => void) | null>(null);
  const onGlass = useCallback(
    (glass: ModelGlass | null) => {
      unregisterGlass.current?.();
      unregisterGlass.current = null;
      if (!glass) return;
      // The model sits on the opening's sill (y −height/2 here); shut, the leaf adds no x offset.
      const b = glass.bounds;
      // The bounds come from the unmirrored model; a mirrored (RIGHT) product shows them flipped about x = 0.
      const minX = b && (mirror ? -b.maxX : b.minX);
      const maxX = b && (mirror ? -b.minX : b.maxX);
      unregisterGlass.current = registerOpeningGlass(
        openingId,
        {
          bounds: b && { minX: minX!, maxX: maxX!, minY: b.minY - height / 2, maxY: b.maxY - height / 2 },
          ...(glass.slideTravel !== undefined ? { slideTravel: glass.slideTravel } : {}),
        },
        designId,
      );
    },
    [openingId, height, designId, mirror],
  );
  const centreZ = slidePosed?.anchorZ ?? openingProductWallCentreZ(wallThickness);
  if (slide && slidePosed)
    return (
      <ModelErrorBoundary fallback={fallback}>
        <Suspense fallback={fallback}>
          {/* A slide product has no pivot and no rotation. The mirror group flips the authored stack-left model (and its rail) for a
              RIGHT stack, so a leaf moving along -x slides toward the right. A SURFACE model stands at z = -0.05 from the wall face. */}
          <group position={[0, -opening.height / 2, centreZ]}>
            <group scale={[slidePosed.mirror ? -1 : 1, 1, 1]}>
              <Model
                url={url}
                variantValue={null}
                fixture={false}
                emission={{ on: false, color: DEFAULT_FIXTURE_COLOR, strength: 0, brightness: 1 }}
                touch={false}
                cutouts={[]}
                castShadows={false}
                onGlass={onGlass}
                slide={{ mode: slide.mode, travel: slidePosed.travel, open: slidePosed.open }}
              />
              {slide.mode === 'SURFACE' && <SlideRail slide={slide} />}
            </group>
          </group>
        </Suspense>
      </ModelErrorBoundary>
    );
  const { hingeX, angle } = swingPosed!;
  // 55-B: an open door product turns as one leaf about its hinge jamb (see OpeningMesh).
  return (
    <ModelErrorBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <group position={[hingeX, 0, centreZ]} rotation={[0, angle, 0]}>
          <group position={[-hingeX, -opening.height / 2, 0]}>
            {/* CV2-16g1a: door GLBs are modelled hinge-left (INWARD_LEFT). A RIGHT swing mirrors the model about its
                own centre line (x = 0), so the hinge side follows the toolbar toggle; three.js flips the winding. */}
            <group scale={[mirror ? -1 : 1, 1, 1]}>
              <Model
                url={url}
                variantValue={null}
                fixture={false}
                emission={{ on: false, color: DEFAULT_FIXTURE_COLOR, strength: 0, brightness: 1 }}
                touch={false}
                cutouts={[]}
                // Task 57-B: seed window GLBs carry a solid frame box over the whole opening, which would
                // block every ray through the glass. The shadow comes from `openingFrameCaster` instead.
                castShadows={false}
                onGlass={onGlass}
              />
            </group>
          </group>
        </group>
      </Suspense>
    </ModelErrorBoundary>
  );
}

/**
 * CV2-16g1b-1b-render (spec section 2.5): the barn rail, drawn by the engine because it cannot be in the GLB (x-centring, outer - nominal and the hole
 * rule). Model space, stack-left (the caller's mirror group flips it with the model); numbers from `barnRailBoxes`. Black steel, transparent with
 * `userData.base` like every opening part, so it fades with its wall.
 */
export function SlideRail({ slide }: { slide: SlideProductSpec }) {
  const boxes = barnRailBoxes({
    holeWidth: slide.holeWidth,
    outerWidth: slide.outerWidth,
    outerHeight: slide.outerHeight,
    slideDepth: slide.slideDepth,
  });
  return (
    <group name="slide-rail">
      {boxes.map((box, index) => (
        <mesh key={`${box.name}-${index}`} name={box.name} position={box.center}>
          <boxGeometry args={box.size} />
          <meshStandardMaterial color={SLIDING_TRACK.color} roughness={SLIDING_TRACK.roughness} metalness={0.6} transparent userData={{ base: 1 }} />
        </mesh>
      ))}
    </group>
  );
}

/** 55-B: how a door's leaf is drawn on this face (see OpeningMesh's `swing`/`open`/`leaf`). */
type LeafState = { swing?: string; open?: boolean; leaf?: boolean };

function OpeningTransition({ opening, finish, leaf = {} }: { opening: Pick<RoomOpening, 'type' | 'width' | 'height' | 'sillHeight'>; finish: ResolvedOpeningFinish; leaf?: LeafState }) {
  const previousFinish = useRef(finish);
  const [leaving, setLeaving] = useState<ResolvedOpeningFinish | null>(null);
  const reducedMotion =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  useLayoutEffect(() => {
    if (previousFinish.current.style === finish.style && previousFinish.current.colorKey === finish.colorKey) return;
    setLeaving(reducedMotion ? null : previousFinish.current);
    previousFinish.current = finish;
  }, [finish, reducedMotion]);
  return (
    <>
      <OpeningMesh opening={opening} finish={finish} {...leaf} />
      {leaving && <FadingOpening key={`${leaving.style}-${leaving.colorKey}`} finish={leaving} opening={opening} leaf={leaf} onFinished={() => setLeaving(null)} />}
    </>
  );
}

function FadingOpening({ opening, finish, leaf = {}, onFinished }: { opening: Pick<RoomOpening, 'type' | 'width' | 'height' | 'sillHeight'>; finish: ResolvedOpeningFinish; leaf?: LeafState; onFinished: () => void }) {
  const group = useRef<Group>(null);
  const startedAt = useRef<number | null>(null);
  const done = useRef(false);
  useFrame(() => {
    if (!group.current || done.current) return;
    if (startedAt.current === null) startedAt.current = performance.now();
    const opacity = Math.max(0, 1 - (performance.now() - startedAt.current) / MATERIAL_TRANSITION_MS);
    group.current.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      mesh.raycast = () => null;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials as (Material & { opacity: number; userData: { base?: number; transitionBase?: number } })[]) {
        const base = material.userData.transitionBase ?? material.userData.base ?? 1;
        material.userData.transitionBase = base;
        material.userData.base = base * opacity;
        // Applied here as well: the wall fade loop skips a wall whose own alpha has settled.
        material.opacity = base * opacity;
      }
    });
    if (opacity === 0) {
      done.current = true;
      onFinished();
    }
  });
  return (
    <group ref={group} renderOrder={1} {...renderExclude('leaving')}>
      <OpeningMesh opening={opening} finish={finish} {...leaf} />
    </group>
  );
}

/**
 * Task 17: an always-visible shadow-only stand-in for a shell surface, so the exterior sun keeps
 * being blocked no matter what the interactive wall/ceiling fade currently shows to the camera (the
 * visible surfaces above stay `castShadow`-less and fade/hide normally). Invisible to any camera
 * (`colorWrite`/`depthWrite` off) and non-interactive. The view camera includes their layer
 * because three.js filters shadow casters against it; per-shadow-pass writes are limited to the sun. Reuses the same geometry as the visible surface —
 * no extra geometry is built for this.
 */
function ShadowCaster({
  geometry,
  position,
  userData,
}: {
  geometry: BufferGeometry;
  position?: [number, number, number];
  userData?: Record<string, unknown>;
}) {
  const writes = useRef({ color: true, depth: true });
  // LV-8i: a shadow stand-in (colorWrite off) is never part of the render; keeps the caller's own userData.
  const tagged = useMemo(() => renderTag('exclude', userData, 'shadow-caster'), [userData]);
  return (
    <mesh
      name="shell-shadow-caster"
      geometry={geometry}
      position={position}
      userData={tagged}
      castShadow
      raycast={() => null}
      ref={(mesh) => mesh?.layers.set(SHADOW_ONLY_LAYER)}
      onBeforeShadow={(_renderer, _object, _camera, shadowCamera, _geometry, material) => {
        writes.current = { color: material.colorWrite, depth: material.depthWrite };
        const exterior = shadowCamera.layers.isEnabled(SHADOW_ONLY_LAYER);
        material.colorWrite = exterior;
        material.depthWrite = exterior;
      }}
      onAfterShadow={(_renderer, _object, _camera, _shadowCamera, _geometry, material) => {
        material.colorWrite = writes.current.color;
        material.depthWrite = writes.current.depth;
      }}
    >
      <meshBasicMaterial colorWrite={false} depthWrite={false} shadowSide={DoubleSide} />
    </mesh>
  );
}

/**
 * Task 57-B: the sun shadow of a fitted door/window product, from `openingFrameCaster` (the product's
 * own meshes cast none). Owns its geometry, rebuilt when the frame changes.
 */
interface FittedCasterInput {
  opening: Pick<RoomOpening, 'id' | 'type' | 'offset' | 'width' | 'height' | 'sillHeight'>;
  wall: Pick<WallSegment, 'start' | 'dir' | 'inwardNormal'>;
  fullLeaf: boolean;
  glassHole: OpeningRect | null;
  /** An open SURFACE/POCKET sliding door: the frame-less hole casts nothing (the leaf stands aside). */
  bare?: boolean;
}

function FittedOpeningCaster({ opening, wall, fullLeaf, glassHole, bare = false }: FittedCasterInput) {
  // Rebuilt only when what the caster is made of changes (not on every new room/scene object).
  const signature = JSON.stringify([
    opening.type,
    opening.offset,
    opening.width,
    opening.height,
    opening.sillHeight,
    wall.start,
    wall.dir,
    wall.inwardNormal,
    fullLeaf,
    glassHole,
    bare,
  ]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the signature of its inputs
  const geometry = useMemo(() => toGeometry(openingFrameCaster(opening, wall, { fullLeaf, glassHole, bare })), [signature]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const userData = useMemo(() => ({ fittedOpening: opening.id, leaf: fullLeaf }), [opening.id, fullLeaf]);
  return <ShadowCaster geometry={geometry} userData={userData} />;
}

/**
 * Fades a group of wall-body meshes to `alpha` (times each material's own base opacity). 61-G: a material marked
 * `userData.normalised` (the ceiling slab's rim) takes the alpha normalised to the camera mode's resting opacity
 * (`modeBase`, 0.85 in dollhouse): it is fully opaque — an opaque material — whenever its wall is at rest, and only
 * goes transparent while the wall fades out, so the rim is never half-transparent over a standing wall.
 */
export function applyAlpha(group: Group, alpha: number, modeBase = 1): void {
  const visible = alpha > 0.02;
  // Openings and curtain rails in a wall group cast shadows: static shadow maps redraw when the group comes or goes.
  if (group.visible !== visible) requestLampShadowRefresh();
  group.visible = visible;
  group.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats as (Material & { opacity: number; userData: { base?: number; normalised?: boolean; renderRest?: unknown } })[]) {
      // LV-8i: a fitted door/window GLB's material has no stored base: keep its resting state ONCE, before the first overwrite, for the render.
      if (m.userData.base === undefined && m.userData.renderRest === undefined && !m.userData.normalised && !Object.isFrozen(m.userData))
        m.userData.renderRest = { opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite };
      if (m.userData.normalised) {
        const opacity = Math.min(1, alpha / modeBase);
        const transparent = opacity < 0.999;
        if (m.transparent !== transparent) {
          m.transparent = transparent;
          m.needsUpdate = true;
        }
        m.opacity = transparent ? opacity : 1;
        m.depthWrite = opacity > 0.5;
        continue;
      }
      m.transparent = true;
      m.opacity = (m.userData.base ?? 1) * alpha;
      m.depthWrite = alpha > 0.5;
    }
  });
}

/**
 * Floor, walls and openings from the frozen room document (FR-DSN-01).
 * Walls are hidden by camera *direction*, re-evaluated every frame while orbiting: whichever wall
 * the user turns the camera behind fades out (IKEA-Kreativ style), the others fade back in.
 */
/** `stairView` (P3-6i) must already pass the stale-frame rule (`useEditorHomeStairs`); without it the shell is drawn as before. */
export function RoomShell({ room, scene, stairView = EMPTY_ROOM_STAIR_VIEW }: { room: RoomDocument; scene: SceneDocument; stairView?: RoomStairView }) {
  const products = useEditorStore((s) => s.products);
  const fittedOf = (o: RoomOpening | StructureOpening) => resolveOpeningProduct(scene, o, products);
  const openingFinishes = scene.openings;
  const openDoors = useEditorStore((s) => s.openDoors);
  const floorSurface = resolveSurface(scene.floor, products, 'FLOOR');
  const ceilingSurface = resolveSurface(surfaceRef(scene, 'CEILING'), products, 'CEILING');
  // LV-8 ADR-1 stage 1b: the shell is the room as designed (the same object when the scene has no layer, so nothing changes). Designed
  // rises, ceiling presets and their levels come through the extrusion; the floor finishes of the layer are drawn by `DesignFloorZones`.
  // Ceiling openings do not render here; wall zones, new walls and joinery do (LV-8f). LV-8f-4: designed wall openings are `dz:` entries of `shellRoom.openings`
  // (hole through the extrusion; frame and glass, door arcs, baseboard cuts and casters below read `shellRoom.openings` too; `room.openings` stays the facts).
  const designZones = scene.designZones;
  const shellRoom = useMemo(() => effectiveRoom(room, { designZones }), [room, designZones]);
  // LV-8f-4: the raw room with ONLY the designed wall openings added (the same object without any): for readers that must not see the other designed
  // entries (baseboard strips, wall rails), so rooms without a designed wall opening stay byte-identical.
  const openingsRoom = useMemo(() => withDesignedOpenings(room, shellRoom), [room, shellRoom]);
  const designFloorFinishes = designOf(shellRoom).floorFinishes;
  // LV-8e-3: finish-only ceiling zones (priced and rendered before `DESIGN_ZONES_ENABLED` can be on anywhere).
  const designCeilingZones = designOf(shellRoom).ceilingZones;
  // LV-8f-2/3: wall zones (finish overlays, linings, niches), new walls' finishes and joinery boxes. Always drawn for a stored layer (a build that
  // declares `design-walls-v1` must show every kind it round-trips); the edit flag only gates the editor. A room without them: the same extrusion.
  const shellDesign = designOf(shellRoom);
  const wallNiches = useMemo(() => designWallNiches(shellDesign), [shellDesign]);
  const designStructureFinishes = useMemo(() => new Map(shellDesign.structureFinishes.map((f) => [f.structureId, f.material] as const)), [shellDesign]);
  const hasWallDesign = shellDesign.wallZones.length > 0 || shellDesign.joinery.length > 0;
  // CV3-10-2: a floor-to-ceiling lining with a panel or recesses is still a structure (collision, skirting, picking), but `WallTreatmentZone` draws
  // its body (recess holes, the panel's back): the structure's box stays as an invisible pick box, so it neither hides the recesses nor z-fights the panel.
  const treatedStructureIds = new Set(shellDesign.wallZones.filter(isTreatedZone).map((z) => `${DESIGN_ID_PREFIX}${z.zoneId}`));
  const skirtingHeight = scene.baseboard?.height ?? 0;
  const skirtlessKey = shellDesign.wallZones
    .filter((z) => treatedZoneDropsSkirting(z, skirtingHeight))
    .map((z) => `${DESIGN_ID_PREFIX}${z.zoneId}`)
    .join(',');
  const skirtlessStructureIds = useMemo(() => new Set(skirtlessKey ? skirtlessKey.split(',') : []), [skirtlessKey]);
  // LV-8k: each wall's stored thickness goes into the same extrusion, as one array computed inside this memo (it changes only with the room), whatever
  // `VITE_WALL_THICKNESS` says (the flag gates only the field and the PATCH: stored data always renders). A room that stores none passes nothing: the uniform
  // shell, byte for byte. The dollhouse and the home views never do.
  const geometry = useMemo(() => {
    const wallThicknesses = shellWallThicknesses(shellRoom);
    const options = { ...(wallNiches.length > 0 ? { niches: wallNiches } : {}), ...(wallThicknesses ? { wallThicknesses } : {}) };
    return extrudeRoom(shellRoom, undefined, Object.keys(options).length > 0 ? options : undefined);
  }, [shellRoom, wallNiches]);
  // P3-6i: a stairwell cuts the floor (same object back without rings). The UNCUT `geometry.floor` stays the base of the
  // room's own ceiling and its shadow caster; the cut floor feeds the floor, its underside, the overlays and its caster.
  const cut = useMemo(() => applyStairwellCut(geometry, shellRoom, stairView.floorRings), [geometry, shellRoom, stairView.floorRings]);
  const floorGeo = useMemo(() => toGeometry(geometry.floor), [geometry]);
  const cutFloorGeo = useMemo(() => (cut === geometry ? floorGeo : toGeometry(cut.floor)), [cut, geometry, floorGeo]);
  const floorHoleSidesGeo = useMemo(() => (cut.floorHoleSides ? toGeometry(cut.floorHoleSides) : null), [cut]);
  // Task 14: the floor/ceiling slab's own thickness — underside, topside, and perimeter edge.
  // Paper-thin outside this (dollhouse/exterior view) before this task; interior look is unchanged.
  const floorBottomGeo = useMemo(() => toGeometry(cut.floorBottom), [cut]);
  const floorEdgeGeo = useMemo(() => toGeometry(geometry.floorEdge), [geometry]);
  const ceilingTopGeo = useMemo(() => toGeometry(geometry.ceilingTop), [geometry]);
  // 61-G: the ceiling slab's 10 cm edge along the inner wall lines, `floorEdge`'s counterpart.
  const ceilingEdgeGeo = useMemo(() => toGeometry(geometry.ceilingEdge), [geometry]);
  // Task 44: the roof over each wall body. With the convex corner pieces it is the slab's rim; 61-G: each band
  // fades with its wall and each corner square with its corner block, like the floor slab (see the render below).
  const roofBandGeos = useMemo(
    () =>
      geometry.roofBands.map((b) => ({
        wallIndex: b.wallIndex,
        geo: toGeometry(b.mesh),
        side: toGeometry(b.side),
      })),
    [geometry],
  );
  // Task 45: the floor slab under each wall body, in that wall's own fade group like its roof band.
  const floorBandGeos = useMemo(
    () =>
      geometry.floorBands.map((b) => ({
        wallIndex: b.wallIndex,
        geo: toGeometry(b.mesh),
        side: toGeometry(b.side),
      })),
    [geometry],
  );
  const raisedTopGeos = useMemo(() => cut.raisedTops.map((m) => toGeometry(m)), [cut]);
  const raisedRiserGeos = useMemo(() => cut.raisedRisers.map((m) => toGeometry(m)), [cut]);
  // LV-8c: the closing faces against the walls; `cut` clips the platform caps where a stairwell opening reaches the wall.
  const raisedWallCapGeos = useMemo(
    () => (cut.raisedWallCaps.length > 0 ? [toGeometry(mergeMeshData(cut.raisedWallCaps))] : []),
    [cut],
  );
  const droppedCeilingWallCapGeos = useMemo(
    () => (geometry.droppedCeilingWallCaps.length > 0 ? [toGeometry(mergeMeshData(geometry.droppedCeilingWallCaps))] : []),
    [geometry],
  );
  const droppedCeilingTopGeos = useMemo(
    () => geometry.droppedCeilingTops.map((m) => toGeometry(m)),
    [geometry],
  );
  const droppedCeilingRiserGeos = useMemo(
    () => geometry.droppedCeilingRisers.map((m) => toGeometry(m)),
    [geometry],
  );
  const ceilingFrameTopGeos = useMemo(() => geometry.ceilingFrameTops.map((m) => toGeometry(m)), [geometry]);
  // LV-8d-3: the top faces of thin slabs (a cloud area, a cove lip). Ceiling material, fades with the ceiling, never picked, and not part
  // of the dropped-top / frame-top lists (their index is the recess hole key).
  const slabTopGeos = useMemo(() => geometry.slabTops.map((m) => toGeometry(m)), [geometry]);
  // CV2-04g §5.1: the recessed spots' holes. The planes that carry one are rebuilt from their hole polygons (a plane whose
  // holes did not change keeps its geometry); every other plane keeps today's geometry untouched. Holes are frozen while a
  // spot is dragged (`selectCeilingHoles`), so a pointer move rebuilds nothing.
  const ceilingExposure = useEditorStore((s) => s.ceilingExposure);
  const holeValidation = useEditorStore((s) => s.validation);
  const holeDragging = useEditorStore((s) => s.dragging);
  const holeSelectedId = useEditorStore((s) => s.selectedId);
  const holeFeed = selectCeilingHoles({
    scene,
    room: shellRoom,
    products,
    validation: holeValidation,
    dragging: holeDragging,
    selectedId: holeSelectedId,
  });
  // The flat ceiling mesh sits at `ceilingHeight` (position prop); dropped areas and the frame ring are drawn at world y.
  const holeGeos = useMemo(() => {
    const next = new Map<string, BufferGeometry>();
    for (const [key, plane] of holeFeed) next.set(key, ceilingPlaneGeometry(plane, key !== 'flat'));
    return next;
  }, [holeFeed]);
  // Dispose only what left the map (a plane whose holes changed or went away); everything on unmount.
  const heldHoleGeos = useRef<Map<string, BufferGeometry>>(new Map());
  useEffect(() => {
    const kept = new Set(holeGeos.values());
    heldHoleGeos.current.forEach((geo) => {
      if (!kept.has(geo)) geo.dispose();
    });
    heldHoleGeos.current = holeGeos;
  }, [holeGeos]);
  useEffect(
    () => () => {
      heldHoleGeos.current.forEach((geo) => geo.dispose());
    },
    [],
  );
  // Dev-server only (never in a build): the number of cut holes, read by the Playwright editor spec.
  const holeCount = [...holeFeed.values()].reduce((sum, plane) => sum + plane.holes.length, 0);
  // LV-8g-2: a skylight is a hole of the flat plane too (`openingId`), so the stairwell guard counts RECESS holes only; a skylight cuts the slab itself.
  const recessHoleCount = [...holeFeed.values()].reduce((sum, plane) => sum + plane.holes.filter((h) => h.openingId === undefined).length, 0);
  const skylights = shellDesign.ceilingOpenings;
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    document.documentElement.dataset.ceilingHoles = String(holeCount);
    return () => void delete document.documentElement.dataset.ceilingHoles;
  }, [holeCount]);
  // P3-6i: dev-only, like the engine's stairwell fallbacks: the ceiling stays uncut over a stair because recess holes own it.
  const ceilingRingCount = stairView.ceilingRings.length;
  useEffect(() => {
    if (import.meta.env.DEV && recessHoleCount > 0 && ceilingRingCount > 0) stairwellWarn('ceiling left uncut under a stair: the room has recessed ceiling holes');
  }, [recessHoleCount, ceilingRingCount]);
  // P3-6i: the lower room's ceiling under a stair. All or nothing (dropped area, frame, slope: inside the engine; recess holes: here).
  // LV-8g-2: the skylight rings join the same cut (slab top, hole sides, the shadow caster); with a recess hole only they are cut, so a stored
  // skylight + stairwell still cuts both (spec §4.2.2: the combination is a BLOCK/WARNING, never a silent drop of the skylight cut).
  const ceilingCut = useMemo(() => {
    const { rings } = ceilingCutRings(stairView.ceilingRings, skylightRings(skylights), recessHoleCount);
    return cutCeilingForStairwell(shellRoom, rings);
  }, [shellRoom, stairView.ceilingRings, recessHoleCount, skylights]);
  // LV-8g-2: a skylight whose slab cut failed lights nothing (the sky fill is skipped by `Lights`) and says so in development.
  const skylightCutFailed = skylights.length > 0 && ceilingCut === null;
  useEffect(() => {
    useSkylightStatus.setState({ cutFailed: skylightCutFailed });
    if (import.meta.env.DEV && skylightCutFailed) stairwellWarn('skylight ceiling cut failed; the slab stays closed and the sky fill is skipped');
    return () => useSkylightStatus.setState({ cutFailed: false });
  }, [skylightCutFailed]);
  const ceilingCutGeos = useMemo(
    () =>
      ceilingCut && {
        // The mesh sits at `ceilingHeight`; the engine's ceiling plane is already at that height in room coordinates.
        ceiling: toGeometry(ceilingCut.ceiling).translate(0, -room.ceilingHeight, 0),
        slabTop: toGeometry(ceilingCut.slabTop),
        holeSides: toGeometry(ceilingCut.holeSides),
      },
    [ceilingCut, room.ceilingHeight],
  );
  useEffect(
    () => () => {
      if (cutFloorGeo !== floorGeo) cutFloorGeo.dispose();
      floorHoleSidesGeo?.dispose();
    },
    [cutFloorGeo, floorGeo, floorHoleSidesGeo],
  );
  useEffect(
    () => () => {
      if (ceilingCutGeos) Object.values(ceilingCutGeos).forEach((geo) => geo.dispose());
    },
    [ceilingCutGeos],
  );
  // A skylight room draws the cut ceiling (stairwell and skylight rings) unless recess holes own the plane; every other room keeps today's choice.
  const flatCeilingGeo = skylights.length > 0 && recessHoleCount === 0 && ceilingCutGeos ? ceilingCutGeos.ceiling : (holeGeos.get('flat') ?? ceilingCutGeos?.ceiling ?? floorGeo);
  // LV-8g-2: the shaft above the slab and the glass pane (nothing without an opening).
  const skylightGeos = useMemo(() => {
    const m = skylightMeshes(room, skylights);
    return { well: m.wells ? toGeometry(m.wells) : null, glass: m.glass ? toGeometry(m.glass) : null };
  }, [room, skylights]);
  useEffect(
    () => () => {
      skylightGeos.well?.dispose();
      skylightGeos.glass?.dispose();
    },
    [skylightGeos],
  );
  const ceilingFrameRiserGeos = useMemo(
    () => geometry.ceilingFrameRisers.map((m) => toGeometry(m)),
    [geometry],
  );
  // Task 40: columns and interior walls, floor to ceiling.
  const structureGeos = useMemo(
    () =>
      geometry.structures.map((s) => ({
        id: s.id,
        sides: toGeometry(s.sides),
        top: toGeometry(s.top),
      })),
    [geometry],
  );
  // Stable per room: a fresh array on every render would rebuild (and leak) an arc geometry per door.
  const doorArcs = useMemo(
    () =>
      new Map(
        shellRoom.openings
          .filter((o) => o.type === 'DOOR' && !isSlidingDoor({ openings: openingFinishes }, o, products))
          .map((o) => [o.id, doorSwingPolygon(room.floorPolygon, o)] as const),
      ),
    // CV2-16g1b-0: a sliding product has no arc, so the fitted products decide too.
    [room, shellRoom, openingFinishes, products],
  );
  // 55-C: an interior-wall door's arc on the face it opens toward. CV2-16g1b-1a-ii: a sliding product has none (its clearance is judged on face 0).
  const structureDoorArcs = useMemo(() => {
    const walls = new Map((room.structures ?? []).filter((x) => x.kind === 'WALL').map((x) => [x.id, x] as const));
    return (room.structureOpenings ?? []).flatMap((o) => {
      const host = walls.get(o.structureId);
      if (o.type !== 'DOOR' || o.swing === 'NONE' || !host || isSlidingDoor({ openings: openingFinishes }, o, products)) return [];
      const faces = interiorWallFaces(host);
      const face = o.swing.startsWith('INWARD') ? faces[0] : faces[1];
      return [{ id: o.id, points: swingArc(face, o, face.inwardNormal) as [number, number][] }];
    });
  }, [room, openingFinishes, products]);
  const wallGeos = useMemo(
    () =>
      geometry.walls.map((w) => ({
        index: w.wallIndex,
        inner: toGeometry(w),
        outer: toGeometry(w.outer),
        cap: toGeometry(w.cap),
        startCap: toGeometry(w.startCap),
        endCap: toGeometry(w.endCap),
        reveals: toGeometry(w.reveals),
        nicheBacks: (w.nicheBacks ?? []).map((b) => ({ zoneId: b.zoneId, geo: toGeometry(b.mesh) })),
      })),
    [geometry],
  );
  // LV-8f: the niche backs are built in the memo above; released when it rebuilds or the shell goes.
  useEffect(() => () => wallGeos.forEach((w) => w.nicheBacks.forEach((b) => b.geo.dispose())), [wallGeos]);
  const cornerGeos = useMemo(
    () =>
      geometry.corners.map((c) => ({
        vertexIndex: c.vertexIndex,
        prevWall: c.prevWall,
        nextWall: c.nextWall,
        prev: toGeometry(c.prev),
        next: toGeometry(c.next),
        roof: toGeometry(c.roof),
        roofPrevSide: toGeometry(c.roofPrevSide),
        roofNextSide: toGeometry(c.roofNextSide),
        floor: toGeometry(c.floor),
        floorPrevSide: toGeometry(c.floorPrevSide),
        floorNextSide: toGeometry(c.floorNextSide),
      })),
    [geometry],
  );
  // Off by default (task 13): a scene without `baseboard` renders no strips at all, unchanged.
  const baseboardGeos = useMemo(
    () => {
      if (!scene.baseboard) return { strips: [], corners: [] };
      const parts = baseboardGeometry(
        // LV-8f-4: the strips are cut for the designed wall openings too, and only for them.
        openingsRoom,
        scene.baseboard.height,
        scene.baseboard.thickness ?? DEFAULT_BASEBOARD_THICKNESS,
      );
      return {
        strips: parts.strips.map((s) => ({ wallIndex: s.wallIndex, geo: toGeometry(s.mesh) })),
        corners: parts.corners.map((c) => ({
          vertexIndex: c.vertexIndex,
          prevWall: c.prevWall,
          nextWall: c.nextWall,
          geo: toGeometry(c.mesh),
        })),
      };
    },
    [openingsRoom, scene.baseboard],
  );
  // 53-B: the same baseboard round every column and interior wall (they never fade).
  const structureBaseboardGeos = useMemo(
    () =>
      scene.baseboard
        ? structureBaseboards(
            room,
            scene.baseboard.height,
            scene.baseboard.thickness ?? DEFAULT_BASEBOARD_THICKNESS,
          )
            // CV3-10-2: no skirting round a treated lining whose bottom LED or low recess it would cover.
            .filter((b) => !skirtlessStructureIds.has(b.structureId))
            .map((b) => ({ id: b.structureId, geo: toGeometry(b.mesh) }))
        : [],
    [room, scene.baseboard, skirtlessStructureIds],
  );
  useEffect(() => () => structureBaseboardGeos.forEach(({ geo }) => geo.dispose()), [structureBaseboardGeos]);
  // The wall's convex corner groups keep their fade rule. Reflex baseboard posts use that same
  // two-wall rule, so a post vanishes when either adjoining strip fades.
  const cornerRenderGeos = useMemo(() => {
    return [
      ...cornerGeos.map((c) => ({
        ...c,
        baseboard: null,
      })),
      ...baseboardGeos.corners
        .map((c) => ({
          ...c,
          prev: null,
          next: null,
          floor: null,
          floorPrevSide: null,
          floorNextSide: null,
          roof: null,
          roofPrevSide: null,
          roofNextSide: null,
          baseboard: c.geo,
        })),
    ];
  }, [cornerGeos, baseboardGeos]);
  useEffect(
    () => () => {
      floorGeo.dispose();
      floorBottomGeo.dispose();
      floorEdgeGeo.dispose();
      ceilingTopGeo.dispose();
      ceilingEdgeGeo.dispose();
      roofBandGeos.forEach(({ geo, side }) => {
        geo.dispose();
        side.dispose();
      });
      floorBandGeos.forEach(({ geo, side }) => {
        geo.dispose();
        side.dispose();
      });
      raisedTopGeos.forEach((geo) => geo.dispose());
      raisedRiserGeos.forEach((geo) => geo.dispose());
      raisedWallCapGeos.forEach((geo) => geo.dispose());
      droppedCeilingWallCapGeos.forEach((geo) => geo.dispose());
      droppedCeilingTopGeos.forEach((geo) => geo.dispose());
      droppedCeilingRiserGeos.forEach((geo) => geo.dispose());
      ceilingFrameTopGeos.forEach((geo) => geo.dispose());
      ceilingFrameRiserGeos.forEach((geo) => geo.dispose());
      slabTopGeos.forEach((geo) => geo.dispose());
      structureGeos.forEach(({ sides, top }) => {
        sides.dispose();
        top.dispose();
      });
      wallGeos.forEach(({ inner, outer, cap, startCap, endCap, reveals }) => {
        inner.dispose();
        outer.dispose();
        cap.dispose();
        startCap.dispose();
        endCap.dispose();
        reveals.dispose();
      });
      cornerGeos.forEach(({ prev, next, roof, roofPrevSide, roofNextSide, floor, floorPrevSide, floorNextSide }) => {
        roofPrevSide.dispose();
        roofNextSide.dispose();
        floorPrevSide.dispose();
        floorNextSide.dispose();
        prev.dispose();
        next.dispose();
        roof.dispose();
        floor.dispose();
      });
      baseboardGeos.strips.forEach(({ geo }) => geo.dispose());
      baseboardGeos.corners.forEach(({ geo }) => geo.dispose());
    },
    [
      floorGeo,
      floorBottomGeo,
      floorEdgeGeo,
      ceilingTopGeo,
      ceilingEdgeGeo,
      roofBandGeos,
      floorBandGeos,
      raisedTopGeos,
      raisedRiserGeos,
      raisedWallCapGeos,
      droppedCeilingWallCapGeos,
      droppedCeilingTopGeos,
      droppedCeilingRiserGeos,
      ceilingFrameTopGeos,
      ceilingFrameRiserGeos,
      slabTopGeos,
      structureGeos,
      wallGeos,
      cornerGeos,
      baseboardGeos,
    ],
  );
  const walls = useMemo(() => wallsOf(room.floorPolygon), [room]);
  const cameraMode = useEditorStore((s) => s.cameraMode);
  const wallKeyOf = (index: number): string =>
    scene.walls.find((w) => w.wallIndex === index)?.material.key ?? scene.defaultWall.key;
  const wallBodyColor = (index: number): string => wallBodyColorOf(scene, products, index);
  // 57-C: the slab rim's cut (top, room-facing face) in the colour the ceiling plane resolves to.
  const ceilingColor = ceilingColorOf(scene, products);
  const ceilingKey = resolveCeilingKey(scene.ceiling?.key);
  const readOnly = useEditorStore((s) => s.readOnly);
  // INS-00 3.5a: the shell takes no pick, hover or structure drag while inspecting (the walls and the room stay drawn).
  const inspecting = useEditorStore((s) => s.inspect !== null);
  const sheet = useEditorStore((s) => s.sheet);
  const wallPick = useEditorStore((s) => s.wallPick);
  const hoveredWall = useEditorStore((s) => s.hoveredWall);
  const setHoveredWall = useEditorStore((s) => s.setHoveredWall);
  const finishWallPick = useEditorStore((s) => s.finishWallPick);
  // Task 58-C: the room shell takes hover and click selection in the editable 3D views only.
  const fadeBase = cameraMode === 'DOLLHOUSE' ? 0.85 : 1;
  const interactive = !readOnly && !inspecting && cameraMode !== 'WALKTHROUGH' && cameraMode !== 'FLOOR_PLAN';
  const floorShell = shellHandlers({ kind: 'floor' });
  // Addendum D: the ceiling (its dropped areas and frame included) is one selectable surface, hit only while it is
  // actually shown (from below; faded out from above, a click falls through to what is behind it).
  const ceilingPick = interactive
    ? { raycast: ceilingRaycast, ...shellHandlers({ kind: 'ceiling' }, { enabled: ceilingSolid }) }
    : { raycast: () => null };
  const [highlightedWall, setHighlightedWall] = useState<number | null>(null);
  const highlightTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
  }, []);
  const draftOpeningId = useEditorStore((s) => s.draftOpeningId);
  // Task 57-B: the sun-shadow stand-ins of fitted door/window products, outside every fade group so a
  // faded wall's product still shapes the sunlight (see `ShadowCaster`). A window casts its frame ring.
  // A shut door casts its whole leaf, with a hole at its glass's bounds when the model has glass; an
  // open one only its frame ring (its swung leaf casts no sun shadow). Only once the model has loaded:
  // until then, or if it fails, the procedural fallback casts its own shadow.
  const openingGlass = useOpeningGlass();
  const sceneOpenings = scene.openings;
  const fittedIds = useMemo(
    () => fittedOpeningIds(shellRoom, { openings: sceneOpenings }, products, draftOpeningId),
    [shellRoom, sceneOpenings, products, draftOpeningId],
  );
  // Each entry is built into geometry by its own `FittedOpeningCaster`, which rebuilds only when its own
  // inputs change, so opening one door does not rebuild every caster.
  const fittedCasters = useMemo(() => {
    const casterOf = (o: RoomOpening | StructureOpening, wall: FittedCasterInput['wall'] | undefined) => {
      const glass = openingGlass.get(o.id);
      if (!wall || !glass || !fittedIds.has(o.id)) return [];
      const slide = slideSpecOf(resolveOpeningProduct({ openings: sceneOpenings }, o, products)?.product);
      // A slide door is open only with a side set (swing != NONE), like its pose: a stale `openDoors` flag changes nothing.
      const fullLeaf = o.type === 'DOOR' && !doorIsOpen(o, slide, openDoors);
      // An open barn or pocket leaf stands aside from a frame-less hole: no jamb ring (spec section 2.4).
      const bare = !fullLeaf && (slide?.mode === 'SURFACE' || slide?.mode === 'POCKET');
      return [{ key: o.id, opening: o, wall, fullLeaf, glassHole: fullLeaf ? glass.bounds : null, bare }];
    };
    const outer = shellRoom.openings.flatMap((o) => casterOf(o, walls[o.wallIndex]));
    const inner = (room.structureOpenings ?? []).flatMap((o) => {
      const host = room.structures?.find((x) => x.id === o.structureId && x.kind === 'WALL');
      return casterOf(o, host ? interiorWallFaces(host)[0] : undefined);
    });
    return [...outer, ...inner];
  }, [room, shellRoom, walls, fittedIds, openingGlass, openDoors, sceneOpenings, products]);
  const activeStructureId = useEditorStore((s) => s.activeStructureId);
  // A column / interior wall is solid: a click on it never reaches what stands behind it. With the
  // structures panel open it picks that structure's card; otherwise it clears the selection like
  // a click on the floor.
  const finishStructurePick = useEditorStore((s) => s.finishStructurePick);
  // Any wall pick (door/window or, 53-C, wall material) also takes a column or interior wall.
  const pickingStructure = useEditorStore((s) => s.wallPick);
  const wallTarget = useEditorStore((s) => s.wallTarget);
  const [hoveredStructure, setHoveredStructure] = useState<string | null>(null);
  // 53-A: drag a column or interior wall on the floor plane. The live position goes through
  // `structureDrafts` (as the panel's typed values do); the drop asks the page to PATCH it.
  const structureDrag = useRef<{
    id: string;
    start: Vector3;
    centre: [number, number];
    moved: boolean;
    pointerId: number;
    target: Element;
  } | null>(null);
  // Task 65 (B3, B5): a second finger cancels a touch drag through the store; the structure goes back (the draft is dropped)
  // and the pointer is let go.
  useEffect(
    () =>
      useEditorStore.subscribe((store) => {
        const drag = structureDrag.current;
        if (!drag || (store.dragging && store.dragPointerId === drag.pointerId)) return;
        structureDrag.current = null;
        drag.target.releasePointerCapture?.(drag.pointerId);
        if (!store.structureMove) store.setStructureDrafts(null);
      }),
    [],
  );
  const floorPlane = useMemo(() => new Plane(new Vector3(0, 1, 0), 0), []);
  const canDragStructure = cameraMode !== 'WALKTHROUGH' && cameraMode !== 'FLOOR_PLAN';
  const structureDown = (id: string) => (e: ThreeEvent<PointerEvent>) => {
    // A shared, read-only view never moves anything.
    if (readOnly || inspecting || pickingStructure || !canDragStructure || e.button !== 0) return;
    if (e.intersections[0]?.eventObject !== e.eventObject) return;
    // Task 65 (B5): a second finger (a pinch) never starts a structure drag.
    if (e.pointerType === 'touch' && isMultiTouchGesture()) return;
    const s = useEditorStore.getState().room?.structures?.find((x) => x.id === id);
    const hit = new Vector3();
    if (!s || !e.ray.intersectPlane(floorPlane, hit)) return;
    e.stopPropagation();
    structureDrag.current = { id, start: hit, centre: [s.x, s.z], moved: false, pointerId: e.pointerId, target: e.target as Element };
    (e.target as Element).setPointerCapture?.(e.pointerId);
    useEditorStore.getState().setDragging(true, e.pointerId);
  };
  const structureMove = (e: ThreeEvent<PointerEvent>) => {
    const drag = structureDrag.current;
    const hit = new Vector3();
    if (!drag || drag.pointerId !== e.pointerId || !e.ray.intersectPlane(floorPlane, hit)) return;
    e.stopPropagation();
    const dx = hit.x - drag.start.x;
    const dz = hit.z - drag.start.z;
    if (!drag.moved && Math.hypot(dx, dz) < 0.02) return; // a click, not a drag (yet)
    drag.moved = true;
    // The saved layout, not `room` (which may carry the panel's unsaved typed drafts).
    const saved = useEditorStore.getState().room?.structures ?? [];
    const s = saved.find((x) => x.id === drag.id);
    if (!s) return;
    const moved = draggedStructure(s, room.floorPolygon, [drag.centre[0] + dx, drag.centre[1] + dz]);
    useEditorStore.getState().setStructureDrafts(saved.map((x) => (x.id === drag.id ? moved : x)));
  };
  const structureUp = (e: ThreeEvent<PointerEvent>) => {
    const drag = structureDrag.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    structureDrag.current = null;
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    const store = useEditorStore.getState();
    store.setDragging(false, e.pointerId);
    if (!drag.moved || !store.structureDrafts) return;
    // Refused drops (outside the room, blocking a door…) go back where they were, with the reason.
    const issues = validateStructures({ ...room, structures: store.structureDrafts });
    if (issues.length > 0) {
      store.finishStructureMove(issues[0]!.message);
      return;
    }
    store.requestStructureMove(drag.id, store.structureDrafts);
  };
  const clickStructure = (id: string) => (e: ThreeEvent<MouseEvent>) => {
    if (readOnly || inspecting) return;
    // Task 58-C (S5): outside a pick, a click selects the column or interior wall (and points an open
    // structures or wall sheet at it); a drag still moves it.
    if (!pickingStructure) {
      if (interactive) shellHandlers({ kind: 'structure', id }).onClick(e);
      return;
    }
    if (!frontmost(e)) return;
    e.stopPropagation();
    // Task 50-E: picking a wall for a new door/window also takes an interior wall, at the clicked
    // point (a column is refused by the store, which says so in the pick prompt). 53-C: a wall
    // material pick takes either.
    {
      if (!takeClick(e)) return;
      const s = room.structures?.find((x) => x.id === id);
      const axis = s ? interiorWallAxis(s) : null;
      finishStructurePick(
        id,
        axis ? (e.point.x - axis.start[0]) * axis.dir[0] + (e.point.z - axis.start[1]) * axis.dir[1] : undefined,
      );
    }
  };
  const { camera } = useThree();
  // INS-00 3.8: while inspecting, the camera-to-item segment test decides which walls fade and whether the ceiling goes. The subject
  // (box, own walls, member ids) is derived from the scene, never from a mesh, and recomputed only when what it reads changes.
  const inspect = useEditorStore((s) => s.inspect);
  const inspectProducts = useEditorStore((s) => s.products);
  const inspectTemplates = useEditorStore((s) => s.templates);
  const inspected = useMemo(
    () => (inspect ? inspectSubject(scene, room, dimsOf(inspectProducts), inspect, runFade(room, scene, inspectTemplates)) : null),
    [inspect?.itemId, inspect?.compositionId, scene, room, inspectProducts, inspectTemplates], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const inspectedIds = useMemo(() => (inspected ? new Set(inspected.itemIds) : null), [inspected]);
  useEffect(
    () => () => {
      inspectFade.ids = new Set(); // a unmounted shell leaves no item pinned at alpha 1
    },
    [],
  );
  // The wall sheet's short highlight of a wall picked in 3D (a pick, or a canvas selection with the sheet open).
  const flashWall = (index: number) => {
    setHighlightedWall(index);
    if (highlightTimer.current !== null) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlightedWall(null), 850);
  };

  // One group per wall (wall mesh + its door/window overlays) so they fade together.
  const groups = useRef<(Group | null)[]>([]);
  const innerMeshes = useRef<(Mesh | null)[]>([]);
  const alphas = useRef<number[]>([]);
  // A corner block fades with whichever of its two walls fades, so no stub of a fading wall stays.
  const cornerGroups = useRef<(Group | null)[]>([]);
  const cornerAlphas = useRef<number[]>([]);
  const wallVisibility = useRef<boolean[]>(walls.map(() => true));
  const floorMesh = useRef<Mesh | null>(null);
  const floorHoleSidesMesh = useRef<Mesh | null>(null);
  const raisedTopMeshes = useRef<(Mesh | null)[]>([]);
  const raisedRiserMeshes = useRef<(Mesh | null)[]>([]);
  const raisedWallCapMeshes = useRef<(Mesh | null)[]>([]);
  const droppedCeilingWallCapMeshes = useRef<(Mesh | null)[]>([]);
  const droppedCeilingTopMeshes = useRef<(Mesh | null)[]>([]);
  const droppedCeilingRiserMeshes = useRef<(Mesh | null)[]>([]);
  const ceilingFrameTopMeshes = useRef<(Mesh | null)[]>([]);
  const ceilingFrameRiserMeshes = useRef<(Mesh | null)[]>([]);
  const slabTopMeshes = useRef<(Mesh | null)[]>([]);
  const ceilingMesh = useRef<Mesh | null>(null);
  const ceilingEdgeMesh = useRef<Mesh | null>(null);
  const ceilingHoleSidesMesh = useRef<Mesh | null>(null);
  const floorVisibility = useRef(true);
  const ceilingVisibility = useRef(true);
  const ceilingAlpha = useRef(1);
  const treatmentCache = useRef<{ subject: unknown; walls: unknown; x: number; y: number; z: number; treatment: InspectShellTreatment } | null>(null);

  useFrame((_, delta) => {
    const base = cameraMode === 'DOLLHOUSE' ? 0.85 : 1;
    const cam = camera.position;
    floorVisibility.current = surfaceVisible(cam.y, 0, 'above', floorVisibility.current);
    if (floorMesh.current) floorMesh.current.visible = floorVisibility.current;
    // P3-6i: the stairwell's hole sides belong to the floor; they go with it when the camera is below.
    if (floorHoleSidesMesh.current) floorHoleSidesMesh.current.visible = floorVisibility.current;
    raisedTopMeshes.current.forEach((mesh) => {
      if (mesh) mesh.visible = floorVisibility.current;
    });
    raisedRiserMeshes.current.forEach((mesh) => {
      if (mesh) mesh.visible = floorVisibility.current;
    });
    // LV-8c: the platform's wall caps go with the platform (never with wall alpha).
    raisedWallCapMeshes.current.forEach((mesh) => {
      if (mesh) mesh.visible = floorVisibility.current;
    });

    // Task 57-C: the ceiling (plane, dropped areas, frame) goes the moment the camera rises above it,
    // with no hysteresis or fade-out on that side: a plane at h seen from just above reads as a
    // ledge 10 cm under the slab rim's top. It fades back in once the camera is back below it.
    ceilingVisibility.current = ceilingVisible(cam.y, room.ceilingHeight, ceilingVisibility.current);
    // INS-00 3.8: the inspect treatment of this camera position, or null (not inspecting; the store holds ORBIT while it does).
    // Recomputed only when the camera or the subject changed: no per-frame allocation while the camera rests.
    let treatment: InspectShellTreatment | null = null;
    if (inspected && cameraMode === 'ORBIT') {
      const cached = treatmentCache.current;
      if (cached && cached.subject === inspected && cached.walls === walls && cached.x === cam.x && cached.y === cam.y && cached.z === cam.z)
        treatment = cached.treatment;
      else {
        treatment = inspectShellTreatment(inspected, [cam.x, cam.y, cam.z], walls, room.ceilingHeight);
        treatmentCache.current = { subject: inspected, walls, x: cam.x, y: cam.y, z: cam.z, treatment };
      }
    }
    inspectFade.ids = treatment && inspectedIds ? inspectedIds : NO_INSPECTED_ITEMS;
    if (!ceilingVisibility.current || treatment?.hideCeiling) {
      ceilingAlpha.current = 0;
    } else {
      const ceilingNext = MathUtils.damp(ceilingAlpha.current, 1, FADE_SPEED, delta);
      ceilingAlpha.current = Math.abs(ceilingNext - 1) < 0.005 ? 1 : ceilingNext;
    }
    // 61-G: the slab's inner edge goes with the ceiling plane it belongs to.
    for (const mesh of [ceilingMesh.current, ceilingEdgeMesh.current, ceilingHoleSidesMesh.current]) {
      if (!mesh) continue;
      const material = mesh.material as Material & { opacity: number };
      mesh.visible = ceilingAlpha.current > 0.02;
      material.transparent = true;
      material.opacity = ceilingAlpha.current;
      material.depthWrite = ceilingAlpha.current > 0.5;
    }
    // Task 15: the dropped-ceiling area is part of the interior ceiling surface, so it fades with
    // the same camera-height threshold as the flat ceiling above (both hidden from TOP_DOWN/TOP_3D).
    droppedCeilingTopMeshes.current.forEach((mesh) => {
      if (!mesh) return;
      const material = mesh.material as Material & { opacity: number };
      mesh.visible = ceilingAlpha.current > 0.02;
      material.transparent = true;
      material.opacity = ceilingAlpha.current;
      material.depthWrite = ceilingAlpha.current > 0.5;
    });
    // LV-8c: the dropped ceiling's wall caps fade with the ceiling plane, not with the wall.
    droppedCeilingWallCapMeshes.current.forEach((mesh) => {
      if (!mesh) return;
      const material = mesh.material as Material & { opacity: number };
      mesh.visible = ceilingAlpha.current > 0.02;
      material.transparent = true;
      material.opacity = ceilingAlpha.current;
      material.depthWrite = ceilingAlpha.current > 0.5;
    });
    droppedCeilingRiserMeshes.current.forEach((mesh) => {
      if (!mesh) return;
      const material = mesh.material as Material & { opacity: number };
      mesh.visible = ceilingAlpha.current > 0.02;
      material.transparent = true;
      material.opacity = ceilingAlpha.current;
      material.depthWrite = ceilingAlpha.current > 0.5;
    });
    // Task 15 follow-up: the whole-room ceiling frame fades the same way as the dropped-ceiling area.
    ceilingFrameTopMeshes.current.forEach((mesh) => {
      if (!mesh) return;
      const material = mesh.material as Material & { opacity: number };
      mesh.visible = ceilingAlpha.current > 0.02;
      material.transparent = true;
      material.opacity = ceilingAlpha.current;
      material.depthWrite = ceilingAlpha.current > 0.5;
    });
    ceilingFrameRiserMeshes.current.forEach((mesh) => {
      if (!mesh) return;
      const material = mesh.material as Material & { opacity: number };
      mesh.visible = ceilingAlpha.current > 0.02;
      material.transparent = true;
      material.opacity = ceilingAlpha.current;
      material.depthWrite = ceilingAlpha.current > 0.5;
    });
    // LV-8d-3: a slab's top face fades with the ceiling like the dropped surfaces it belongs to.
    slabTopMeshes.current.forEach((mesh) => {
      if (!mesh) return;
      const material = mesh.material as Material & { opacity: number };
      mesh.visible = ceilingAlpha.current > 0.02;
      material.transparent = true;
      material.opacity = ceilingAlpha.current;
      material.depthWrite = ceilingAlpha.current > 0.5;
    });

    if (treatment) {
      // The segment test replaces the camera-facing fade: a wall is shown unless the camera sees the item through it.
      const visibility = wallVisibility.current;
      for (const w of walls) visibility[w.index] = !treatment.cutWalls.includes(w.index);
    } else if (cameraMode !== 'TOP_DOWN' && cameraMode !== 'WALKTHROUGH') {
      wallVisibility.current = nextWallVisibility(walls, { x: cam.x, z: cam.z }, wallVisibility.current);
    }
    for (const w of walls) {
      let target = base;
      if (cameraMode !== 'TOP_DOWN' && cameraMode !== 'WALKTHROUGH') {
        if (!wallVisibility.current[w.index]) target = 0;
      }
      const current = alphas.current[w.index] ?? base;
      const next = MathUtils.damp(current, target, FADE_SPEED, delta);
      if (Math.abs(next - current) < 1e-4 && current === target) continue;
      alphas.current[w.index] = Math.abs(next - target) < 0.005 ? target : next;
      const g = groups.current[w.index];
      if (!g) continue;
      const a = alphas.current[w.index]!;
      applyAlpha(g, a, base);
    }
    // 54-E: share the fade with items fixed to a wall or the ceiling (see shellFade.ts).
    shellFade.ceiling = ceilingAlpha.current;
    for (const w of walls) shellFade.walls[w.index] = (alphas.current[w.index] ?? base) / base;
    cornerRenderGeos.forEach((corner, k) => {
      const group = cornerGroups.current[k];
      if (!group) return;
      const a = Math.min(alphas.current[corner.prevWall] ?? 1, alphas.current[corner.nextWall] ?? 1);
      if (cornerAlphas.current[k] === a) return;
      cornerAlphas.current[k] = a;
      applyAlpha(group, a, base);
    });
  }, SHELL_FADE_PRIORITY);

  return (
    <group>
      <mesh
        ref={keepRef(floorMesh)}
        geometry={cutFloorGeo}
        receiveShadow
        {...(interactive ? floorShell : {})}
      >
        <SurfaceMaterial product={floorSurface.product} variantId={scene.floor.variantId} materialKey={scene.floor.key} colorHex={scene.floor.colorHex} />
      </mesh>
      <SurfaceTransitionOverlay geometry={cutFloorGeo} materialKey={scene.floor.key} />
      <FloorOutline polygon={room.floorPolygon} />
      <CeilingOutline polygon={room.floorPolygon} height={room.ceilingHeight} />
      {/*
        Task 14: the floor slab's underside and perimeter edge — a flat, textureless colour (no
        SurfaceMaterial/texture map), matching how the wall body's own outer/cap faces are drawn.
        Task 45: shown in every camera mode, like the wall body's own thickness — it can only be
        seen from outside the room anyway.
      */}
      <mesh geometry={floorBottomGeo} receiveShadow raycast={() => null}>
        <meshStandardMaterial color={(scene.floor.colorHex ?? materialByKey(scene.floor.key).color)} roughness={0.9} />
      </mesh>
      <mesh geometry={floorEdgeGeo} receiveShadow raycast={() => null}>
        <meshStandardMaterial color={(scene.floor.colorHex ?? materialByKey(scene.floor.key).color)} roughness={0.9} />
      </mesh>
      {floorHoleSidesGeo && (
        <mesh ref={floorHoleSidesMesh} name="shell-floor-hole-sides" geometry={floorHoleSidesGeo} receiveShadow raycast={() => null} {...renderKeep()}>
          <meshStandardMaterial color={(scene.floor.colorHex ?? materialByKey(scene.floor.key).color)} roughness={0.9} side={DoubleSide} />
        </mesh>
      )}
      {raisedTopGeos.map((geo, index) => (
        <group key={`raised-top-${index}`}>
          <mesh
            ref={(mesh) => {
              raisedTopMeshes.current[index] = mesh;
            }}
            {...renderKeep()}
            geometry={geo}
            receiveShadow
            {...(interactive ? floorShell : {})}
          >
            <SurfaceMaterial product={floorSurface.product} variantId={scene.floor.variantId} materialKey={scene.floor.key} colorHex={scene.floor.colorHex} />
          </mesh>
          <SurfaceTransitionOverlay geometry={geo} materialKey={scene.floor.key} />
        </group>
      ))}
      {raisedRiserGeos.map((geo, index) => (
        <group key={`raised-riser-${index}`}>
          <mesh
            ref={(mesh) => {
              raisedRiserMeshes.current[index] = mesh;
            }}
            {...renderKeep()}
            geometry={geo}
            receiveShadow
          >
            <SurfaceMaterial product={floorSurface.product} variantId={scene.floor.variantId} materialKey={scene.floor.key} colorHex={scene.floor.colorHex} doubleSided />
          </mesh>
          <SurfaceTransitionOverlay geometry={geo} materialKey={scene.floor.key} />
        </group>
      ))}
      {designFloorFinishes.length > 0 && <DesignFloorZones finishes={designFloorFinishes} />}
      {designCeilingZones.length > 0 && (
        <DesignCeilingZones
          zones={designCeilingZones}
          alpha={ceilingAlpha}
          holeFeed={holeFeed}
          material={(zone) => (
            <SurfaceMaterial product={resolveSurface(zone.finish, products, 'CEILING').product} variantId={zone.finish.variantId} materialKey={zone.finish.key} colorHex={zone.finish.colorHex} transparent doubleSided />
          )}
        />
      )}
      {/* LV-8h §10: the edge a floor drag is held to (nothing without a magnet hint). */}
      <PlacementHintLine room={shellRoom} />
      {/* LV-8c (one merged mesh for all intervals): platform faces against the walls (where the risers above omit them), seen through a faded wall. They lie on
          the wall's inner face: polygon offset keeps the wall in front, no picking (would steal wall clicks), and no shadow
          caster (the wall faces already cast). */}
      {raisedWallCapGeos.map((geo, index) => (
        <mesh
          key={`raised-wall-cap-${index}`}
          ref={(mesh) => {
            raisedWallCapMeshes.current[index] = mesh;
          }}
          {...renderKeep()}
          name="shell-raised-wall-cap"
          geometry={geo}
          receiveShadow
          raycast={() => null}
        >
          <SurfaceMaterial product={floorSurface.product} variantId={scene.floor.variantId} materialKey={scene.floor.key} colorHex={scene.floor.colorHex} doubleSided polygonOffset />
        </mesh>
      ))}
      {/* Task 15: the dropped-ceiling area's own lowered underside and vertical drop — same pattern
          as the raised-floor top/riser above, painted with the ceiling material instead. */}
      {droppedCeilingTopGeos.map((geo, index) => (
        <group key={`dropped-ceiling-top-${index}`}>
          <mesh
            ref={(mesh) => {
              droppedCeilingTopMeshes.current[index] = mesh;
            }}
            {...renderKeep()}
            name="shell-ceiling-dropped-top"
            geometry={holeGeos.get(`area:${index}`) ?? geo}
            receiveShadow
            {...ceilingPick}
          >
            <SurfaceMaterial product={ceilingSurface.product} variantId={scene.ceiling?.variantId} materialKey={ceilingKey} colorHex={scene.ceiling?.colorHex} transparent doubleSided />
          </mesh>
          <SurfaceTransitionOverlay geometry={holeGeos.get(`area:${index}`) ?? geo} materialKey={ceilingKey} />
        </group>
      ))}
      {droppedCeilingRiserGeos.map((geo, index) => (
        <group key={`dropped-ceiling-riser-${index}`}>
          <mesh
            ref={(mesh) => {
              droppedCeilingRiserMeshes.current[index] = mesh;
            }}
            {...renderKeep()}
            name="shell-ceiling-dropped-riser"
            geometry={geo}
            receiveShadow
            {...ceilingPick}
          >
            <SurfaceMaterial product={ceilingSurface.product} variantId={scene.ceiling?.variantId} materialKey={ceilingKey} colorHex={scene.ceiling?.colorHex} transparent doubleSided />
          </mesh>
          <SurfaceTransitionOverlay geometry={geo} materialKey={ceilingKey} />
        </group>
      ))}
      {/* LV-8c: the dropped ceiling's closing faces at the walls; ceiling material and fade, like the risers above. */}
      {droppedCeilingWallCapGeos.map((geo, index) => (
        <mesh
          key={`dropped-ceiling-wall-cap-${index}`}
          ref={(mesh) => {
            droppedCeilingWallCapMeshes.current[index] = mesh;
          }}
          {...renderKeep()}
          name="shell-ceiling-dropped-wall-cap"
          geometry={geo}
          receiveShadow
          raycast={() => null}
        >
          <SurfaceMaterial product={ceilingSurface.product} variantId={scene.ceiling?.variantId} materialKey={ceilingKey} colorHex={scene.ceiling?.colorHex} transparent doubleSided polygonOffset />
        </mesh>
      ))}
      {/* Task 15 follow-up: the whole-room ceiling frame's border ring and its open-centre drop —
          same pattern as the positioned dropped-ceiling area above. */}
      {frameTopDraw(geometry.ceilingFrameTops, ceilingFrameTopGeos, holeGeos).map(({ key, geo }, index) => (
        <group key={key}>
          <mesh
            ref={(mesh) => {
              ceilingFrameTopMeshes.current[index] = mesh;
            }}
            {...renderKeep()}
            name="shell-ceiling-frame-top"
            geometry={geo}
            receiveShadow
            {...ceilingPick}
          >
            <SurfaceMaterial product={ceilingSurface.product} variantId={scene.ceiling?.variantId} materialKey={ceilingKey} colorHex={scene.ceiling?.colorHex} transparent doubleSided />
          </mesh>
          <SurfaceTransitionOverlay geometry={geo} materialKey={ceilingKey} />
        </group>
      ))}
      {ceilingFrameRiserGeos.map((geo, index) => (
        <group key={`ceiling-frame-riser-${index}`}>
          <mesh
            ref={(mesh) => {
              ceilingFrameRiserMeshes.current[index] = mesh;
            }}
            {...renderKeep()}
            name="shell-ceiling-frame-riser"
            geometry={geo}
            receiveShadow
            {...ceilingPick}
          >
            <SurfaceMaterial product={ceilingSurface.product} variantId={scene.ceiling?.variantId} materialKey={ceilingKey} colorHex={scene.ceiling?.colorHex} transparent doubleSided />
          </mesh>
          <SurfaceTransitionOverlay geometry={geo} materialKey={ceilingKey} />
        </group>
      ))}
      {/* LV-8d-3: the top of a thin slab (cloud area, cove lip): ceiling material, never picked. */}
      {slabTopGeos.map((geo, index) => (
        <mesh
          key={`slab-top-${index}`}
          ref={(mesh) => {
            slabTopMeshes.current[index] = mesh;
          }}
          {...renderKeep()}
          name="shell-ceiling-slab-top"
          geometry={geo}
          receiveShadow
          raycast={() => null}
        >
          <SurfaceMaterial product={ceilingSurface.product} variantId={scene.ceiling?.variantId} materialKey={ceilingKey} colorHex={scene.ceiling?.colorHex} transparent doubleSided />
        </mesh>
      ))}
      <mesh
        ref={ceilingMesh}
        {...renderKeep()}
        name="shell-ceiling"
        geometry={flatCeilingGeo}
        position={[0, room.ceilingHeight, 0]}
        receiveShadow
        {...ceilingPick}
      >
        {ceilingKey === DEFAULT_CEILING_KEY && !ceilingSurface.product ? (
          // Drawn flat, as before this was selectable: the paint texture would add roller noise and
          // change how every saved room without an explicit ceiling looks.
          <meshStandardMaterial
            color={materialByKey(DEFAULT_CEILING_KEY).color}
            roughness={materialByKey(DEFAULT_CEILING_KEY).roughness}
            side={DoubleSide}
            transparent
            userData={{ renderRest: { opacity: 1 } }}
          />
        ) : (
          <SurfaceMaterial product={ceilingSurface.product} variantId={scene.ceiling?.variantId} materialKey={ceilingKey} colorHex={scene.ceiling?.colorHex} transparent doubleSided />
        )}
      </mesh>
      {ceilingCutGeos && (
        <mesh ref={ceilingHoleSidesMesh} name="shell-ceiling-hole-sides" geometry={ceilingCutGeos.holeSides} receiveShadow raycast={() => null} {...renderKeep()}>
          <meshStandardMaterial color={ceilingColor} roughness={0.9} side={DoubleSide} transparent userData={{ renderRest: { opacity: 1 } }} />
        </mesh>
      )}
      {/* LV-8g-2: the skylight's shaft and glass (fade with the ceiling) and the throwaway sky card (hidden above the ceiling and when COVERED). */}
      {skylights.length > 0 && (
        <>
          <SkylightWells wellGeo={skylightGeos.well} glassGeo={skylightGeos.glass} alpha={ceilingAlpha} ceilingColor={ceilingColor} />
          <SkylightSkyCard openings={skylights.length} exposure={ceilingExposure} room={room} lighting={scene.lighting} />
        </>
      )}
      <CeilingKornis room={room} rails={scene.curtainRails} />
      <CeilingHolePreview room={room} scene={scene} />
      {/*
        61-G: the ceiling slab's 10 cm edge along each inner wall line, facing out of the room — the
        counterpart of the floor's `floorEdge`. It fades with the ceiling plane, so over a faded wall
        the ceiling reads as one 10 cm slab at one height. The rim over the wall bodies (roof bands and
        corner squares) fades with its wall / corner block, like the floor slab (this reverses 57-C).
      */}
      <mesh ref={ceilingEdgeMesh} name="shell-ceiling-edge" geometry={ceilingEdgeGeo} receiveShadow raycast={() => null} {...renderKeep()}>
        <meshStandardMaterial color={ceilingColor} roughness={0.9} transparent userData={{ renderRest: { opacity: 1 } }} />
      </mesh>
      {cornerRenderGeos.map(({ vertexIndex, prevWall, nextWall, prev, next, floor, floorPrevSide, floorNextSide, roof, roofPrevSide, roofNextSide, baseboard }, k) => (
        <group
          key={`corner-${vertexIndex}`}
          ref={(el) => {
            cornerGroups.current[k] = el;
            if (el) cornerAlphas.current[k] = NaN;
          }}
          {...renderKeep()}
        >
          {(
            [
              [prev, prevWall, 'body'],
              [next, nextWall, 'body'],
              [floorPrevSide, prevWall, 'slab'],
              [floorNextSide, nextWall, 'slab'],
            ] as const
          ).map(([geo, wallIndex, part]) => geo && (
            <mesh key={`${part}-${wallIndex}`} geometry={geo} receiveShadow raycast={part === 'slab' ? () => null : undefined}>
              <meshStandardMaterial
                color={wallBodyColor(wallIndex)}
                roughness={0.9}
                transparent
                userData={{ base: 1 }}
              />
            </mesh>
          ))}
          {/*
            61-G: the ceiling slab's rim over this corner block (top, underside, two outer edges), fading
            with it. `normalised`: opaque whenever the block is at rest, dollhouse included (applyAlpha).
          */}
          {roof && (
            <mesh name="shell-roof-corner" userData={{ rimWalls: [prevWall, nextWall] }} geometry={roof} receiveShadow raycast={() => null}>
              <meshStandardMaterial color={ceilingColor} roughness={0.9} userData={{ normalised: true }} />
            </mesh>
          )}
          {(
            [
              [roofPrevSide, prevWall, 'prev'],
              [roofNextSide, nextWall, 'next'],
            ] as const
          ).map(([geo, wallIndex, part]) => geo && (
            <mesh key={`roof-${part}`} name="shell-roof-corner" userData={{ rimWalls: [prevWall, nextWall] }} geometry={geo} receiveShadow raycast={() => null}>
              <meshStandardMaterial color={wallBodyColor(wallIndex)} roughness={0.9} userData={{ normalised: true }} />
            </mesh>
          ))}
          {/* Task 45: the floor slab under this corner block. */}
          {floor && (
            <mesh geometry={floor} receiveShadow raycast={() => null}>
              <meshStandardMaterial
                color={(scene.floor.colorHex ?? materialByKey(scene.floor.key).color)}
                roughness={0.9}
                transparent
                userData={{ base: 1 }}
              />
            </mesh>
          )}
          {baseboard && scene.baseboard && (
            <mesh geometry={baseboard} receiveShadow>
              <meshStandardMaterial
                color={materialByKey(scene.baseboard.key).color}
                roughness={0.7}
                transparent
                userData={{ base: 1 }}
              />
            </mesh>
          )}
        </group>
      ))}
      {wallGeos.map(({ index, inner, outer, cap, startCap, endCap, reveals, nicheBacks }) => {
        const ref = surfaceRef(scene, 'WALL', index);
        const wallSurface = resolveSurface(ref, products, 'WALL');
        const key = wallKeyOf(index);
        const wall = walls[index];
        // The rest of the wall body — outer face, top, both ends, opening reveals — is one solid
        // colour: the wall's own.
        const bodyColor = wallBodyColor(index);
        // B1: a wall faded below half opacity (and every door/window in it) takes no hover or click.
        // Read from the shared fade (normalised to the mode's base), the same value the raycast gate above uses.
        const wallSolid = () => (shellFade.walls[index] ?? 1) * fadeBase >= 0.5;
        // Built per event (not during render): the wall sheet's flash touches a timer ref.
        const wallShell = () =>
          shellHandlers(
            { kind: 'wall', index },
            { enabled: wallSolid, onSelect: () => sheet === 'wall' && flashWall(index) },
          );
        // three.js (r159+) skips an object's children when its `raycast` returns `false`; the cast is needed because
        // the typings declare `void`. So a faded wall's doors and windows are never hit (B1).
        const openingGate = (() => (wallSolid() ? undefined : false)) as unknown as Group['raycast'];
        return (
          <group
            key={index}
            ref={(el) => {
              groups.current[index] = el;
            }}
            {...renderKeep()}
          >
            <mesh
              ref={(mesh) => { innerMeshes.current[index] = mesh; }}
              geometry={inner}
              receiveShadow
              raycast={(raycaster, intersects) => {
                if ((alphas.current[index] ?? 1) < 0.5) return;
                const mesh = innerMeshes.current[index];
                if (mesh) Mesh.prototype.raycast.call(mesh, raycaster, intersects);
              }}
              onPointerOver={wallPick ? (event) => {
                event.stopPropagation();
                if ((alphas.current[index] ?? 1) >= 0.5) setHoveredWall(index);
              } : interactive ? (event) => wallShell().onPointerOver(event) : undefined}
              onPointerMove={!wallPick && interactive ? (event) => wallShell().onPointerMove(event) : undefined}
              onPointerOut={wallPick ? (event) => {
                event.stopPropagation();
                if (useEditorStore.getState().hoveredWall === index) setHoveredWall(null);
              } : interactive ? () => wallShell().onPointerOut() : undefined}
              onClick={readOnly || inspecting ? undefined : wallPick ? (event) => {
                if (!takeClick(event)) return;
                event.stopPropagation();
                // Where along the wall the click landed: a door/window pick places the new opening there.
                const along = wall
                  ? (event.point.x - wall.start[0]) * wall.dir[0] + (event.point.z - wall.start[1]) * wall.dir[1]
                  : undefined;
                finishWallPick(index, along);
                flashWall(index);
              } : interactive ? (event) => wallShell().onClick(event) : undefined}
            >
              <SurfaceMaterial product={wallSurface.product} variantId={ref.variantId} materialKey={key} colorHex={ref.colorHex} wall highlighted={
                (sheet === 'wall' && highlightedWall === index) || (wallPick && hoveredWall === index)
              } />
            </mesh>
            <SurfaceTransitionOverlay geometry={inner} materialKey={key} wall />
            {wall && <WallOutline wall={wall} height={room.ceilingHeight} index={index} />}
            {/*
              Every wall face is single-sided: a semi-transparent wall then reads as one solid body,
              never as a hollow box whose inside (the back of the outer face, the underside of the
              top) shows through. The two end faces sit on the mitre plane shared with the
              neighbouring wall — hidden inside it — and become the solid end of the wall when the
              neighbour fades away. Door/window openings are cut through both faces (extrudeRoom),
              so what shows through them is whatever is really behind the wall, not more wall; the
              reveals are the wall's own cut edge inside each opening.
            */}
            {[outer, cap, startCap, endCap, reveals].map((geo, part) => (
              <mesh key={part} geometry={geo} receiveShadow>
                <meshStandardMaterial
                  color={bodyColor}
                  roughness={0.9}
                  transparent
                  userData={{ base: 1 }}
                />
              </mesh>
            ))}
            {/* LV-8f-2/3: wall zones, linings, niches and joinery of this wall, inside its fade group (they fade with it). */}
            {hasWallDesign && wall && (
              <DesignWallZones
                design={shellDesign}
                wallIndex={index}
                wall={wall}
                room={shellRoom}
                bodyColor={bodyColor}
                nicheBacks={nicheBacks}
                material={(f) => <SurfaceMaterial product={resolveSurface(f, products, 'WALL').product} variantId={f.variantId} materialKey={f.key} colorHex={f.colorHex} wall polygonOffset={-2} />}
                surface={(f) => <SurfaceMaterial product={resolveSurface(f, products, 'WALL').product} variantId={f.variantId} materialKey={f.key} colorHex={f.colorHex} wall />}
                ceilingHeight={room.ceilingHeight}
              />
            )}
            {floorBandGeos
              .filter((c) => c.wallIndex === index)
              .map((c) => (
                <group key={`floor-band-${index}`}>
                  <mesh geometry={c.geo} receiveShadow raycast={() => null}>
                    <meshStandardMaterial
                      color={(scene.floor.colorHex ?? materialByKey(scene.floor.key).color)}
                      roughness={0.9}
                      transparent
                      userData={{ base: 1 }}
                    />
                  </mesh>
                  {/* 51-A: the slab's outer edge is this wall's outer face carried down. */}
                  <mesh geometry={c.side} receiveShadow raycast={() => null}>
                    <meshStandardMaterial color={bodyColor} roughness={0.9} transparent userData={{ base: 1 }} />
                  </mesh>
                </group>
              ))}
            {/*
              61-G: the ceiling slab's rim over this wall body — top, underside and the cut toward the room
              in the ceiling colour, the outer edge and end faces in the wall's (54-A) — fading with the wall
              like its floor band. `normalised`: opaque whenever the wall is at rest, dollhouse included.
            */}
            {roofBandGeos
              .filter((c) => c.wallIndex === index)
              .map((c) => (
                <group key={`roof-band-${index}`}>
                  <mesh name="shell-roof-band" userData={{ rimWalls: [index] }} geometry={c.geo} receiveShadow raycast={() => null}>
                    <meshStandardMaterial color={ceilingColor} roughness={0.9} userData={{ normalised: true }} />
                  </mesh>
                  <mesh name="shell-roof-band" userData={{ rimWalls: [index] }} geometry={c.side} receiveShadow raycast={() => null}>
                    <meshStandardMaterial color={bodyColor} roughness={0.9} userData={{ normalised: true }} />
                  </mesh>
                </group>
              ))}
            {scene.baseboard &&
              baseboardGeos.strips
                .filter((b) => b.wallIndex === index)
                .map((b) => (
                  <mesh key={`baseboard-${index}`} geometry={b.geo} receiveShadow>
                    <meshStandardMaterial
                      color={materialByKey(scene.baseboard!.key).color}
                      roughness={0.7}
                      transparent
                      userData={{ base: 1 }}
                    />
                  </mesh>
                ))}
            {/* 54-C / 57-D: wall rails on this wall (`WallRail`); a ceiling korniş is drawn by CeilingKornis. */}
            {wall &&
              (scene.curtainRails ?? [])
                .filter((r) => r.wallIndex === index && railMount(r) === 'WALL')
                .map((r) => <WallRail key={`rail-${r.id}`} rail={r} wall={wall} room={openingsRoom} />)}
            {/* Openings drawn as overlays on their wall: door leaf + swing arc on the floor, window as a lighter panel. */}
            {wall &&
              shellRoom.openings
                .filter((o) => o.wallIndex === index)
                .map((o) => {
                  const cx = wall.start[0] + wall.dir[0] * (o.offset + o.width / 2);
                  const cz = wall.start[1] + wall.dir[1] * (o.offset + o.width / 2);
                  const angle = Math.atan2(-wall.dir[1], wall.dir[0]);
                  const arc = doorArcs.get(o.id) ?? null;
                  // B1: no shell handlers on the draft (DraggableOpening owns it).
                  // LV-8f-4: a designed opening (`dz:` id) is not selectable in slice 1 (no half-wired tap; delete is in the "Kapı & pencere" list).
                  const handlers =
                    interactive && o.id !== draftOpeningId && !isDesignedOpeningId(o.id)
                      ? shellHandlers({ kind: 'opening', id: o.id }, { enabled: wallSolid })
                      : {};
                  // LV-8k: the selection outline spans the wall's own depth (the product itself stays where it is: the catalogue `OpeningProduct` call is unchanged).
                  const outlineDepth = wallThicknessOf(shellRoom, o.wallIndex);
                  return (
                    <group key={o.id} userData={{ editorInteraction: 'opening', shellOpening: o.id !== draftOpeningId }} raycast={openingGate} {...handlers}>
                      {/* Local frame: x along the wall, z into the room (see OpeningMesh). */}
                      <group
                        position={[cx, o.sillHeight + o.height / 2, cz]}
                        rotation={[0, angle, 0]}
                      >
                        {o.id !== draftOpeningId && (
                          <OpeningOutline
                            id={o.id}
                            size={{ width: o.width + 0.04, height: o.height + 0.04, depth: outlineDepth + 0.04 }}
                            position={[0, 0, -outlineDepth / 2]}
                          />
                        )}
                        {o.id === draftOpeningId ? (
                          <DraggableOpening
                            opening={o}
                            wall={wall}
                            finish={resolveOpeningFinish(scene, o)}
                            leaf={{ swing: o.swing, open: Boolean(openDoors[o.id]) }}
                          />
                        ) : fittedOf(o)?.glbUrl ? (
                          <OpeningProduct
                            opening={o}
                            finish={resolveOpeningFinish(scene, o)}
                            url={fittedOf(o)!.glbUrl!}
                            depth={fittedOf(o)!.product.depth}
                            leaf={{ swing: o.swing, open: Boolean(openDoors[o.id]) }}
                            slide={slideSpecOf(fittedOf(o)!.product)}
                          />
                        ) : (
                          <OpeningTransition
                            opening={o}
                            finish={resolveOpeningFinish(scene, o)}
                            leaf={{ swing: o.swing, open: Boolean(openDoors[o.id]) }}
                          />
                        )}
                      </group>
                      {arc && <ArcOverlay openingId={o.id} points={arc} />}
                    </group>
                  );
                })}
          </group>
        );
      })}
      {/*
        Task 40: columns and interior walls, painted like the room's default wall. Unlike the room's
        own walls they never fade — they stand inside the room, so there is no "outside" to look in
        from. The top face sits at ceiling height and only shows once the ceiling is hidden.
      */}
      {structureGeos.map(({ id, sides, top }) => {
        // 51-B: its own paint or surface product, else the room's default wall material.
        const ref = designStructureFinishes.get(id) ?? structureSurfaceRef(scene, id);
        const surface = resolveSurface(ref, products, 'WALL');
        const topColor =
          surface.product?.surface?.priceUnit === 'LITRE' && surface.product.surface.paintHex
            ? surface.product.surface.paintHex
            : refColorOf(ref);
        const structureShell = shellHandlers({ kind: 'structure', id });
        const treated = treatedStructureIds.has(id);
        return (
        <group key={`structure-${id}`}>
          <mesh
            geometry={sides}
            receiveShadow
            {...(treated ? { visible: false, ...renderExclude('pick-box') } : {})}
            onClick={clickStructure(id)}
            onPointerDown={structureDown(id)}
            onPointerMove={(event) => {
              structureMove(event);
              if (!pickingStructure && interactive) structureShell.onPointerMove(event);
            }}
            onPointerUp={structureUp}
            onPointerCancel={structureUp}
            onPointerOver={pickingStructure ? (event) => {
              event.stopPropagation();
              setHoveredStructure(id);
            } : interactive ? structureShell.onPointerOver : undefined}
            onPointerOut={pickingStructure
              ? () => setHoveredStructure((h) => (h === id ? null : h))
              : interactive ? structureShell.onPointerOut : undefined}
          >
            <SurfaceMaterial
              materialKey={ref.key}
              colorHex={ref.colorHex}
              product={surface.product}
              variantId={ref.variantId}
              highlighted={
                (sheet === 'structures' && activeStructureId === id) ||
                (sheet === 'wall' && wallTarget === `structure:${id}`) ||
                (pickingStructure && hoveredStructure === id)
              }
            />
          </mesh>
          {!treated && <SurfaceTransitionOverlay geometry={sides} materialKey={ref.key} />}
          <ShellOutline geometry={sides} shell={{ kind: 'structure', id }} />
          {!treated && (
            <mesh geometry={top} receiveShadow raycast={() => null}>
              <meshStandardMaterial color={topColor} roughness={0.9} />
            </mesh>
          )}
        </group>
        );
      })}
      {scene.baseboard &&
        structureBaseboardGeos.map(({ id, geo }) => (
          <mesh key={`structure-baseboard-${id}`} name={`structure-baseboard-${id}`} geometry={geo} receiveShadow raycast={() => null}>
            <meshStandardMaterial color={materialByKey(scene.baseboard!.key).color} roughness={0.7} />
          </mesh>
        ))}
      {structureDoorArcs.map((arc) => (
        <ArcOverlay key={`arc-${arc.id}`} openingId={arc.id} points={arc.points} />
      ))}
      {/* Task 50-E: doors/windows in interior walls, a frame on each face (or one fitted product
          centred in the wall's thickness). Local frame as for outer walls: x along the wall, z out
          of the face. */}
      {(room.structureOpenings ?? []).map((o) => {
        const host = room.structures?.find((s) => s.id === o.structureId && s.kind === 'WALL');
        if (!host) return null;
        const finish = resolveOpeningFinish(scene, o);
        const fitted = fittedOf(o);
        const along = o.offset + o.width / 2;
        // S5: one group per door/window (every face), selectable as a whole; never the draft (B1).
        const handlers =
          interactive && o.id !== draftOpeningId ? shellHandlers({ kind: 'opening', id: o.id }) : {};
        return (
          <group key={o.id} userData={{ editorInteraction: 'opening', shellOpening: o.id !== draftOpeningId }} {...handlers}>
        {interiorWallFaces(host).map((face, side) => {
          const position: [number, number, number] = [
            face.start[0] + face.dir[0] * along,
            o.sillHeight + o.height / 2,
            face.start[1] + face.dir[1] * along,
          ];
          const rotation: [number, number, number] = [0, Math.atan2(face.inwardNormal[0], face.inwardNormal[1]), 0];
          const outline = side === 0 && o.id !== draftOpeningId && (
            <OpeningOutline
              id={o.id}
              size={{ width: o.width + 0.04, height: o.height + 0.04, depth: host.depth + 0.04 }}
              position={[0, 0, -host.depth / 2]}
            />
          );
          if (fitted?.glbUrl && o.id !== draftOpeningId) {
            // CV2-16g1b-1c: a SURFACE door hangs on face 1 for OUTWARD_* (`slideFaceOf`); every other product, as before, on face 0. LEFT/RIGHT is
            // seen from face 0 on both (the model mirrors once more in face 1's frame, `slidePose`). The selection outline stays on face 0.
            const slide = slideSpecOf(fitted.product);
            const productFace = slide ? slideFaceOf(o.swing, slide.mode, true) : 0;
            if (side === productFace)
              return (
                <group key={`${o.id}-product`} position={position} rotation={rotation}>
                  <OpeningProduct opening={o} finish={finish} url={fitted.glbUrl} depth={fitted.product.depth} wallThickness={host.depth} leaf={{ swing: o.swing, open: Boolean(openDoors[o.id]) }} slide={slide} face={productFace} />
                  {outline}
                </group>
              );
            return outline ? (
              <group key={`${o.id}-outline`} position={position} rotation={rotation}>
                {outline}
              </group>
            ) : null;
          }
          return (
            <group key={`${o.id}-${side}`} position={position} rotation={rotation}>
              {/* 55-B: the first face's leaf turns (INWARD toward it, OUTWARD through the wall to the
                  other side); the other face shows its leaf only while the door is shut. */}
              {o.id === draftOpeningId && side === 0 ? (
                <DraggableOpening opening={o} wall={face} finish={finish} leaf={{ swing: o.swing, open: Boolean(openDoors[o.id]) }} />
              ) : (
                <OpeningTransition
                  opening={o}
                  finish={finish}
                  leaf={side === 0 ? { swing: o.swing, open: Boolean(openDoors[o.id]) } : { leaf: !openDoors[o.id] }}
                />
              )}
              {outline}
            </group>
          );
        })}
          </group>
        );
      })}
      {/* Task 17: shadow-only occluders for the exterior sun — see `ShadowCaster` above. Deliberately
          siblings of the fading groups above, not children of them, so a faded wall or hidden
          ceiling still blocks the sun; the visible surfaces above stay non-casting. */}
      <group>
        <ShadowCaster geometry={cutFloorGeo} />
        <ShadowCaster geometry={floorBottomGeo} />
        <ShadowCaster geometry={floorEdgeGeo} />
        <ShadowCaster geometry={ceilingCutGeos?.ceiling ?? floorGeo} position={[0, room.ceilingHeight, 0]} />
        <ShadowCaster geometry={ceilingCutGeos?.slabTop ?? ceilingTopGeo} />
        {skylightGeos.well && <ShadowCaster geometry={skylightGeos.well} />}
        {fittedCasters.map(({ key, ...caster }) => (
          <FittedOpeningCaster key={`shadow-fitted-opening-${key}`} {...caster} />
        ))}
        {roofBandGeos.map((c, i) => (
          <group key={`shadow-roof-band-${i}`}>
            <ShadowCaster geometry={c.geo} />
            <ShadowCaster geometry={c.side} />
          </group>
        ))}
        {cornerGeos.map((c, i) => (
          <group key={`shadow-roof-corner-${i}`}>
            <ShadowCaster geometry={c.roof} />
            <ShadowCaster geometry={c.roofPrevSide} />
            <ShadowCaster geometry={c.roofNextSide} />
          </group>
        ))}
        {raisedTopGeos.map((geo, i) => (
          <ShadowCaster key={`shadow-raised-top-${i}`} geometry={geo} />
        ))}
        {raisedRiserGeos.map((geo, i) => (
          <ShadowCaster key={`shadow-raised-riser-${i}`} geometry={geo} />
        ))}
        {droppedCeilingTopGeos.map((geo, i) => (
          <ShadowCaster key={`shadow-dropped-top-${i}`} geometry={geo} />
        ))}
        {droppedCeilingRiserGeos.map((geo, i) => (
          <ShadowCaster key={`shadow-dropped-riser-${i}`} geometry={geo} />
        ))}
        {ceilingFrameTopGeos.map((geo, i) => (
          <ShadowCaster key={`shadow-frame-top-${i}`} geometry={geo} />
        ))}
        {ceilingFrameRiserGeos.map((geo, i) => (
          <ShadowCaster key={`shadow-frame-riser-${i}`} geometry={geo} />
        ))}
        {slabTopGeos.map((geo, i) => (
          <ShadowCaster key={`shadow-slab-top-${i}`} geometry={geo} />
        ))}
        {structureGeos.map(({ id, sides }) => (
          <ShadowCaster key={`shadow-structure-${id}`} geometry={sides} />
        ))}
        {scene.baseboard &&
          baseboardGeos.strips.map((b, i) => (
            <ShadowCaster key={`shadow-baseboard-${i}`} geometry={b.geo} />
          ))}
        {structureBaseboardGeos.map(({ id, geo }) => (
          <ShadowCaster key={`shadow-structure-baseboard-${id}`} geometry={geo} />
        ))}
        {scene.baseboard &&
          baseboardGeos.corners.map((c) => (
            <ShadowCaster key={`shadow-baseboard-corner-${c.vertexIndex}`} geometry={c.geo} />
          ))}
        {cornerGeos.map(({ vertexIndex, prev, next }) => (
          <group key={`shadow-corner-${vertexIndex}`}>
            <ShadowCaster geometry={prev} />
            <ShadowCaster geometry={next} />
          </group>
        ))}
        {wallGeos.map(({ index, inner, outer, cap, startCap, endCap, reveals }) => (
          <group key={`shadow-wall-${index}`}>
            <ShadowCaster geometry={inner} />
            <ShadowCaster geometry={outer} />
            <ShadowCaster geometry={cap} />
            <ShadowCaster geometry={startCap} />
            <ShadowCaster geometry={endCap} />
            <ShadowCaster geometry={reveals} />
          </group>
        ))}
      </group>
    </group>
  );
}

/**
 * A door's swing arc on the floor, drawn only while it is relevant (task 58-B, `arcVisible`): the boolean selector keeps
 * RoomShell from re-rendering on hover. It never takes a click (`raycast` null), so it cannot steal one from the floor.
 */
function ArcOverlay({ openingId, points }: { openingId: string; points: [number, number][] }) {
  // S1-02 §3: no door arc in presentation mode.
  const visible = useEditorStore((s) => !s.presenting && arcVisible(openingId, s));
  return visible ? <ArcMesh openingId={openingId} points={points} /> : null;
}

function ArcMesh({ openingId, points }: { openingId: string; points: [number, number][] }) {
  const geo = useMemo(() => {
    const g = new BufferGeometry();
    const pos: number[] = [];
    // Fan triangles from the hinge.
    for (let i = 1; i < points.length - 1; i++) {
      pos.push(
        points[0]![0],
        0.004,
        points[0]![1],
        points[i]![0],
        0.004,
        points[i]![1],
        points[i + 1]![0],
        0.004,
        points[i + 1]![1],
      );
    }
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.computeVertexNormals();
    return g;
  }, [points]);
  useEffect(() => () => geo.dispose(), [geo]);
  return (
    <mesh geometry={geo} name={`door-arc-${openingId}`} raycast={() => null} {...renderExclude('door-arc')}>
      <meshBasicMaterial
        color="#c9643a"
        transparent
        opacity={0.18}
        side={DoubleSide}
        depthWrite={false}
        userData={{ base: 0.18 }}
      />
    </mesh>
  );
}

/** Task 58-C: whether a shell element is hovered / selected, as booleans so only this leaf re-renders on hover. */
function useShellHighlight(shell: ShellSelection) {
  // S1-02 §3: in presentation mode no hover outline, and the selection outline follows the "Seçim çerçevesi" switch.
  const hovered = useEditorStore((s) => !s.presenting && sameShell(s.hoveredShell, shell));
  const selected = useEditorStore(
    (s) =>
      (!s.presenting || s.presentationOptions.outline) &&
      (sameShell(s.selectedShell, shell) || (shell.kind === 'opening' && s.activeOpeningId === shell.id)),
  );
  return { hovered, selected };
}

/** The item-style outline of a door/window (N3), replacing the active card's old emerald wireframe (B3). */
function OpeningOutline({
  id,
  size,
  position,
}: {
  id: string;
  size: { width: number; height: number; depth: number };
  position: [number, number, number];
}) {
  const { hovered, selected } = useShellHighlight({ kind: 'opening', id });
  return hovered || selected ? (
    <group name={`opening-outline-${id}`} {...renderExclude('outline')}>
      <ItemOutline size={size} selected={selected} position={position} />
    </group>
  ) : null;
}

/** The outline of a column's or interior wall's sides (their boundary edges). */
function ShellOutline({ geometry, shell }: { geometry: BufferGeometry; shell: ShellSelection }) {
  const { hovered, selected } = useShellHighlight(shell);
  return hovered || selected ? (
    <mesh
      geometry={geometry}
      raycast={() => null}
      name={`structure-outline-${shell.kind === 'structure' ? shell.id : ''}`}
      {...renderExclude('outline')}
    >
      <meshBasicMaterial visible={false} />
      <ShellEdgesLine selected={selected} />
    </mesh>
  ) : null;
}

/**
 * A room wall's outline: the rectangle of its inner face, a hair into the room. (An `Edges` of the inner-face mesh
 * also traced the T-junctions of its triangulation round the openings, which read as stray lines.)
 */
function WallOutline({ wall, height, index }: { wall: WallSegment; height: number; index: number }) {
  const { hovered, selected } = useShellHighlight({ kind: 'wall', index });
  const points = useMemo(() => {
    const inset = 0.006;
    const at = (along: number, y: number): [number, number, number] => [
      wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * inset,
      y,
      wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * inset,
    ];
    return [at(0, 0.005), at(wall.length, 0.005), at(wall.length, height - 0.005), at(0, height - 0.005), at(0, 0.005)];
  }, [wall, height]);
  return hovered || selected ? (
    <Line
      name={`wall-outline-${index}`}
      {...renderExclude('outline')}
      points={points}
      color={selected ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR}
      lineWidth={selected ? 2.5 : 2}
      depthTest={false}
      transparent
      renderOrder={20}
      raycast={() => null}
    />
  ) : null;
}

const NO_INSPECTED_ITEMS: ReadonlySet<string> = new Set();

/** Addendum D: the ceiling takes clicks and hover only while at least half shown (`shellFade.ceiling`). */
export const ceilingSolid = () => shellFade.ceiling >= 0.5;

/** How far behind its true distance a ceiling hit is reported, so a flush/recessed ceiling spot wins the tie. */
export const CEILING_HIT_BIAS = 1e-3;

/**
 * The ceiling meshes' raycast: no hit while the ceiling is faded out (three.js raycasts invisible meshes too). A hit is
 * pushed back by `CEILING_HIT_BIAS`, so an item whose face lies in the ceiling plane is always the frontmost.
 */
function ceilingRaycast(this: Mesh, ...args: Parameters<Mesh['raycast']>): void {
  if (!ceilingSolid()) return;
  const hits = args[1];
  const before = hits.length;
  Mesh.prototype.raycast.apply(this, args);
  for (let i = before; i < hits.length; i++) hits[i]!.distance += CEILING_HIT_BIAS;
}

/**
 * Addendum D: the ceiling polygon's outline just below the ceiling, in the item colours. Hidden while the ceiling is
 * faded out, so a selected ceiling leaves no floating line in a view from above.
 */
function CeilingOutline({ polygon, height }: { polygon: [number, number][]; height: number }) {
  const { hovered, selected } = useShellHighlight({ kind: 'ceiling' });
  const group = useRef<Group | null>(null);
  const points = useMemo(
    () => [...polygon, polygon[0]!].map(([x, z]) => [x, height - 0.005, z] as [number, number, number]),
    [polygon, height],
  );
  useFrame(() => {
    if (group.current) group.current.visible = ceilingSolid();
  });
  return hovered || selected ? (
    <group ref={group} name="ceiling-outline" {...renderExclude('outline')}>
      <Line
        {...renderExclude('outline')}
        points={points}
        color={selected ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR}
        lineWidth={selected ? 2.5 : 2}
        depthTest={false}
        transparent
        renderOrder={20}
        raycast={() => null}
      />
    </group>
  ) : null;
}

/** The floor polygon's outline just above the floor, in the item colours. */
function FloorOutline({ polygon }: { polygon: [number, number][] }) {
  const { hovered, selected } = useShellHighlight({ kind: 'floor' });
  const points = useMemo(
    () => [...polygon, polygon[0]!].map(([x, z]) => [x, 0.005, z] as [number, number, number]),
    [polygon],
  );
  return hovered || selected ? (
    <Line
      name="floor-outline"
      {...renderExclude('outline')}
      points={points}
      color={selected ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR}
      lineWidth={selected ? 2.5 : 2}
      depthTest={false}
      transparent
      renderOrder={20}
      raycast={() => null}
    />
  ) : null;
}
