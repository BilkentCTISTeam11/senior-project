import { GATED_GLOW_TAG, renderExclude, renderKeep, renderTag } from '../render/renderTags';
import { useRenderTag } from '../render/useRenderTag';
import { ModelErrorBoundary } from './ModelErrorBoundary';
import { modelUrlOf } from '../modelUrl';
import { pointerRay } from './pointerRay';
import { padYields, pickPadSize } from './smallItemPick';
import { Html, useGLTF } from '@react-three/drei';
import { ItemOutline, itemOutlineState, SELECTED_OUTLINE_COLOR } from './ItemOutline';
import { selectionToolbarVisible } from '../shellSelection';
import { type ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import { memo, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, MoveUpRight, Lightbulb, LightbulbOff, Palette, Repeat2, RotateCcw, RotateCw, Trash2 } from 'lucide-react';
import { hasHousingMask, luminairePart, recordLuminairePart } from './fixtureParts';
import { inferChandelierCups, splitFixtureSlots } from './fixtureSlots';
import { useExteriorMode } from '../lightingView';
import { Box3, Color, type Group, type Intersection, type Material, Mesh, MeshStandardMaterial, type Object3D, Plane, Raycaster, type Texture, Vector3 } from 'three';
import { type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import {
  alongWall,
  backFaceMidpoint,
  CEILING_PROXY_TYPES,
  DEFAULT_FIXTURE_COLOR,
  type FixtureEmission,
  type FixtureType,
  ceilingElevationAt,
  clampPointToPolygon,
  geometricSize,
  dropOf,
  isHangingItem,
  localCeilingOver,
  isHeightAdjustable,
  isCurtain,
  isCeilingRecessGuest,
  isRecessGuest,
  maxRecess,
  nearestMountWall,
  placedItemRotationY,
  RECESS_MAX_CUTOUTS,
  recessOf,
  type RecessCutout,
  fixtureOn,
  wallMountPoint,
  wallsOf,
  effectiveProduct,
  itemDims,
  isCustomFurnitureItem,
} from '@keyif/scene-engine';
import { FloatingSelectionToolbar } from '../FloatingSelectionToolbar';
import { KitchenMemberToolbar } from '../KitchenMemberToolbar';
import { StorageOpenButton } from '../StorageOpenButton';
import { DeselectButton } from '../DeselectButton';
import { ToolbarButton } from '../ToolbarButton';
import { availableVariants, hasFamily } from '../variants';
import { type EditorProduct } from '../editor.api';
import { type CeilingItemLike, lowestCeilingOverItem } from '../lowestCeilingOverItem';
import { dimsOf, recessNoHostKey, surfaceGrabPlaneY, surfaceRepickAvailable, useEditorStore } from '../editor.store';
import { selectRecessCutouts, selectRecessPreview } from '../recessSelectors';
import { isTouchFirst } from '../../lib/device';
import { catalogueUrlForBrowser } from '../../lib/localCatalogueAssets';
import { CatalogueFallbackEvidence, useCatalogueModelEvidence, type CatalogueModelIdentity } from './catalogueModelDiagnostics';
import { ItemMeasurement } from './MeasurementOverlay';
import { chandelierShadow, requestLampShadowRefresh } from './lampShadows';
import { useLampGlowShown } from './lampGlowGate';
import { filterRecessRaycast } from './recessMaterials';
import { useRecessMasks } from './useRecessMasks';
import { setRecessRenderRefused } from './recessRenderIssues';
import { wallUnderRay } from './wallDrag';
import { ceilingDragTarget } from './ceilingDrag';
import { floorDragHit } from './floorDrag';
import { loadProxyTexture } from './proxyTexture';
import { MountSwitch } from './MountSwitch';
import { GroupToolbar } from '../GroupToolbar';
import { ExternalInfoButton } from '../external/ExternalInfoButton';
import { GuestToolbarButtons } from '../GuestToolbarButtons';
import { CurtainLayerChips } from './CurtainLayerChips';
import { BeamAngleControl } from './BeamAngleControl';
import { createSlideRig, type SlideRig } from './slidingProduct';
import { useOpenFraction, useOpenProgress } from './useOpenProgress';
import { applyCurtainPanels, openPanelBoxes } from './curtainPanels';
import { type SlideMode } from '@keyif/scene-engine';
export { ToolbarButton };
import { DropInput } from './DropInput';
import { trackPointer } from './handleDrag';
import {
  HANDLE_LENGTH,
  TOUCH_HANDLE_RADIUS,
  dropCm,
  dropForHandleY,
  handleOffsetY,
  touchProxySize,
  worldPerPixel,
} from './dropHandle';
import { applyEditorMaterial, isEditorMetal, setEditorMetalEnvIntensity } from './editorMaterial';
import { editorEnvironment } from './editorEnvironment';
import { applyCurtainLayer, cameraOnRoomSide, CURTAIN_GHOST_ALPHA, curtainLayerPlans, layerGhosted, yieldsTapToFront, type CurtainLayerPlan } from '../curtainLayerRender';
import { type GlassCandidate, isGlassMaterial } from './glassMaterial';
import {
  applyFixtureEmission,
  type FixturePart,
  type FixtureProxyShape,
  fixtureProxyShape,
  hasGlowMesh,
  prepareFixturePart,
  syncEmissiveTint,
} from './fixtureEmission';
import { applyItemFade, inspectedItemAlpha, itemFadeAlpha, shellFade } from './shellFade';
import { isRunLocked, itemWallOf, RUN_LOCKED, runFade, runLockNotice } from '../runs';
import { isMultiTouchGesture, onSecondFinger } from './touchGesture';
import { useRunMemberGesture } from './useRunMemberGesture';
import {
  DRAG_SLOP_PX,
  touchCancel,
  touchDown,
  touchMove,
  touchSecondFinger,
  touchUp,
  type TouchArbEffect,
  type TouchArbState,
} from './touchArbitration';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { ConfiguredItemMesh } from './ConfiguredItemMesh';
import { shelfGuestUnderRay } from './shelfGuestRay';
import { wallHasRoomFor } from '../wallSpans';

interface Props {
  item: PlacedItem;
  product: EditorProduct;
  selected: boolean;
  groupSelected?: boolean;
  blocked: boolean;
  warned: boolean;
  /** The item may be edited: toolbar, outline, measurements. Inspect mode keeps all of them. */
  editable: boolean;
  /**
   * INS-00 3.5a, the canvas gate: `editable && !inspect`, computed once in the Viewport. Only the canvas pointer paths
   * (hover, select, drag, the height handle) read it; the outline, measurements and toolbar stay on `editable`.
   * Absent means the same as `editable`.
   */
  interactive?: boolean;
  /** The fixture is switched on: its body glows (CV2-14b) and a flush ceiling fixture shows its light disc (S1-03b: every on fixture). */
  emitsLight?: boolean;
  /** `emissiveIntensity` while on (type/category glow x brightness) and the glow colour (CV2-14b). Primitives keep the memo. */
  glowStrength?: number;
  glowColor?: string;
  /** The brightness override 0..1: the flush light disc fades with it. */
  glowBrightness?: number;
}

/**
 * GLB when available (FR-DSN-02); bounding-box proxy while loading or when no asset (FR-DSN-14, NFR-REL-01); a
 * configured module's own carcass geometry (CV3-02 §9).
 */
export const PlacedItemMesh = memo(function PlacedItemMesh(listed: Props) {
  // CV3-02 §9: the configured size is applied here, not in the scene loop, so the loop passes the store's own product
  // object and this memo holds; the copy changes only with the product or the config object.
  const config = listed.item.config;
  const { fold, assetVersion } = listed.item;
  const product = useMemo(() => effectiveProduct({ config, fold, assetVersion }, listed.product), [config, fold, assetVersion, listed.product]);
  const props = { ...listed, product };
  const surfaceCandidate = useEditorStore(
    (s) => s.surfacePick?.hostIds.has(props.item.id) ?? false,
  );
  const activeSurfaceHost = useEditorStore((s) => s.surfacePick?.preview?.parentItemId === props.item.id);
  const room = useEditorStore((s) => s.room);
  // 03d review n5: a locked run member offers no height handle (its height is the run's, until 05a).
  const locked = useEditorStore((s) => isRunLocked(s.scene, props.item.id));
  const showMeasurements = useEditorStore((s) => s.measurements.dimensions || s.measurements.spacing);
  // CV3-05a3 §5.3: a run drag over a refused position shows the red outline (the module stays at its last valid place).
  const dragInvalid = useEditorStore((s) => s.runDrag?.id === props.item.id && s.runDrag.invalid);
  // S1-02 §3: presentation mode keeps the scene only: no hover outline, ring, marker or handle; the selection outline and the
  // size label follow its two switches (P4).
  const presenting = useEditorStore((s) => s.presenting);
  const presentOutline = useEditorStore((s) => !s.presenting || s.presentationOptions.outline);
  // A per-item selector, not a prop from the scene loop: only this item re-renders when hover moves.
  const hovered = useEditorStore((s) => !s.presenting && s.hoveredItemId === props.item.id);
  const outlineState = itemOutlineState({
    surfaceCandidate: !!surfaceCandidate,
    activeSurfaceHost,
    selected: props.selected,
    hovered,
    groupSelected: !!props.groupSelected,
    editable: props.editable,
  });
  const outline = presentOutline ? outlineState : null;
  const dragging = useEditorStore((s) => s.dragging);
  const [touch] = useState(isTouchFirst);
  // CV2-09b2: a recess participant (a positive-depth guest or a root with openings) renders the strict-current
  // primary model on touch and desktop alike, never `asset`/`assetVersions`; the cutout geometry is computed from it.
  const recess = useRecessRole(props.item);
  const [refusedUrl, setRefusedUrl] = useState<string | null>(null);
  // CV2-14b: null until the GLB is in; a model with its own "Glow" mesh already shows its light and gets no proxy.
  const [modelHasGlow, setModelHasGlow] = useState<boolean | null>(null);
  const emission = useMemo(
    () => ({
      on: props.emitsLight ?? false,
      color: props.glowColor ?? DEFAULT_FIXTURE_COLOR,
      strength: props.glowStrength ?? 0,
      brightness: props.glowBrightness ?? 1,
    }),
    [props.emitsLight, props.glowColor, props.glowStrength, props.glowBrightness],
  );
  const fixtureType = props.product.fixtureType;
  // S1-03b: the disc's shape exists for every flush ceiling fixture without a Glow mesh, on or off: the disc stays mounted and an off one
  // only stops drawing (`FixtureDisc`), so switching a lamp never adds or drops a shader program.
  const discShape = useMemo(
    () => (modelHasGlow === false && CEILING_PROXY_TYPES.has(fixtureType as FixtureType) ? fixtureProxyShape(geometricSize(props.product), fixtureType) : null),
    [modelHasGlow, fixtureType, props.product],
  );
  const brightness = emission.on ? (props.glowBrightness ?? 1) : 0;
  // CV2-21b: a curtain on a layered rail draws in layer order with its folds compressed; any other item has no plan.
  const layerPlan = useEditorStore((s) => curtainLayerPlans(s.scene, s.room, s.products).get(props.item.id) ?? null);
  // CV3-01b: a configured module has no model url (it is built from its carcass parts).
  const url = modelUrlOf(props.item, props.product, recess.participant);
  // CV2-15: a url change of the same product (a root becoming a recess participant swaps the 1024 derivative for the
  // primary) renders in the background; the deferred render suspends on the new url, so the committed model stays on
  // screen until it has loaded and a url change never shows the loading Proxy. A different product (replace, family
  // swap) is not deferred: the keyed boundary below remounts and shows the Proxy while the new model loads.
  const deferredUrl = useDeferredValue(url);
  const deferredProductId = useDeferredValue(props.product.id);
  const shownUrl = deferredProductId === props.product.id ? deferredUrl : url;
  useRecessRootPreload(props.item.id, props.product);
  // Refusal is keyed to the target url: a report from the still-shown previous model is ignored.
  const refuse = (refused: string) => {
    if (refused !== url) return;
    setRefusedUrl(refused);
    useEditorStore.setState({ placementNotice: 'editor.recess.renderUnsupported' });
  };
  const cutouts = recess.cutouts;
  const modelRefused = refusedUrl === url && cutouts.length > 0;
  const catalogueIdentity = { id: props.item.id, name: props.product.name, url: shownUrl ?? url ?? '' };
  return (
    <Draggable {...props} touch={touch} cutouts={cutouts}>
      {modelRefused && <RefusedMarker itemId={props.item.id} />}
      {props.item.config ? (
        <ConfiguredItemMesh
          item={props.item}
          cutouts={cutouts}
          fallback={<Proxy product={props.product} tone="placeholder" cutouts={cutouts} />}
        />
      ) : url && shownUrl && !modelRefused ? (
        <ModelErrorBoundary
          key={props.product.id}
          fallback={<><Proxy failed product={props.product} tone="placeholder" cutouts={cutouts} />
            <CatalogueFallbackEvidence identity={catalogueIdentity} state="error" /></>}
        >
          <Suspense
            fallback={<><Proxy product={props.product} tone="loading" cutouts={cutouts} />
              <CatalogueFallbackEvidence identity={catalogueIdentity} state="loading" /></>}
          >
            <Model
              url={shownUrl}
              catalogueIdentity={catalogueIdentity}
              variantValue={variantColour(props)}
              fixture={fixtureType !== 'NONE'}
              chandelier={fixtureType === 'CHANDELIER'}
              emission={emission}
              onGlowModel={setModelHasGlow}
              touch={touch}
              cutouts={cutouts}
              onUnsupported={refuse}
              {...(layerPlan ? { layerRender: { renderOrder: layerPlan.renderOrder, foldScale: layerPlan.foldScale, open: layerPlan.open } } : {})}
            />
          </Suspense>
        </ModelErrorBoundary>
      ) : (
        <><Proxy product={props.product} tone="placeholder" cutouts={cutouts} />
          <CatalogueFallbackEvidence identity={catalogueIdentity} state={modelRefused ? 'error' : 'unavailable'} /></>
      )}
      {discShape && <FixtureDisc shape={discShape} color={emission.color} brightness={brightness} />}
      {!presenting && (props.selected || props.blocked || props.warned || dragInvalid) && (
        <SelectionRing product={props.product} blocked={props.blocked || dragInvalid} warned={props.warned} />
      )}
      {outline && <ItemOutline size={geometricSize(props.product)} selected={outline.selected} variant={outline.variant} />}
      {(showMeasurements || presenting) && props.editable && (
        <ItemMeasurement
          item={props.item}
          product={props.product}
          selected={props.selected}
          hovered={hovered}
        />
      )}
      {props.item.anchor === 'CEILING' && room && (
        <SuspensionRod
          item={props.item}
          product={props.product}
          localCeiling={localCeilingOver(room, props.item, geometricSize(props.product))}
          ceilingHeight={rodCeiling(room, props.item)}
        />
      )}
      {!presenting && props.item.anchor === 'CEILING' && props.selected && dragging && (
        <FloorTargetMarker itemY={props.item.position.y} />
      )}
      {!presenting &&
        props.selected &&
        (props.interactive ?? props.editable) &&
        room &&
        !locked &&
        (props.item.anchor === 'WALL' || props.item.anchor === 'CEILING') &&
        isHeightAdjustable({ ...props.product, anchor: props.item.anchor }) && (
          <VerticalHeightHandle item={props.item} product={props.product} />
        )}
    </Draggable>
  );
});

const NO_CUTOUTS: readonly RecessCutout[] = [];

/**
 * CV2-15: while a recess guest is being placed, a candidate host of that pick starts downloading its strict-current
 * primary model, which it renders as soon as a preview opening reaches it (its `asset` may be the 1024 derivative).
 */
function useRecessRootPreload(itemId: string, product: EditorProduct) {
  const pickingRecessGuest = useEditorStore(
    (s) =>
      s.surfacePick !== null &&
      s.surfacePick.hostIds.has(itemId) &&
      isRecessGuest(dimsOf(s.products).get(s.surfacePick.guest.productId)),
  );
  const primary = product.acceptsRecessed ? (product.currentValidatedAsset?.glbUrl ?? null) : null;
  useEffect(() => {
    if (pickingRecessGuest && primary) useGLTF.preload(catalogueUrlForBrowser(primary));
  }, [pickingRecessGuest, primary]);
}

/**
 * CV2-09b2: the openings this item must show and whether it takes part in recess geometry. Everything comes from the
 * 09b1 selectors: the stored scene's `recessCutoutsByHost` entry (cutouts exactly as returned, in the engine's order)
 * plus the derived preview opening on the active host. While the gate is off the feed is empty and no item takes part.
 */
function useRecessRole(item: PlacedItem): { participant: boolean; cutouts: readonly RecessCutout[] } {
  const entry = useEditorStore((s) => selectRecessCutouts(s).get(item.id));
  const preview = useEditorStore((s) => {
    const active = selectRecessPreview(s);
    return active && active.hostId === item.id ? active.cutout : null;
  });
  const guest = useEditorStore(
    (s) => item.anchor === 'SURFACE' && isRecessGuest(itemDims(item, dimsOf(s.products))),
  );
  const cutouts = useMemo(() => {
    const saved = entry?.cutouts ?? NO_CUTOUTS;
    // The engine refuses a preview that would make a fifth opening, so this only guards the fixed uniform arrays.
    return preview && saved.length < RECESS_MAX_CUTOUTS ? [...saved, preview] : saved;
  }, [entry, preview]);
  return { participant: guest || entry !== undefined || preview !== null, cutouts };
}

/** Marks a host that is shown as a placeholder (see recessRenderIssues.ts) for as long as it is mounted. */
function RefusedMarker({ itemId }: { itemId: string }) {
  useEffect(() => {
    setRecessRenderRefused(itemId, true);
    return () => setRecessRenderRefused(itemId, false);
  }, [itemId]);
  return null;
}

export function SelectedItemToolbar() {
  const selectedId = useEditorStore((s) => s.selectedId);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const item = scene?.items.find((candidate) => candidate.id === selectedId);
  const product = item && effectiveProduct(item, products[item.productId]);
  const runEditing = useEditorStore((s) => s.customFurnitureEnabled && !s.readOnly);
  const kitchenModule = useEditorStore((s) => s.kitchenModule);
  // CV3-05a3: a run member gets the kitchen toolbar while run editing is on, also beside the non-modal kitchen sheet.
  const member = !!item && item.runId !== undefined && item.slot === undefined && runEditing;
  const visible = useEditorStore(selectionToolbarVisible);
  const memberVisible = useEditorStore((s) => selectionToolbarVisible({ ...s, sheet: s.sheet === 'kitchen' ? null : s.sheet }));
  const phone = useMediaQuery('(max-width: 767px)');
  const wardrobeEditorOpen = useEditorStore((s) => s.sheet === 'kitchen' && !!s.storageTool?.runId);
  const wardrobeEditorOnPhone = phone && wardrobeEditorOpen;
  if (!item || !product || kitchenModule) return null;
  // 09m3 review: on a phone the wardrobe editor takes the screen up to a strip of about 70 px, which holds only the top buttons; the member's floating toolbar
  // had no free place left and sat on them. The editor has the same things (bölüm strip, "Kapakları aç", Ölçüler) and "Bitti" brings the toolbar back.
  if (member) return memberVisible && !wardrobeEditorOnPhone ? <KitchenMemberToolbar key={item.id} item={item} /> : null;
  // MOD-3 §3.2: a group member selects its whole group, which has its own toolbar.
  if (item.compositionId !== undefined && visible) return <GroupToolbar key={item.id} item={item} />;
  return visible ? <SelectionToolbar key={item.id} item={item} product={product} /> : null;
}

/** Task 58-A: the copy whose toolbar should focus its Duplicate button once it mounts (set by a toolbar duplicate). */
let focusDuplicateFor: string | null = null;

function SelectionToolbar({ item, product }: Pick<Props, 'item' | 'product'>) {
  const { t } = useTranslation();
  const rotateItem = useEditorStore((s) => s.rotateItem);
  const openSheet = useEditorStore((s) => s.openSheet);
  const startReplace = useEditorStore((s) => s.startReplace);
  const removeItem = useEditorStore((s) => s.requestRemoveItem);
  const duplicateItem = useEditorStore((s) => s.duplicateItem);
  const duplicateButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusDuplicateFor !== item.id) return;
    focusDuplicateFor = null;
    duplicateButton.current?.focus();
  }, [item.id]);
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  // A recessed guest is offered another surface only while some root has a placeable spot (CV2-09b1).
  const dragging = useEditorStore((s) => s.dragging);
  const repickAvailable = useMemo(
    () =>
      dragging || item.anchor !== 'SURFACE' || !room || !scene || surfaceRepickAvailable({ room, scene, products }, item),
    [dragging, item, room, scene, products],
  );
  const isFixture = product.fixtureType !== 'NONE';
  // CV3-03c review m1: a run member or its slot guest keeps only what 05a does not own (variant, light, delete).
  const locked = isRunLocked(scene, item.id);
  // CV3-05a m16: with run editing on, a member points to the Mutfak tool; the flag-off text stays delete-only.
  const lockNotice = useEditorStore((s) => runLockNotice(s.scene, item.id, s.runEditingEnabled()));
  // MOD-3 §3.2: a modular group member keeps only what its group allows (turn, variant = its finishes, delete); a duplicate,
  // a replacement and the mount switch are "Grubu yapılandır" (the store refuses them too; the group toolbar is the UI's).
  const member = item.compositionId !== undefined;
  const lightOn = scene ? fixtureOn(scene, item) : true;
  // S1-03b: on or off (no lamp is a light object in the live view, so "casts light" and "glow only" are one state).
  const lightState: 'on' | 'off' = lightOn ? 'on' : 'off';

  return (
    <FloatingSelectionToolbar label={t('editor.itemToolbar')}>
      {item.anchor !== 'WALL' && !locked && (
        <>
          <ToolbarButton
            label={t('editor.rotateLeft')}
            onClick={() => rotateItem(item.id, -Math.PI / 12)}
          >
            <RotateCcw className="size-4" />
          </ToolbarButton>
          <ToolbarButton
            label={t('editor.rotateRight')}
            onClick={() => rotateItem(item.id, Math.PI / 12)}
          >
            <RotateCw className="size-4" />
          </ToolbarButton>
          <RotationAngleInput item={item} />
        </>
      )}
      {(item.anchor === 'WALL' || item.anchor === 'CEILING') && !locked &&
        isHeightAdjustable({ ...product, anchor: item.anchor }) &&
        (isHangingItem(item, product) ? (
          // Task 61-D: a chandelier/pendant edits its drop below the ceiling, not its height from the floor.
          <DropInput item={item} product={product} />
        ) : (
          <HeightInput item={item} product={product} />
        ))}
      {(availableVariants(product).length > 0 || (!locked && hasFamily(product))) && (
        <ToolbarButton label={t('editor.variant')} onClick={() => openSheet('variant')}>
          <Palette className="size-4" />
        </ToolbarButton>
      )}
      {isFixture && (
        <ToolbarButton
          label={`${t('editor.toggleLight')}: ${t(`editor.lightState.${lightState}`)}`}
          pressed={lightOn}
          onClick={() => setFixtureLight(item.id, { on: !lightOn })}
        >
          {/* One glyph per state: filled amber bulb (on), crossed bulb (off). */}
          <span className="flex" data-light-state={lightState}>
            {lightState === 'on' ? (
              <Lightbulb className="size-4 text-amber-500" fill="currentColor" />
            ) : (
              <LightbulbOff className="size-4" />
            )}
          </span>
        </ToolbarButton>
      )}
      {/* CV2-21c: the layer chips of a curtain on a layered rail (flag on). */}
      {isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug }) && <CurtainLayerChips item={item} />}
      {product.fixtureType === 'SPOT' && <BeamAngleControl item={item} scene={scene} />}
      {/* CV2-04g §4: a recessed ceiling spot's depth is a product property, so its per-item field is hidden. */}
      {product.fixtureType === 'SPOT' &&
        maxRecess({ ...product, anchor: item.anchor }) > 0 &&
        !isCeilingRecessGuest(itemDims(item, dimsOf(products))) && (
        <SpotRecessInput item={item} product={product} scene={scene} />
      )}
      {/* At the end, so it stays put when the rotate controls hide on the wall (U3). */}
      {!locked && !member && <MountSwitch item={item} product={product} />}
      {item.anchor === 'SURFACE' && (
        <ToolbarButton
          large
          label={t('editor.surface.repick')}
          unavailable={repickAvailable || !scene ? undefined : t(recessNoHostKey(scene, products, item))}
          onClick={() =>
            repickAvailable || !scene
              ? useEditorStore.getState().startSurfacePick(item)
              : useEditorStore.setState({ placementNotice: recessNoHostKey(scene, products, item) })
          }
        >
          <MoveUpRight className="size-4" aria-hidden />
        </ToolbarButton>
      )}
      <ToolbarButton
        ref={duplicateButton}
        label={t('editor.duplicate')}
        // Merge with CV3: a run member or slot guest, or a configured module, is not duplicated (`duplicateItem` refuses it).
        unavailable={
          locked ? t(RUN_LOCKED) : member ? t('editor.modular.configureGroup') : isCustomFurnitureItem(item) ? t('editor.customFurniture.swapRefused') : undefined
        }
        onClick={() => {
          const result = duplicateItem(item.id);
          // The toolbar remounts for the selected copy; keep keyboard focus on its Duplicate button.
          if (result.ok) focusDuplicateFor = result.value;
        }}
      >
        <Copy className="size-4" aria-hidden />
      </ToolbarButton>
      <ToolbarButton
        label={t('editor.replace')}
        unavailable={locked ? t(lockNotice ?? RUN_LOCKED) : member ? t('editor.modular.configureGroup') : undefined}
        onClick={() => (locked ? useEditorStore.setState({ placementNotice: lockNotice ?? RUN_LOCKED }) : startReplace(item.id))}
      >
        <Repeat2 className="size-4" />
      </ToolbarButton>
      {/* CV3-09 §7.4: the open/close toggle is available wherever a selection toolbar is (a locked storage member included; it renders only for items with motion groups). */}
      <StorageOpenButton itemId={item.id} />
      <ToolbarButton label={t('editor.delete')} onClick={() => removeItem(item.id)} danger>
        <Trash2 className="size-4" />
      </ToolbarButton>
      <ExternalInfoButton product={product} />
      {/* Task 66-A: "Üzerindekiler" on a host, "Taşıyıcı" on a guest. */}
      <GuestToolbarButtons item={item} product={product} locked={locked} />
      {/* Owner (test 58.2): the same X ("Seçimi bırak") as on the door/wall/floor toolbar. */}
      <DeselectButton cornerOnPhone />
    </FloatingSelectionToolbar>
  );
}

function RotationAngleInput({ item }: { item: PlacedItem }) {
  const { t } = useTranslation();
  const setRotation = useEditorStore((s) => s.setRotation);
  const [draft, setDraft] = useState(() => displayDegrees(item.rotationY));
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);

  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(displayDegrees(item.rotationY));
  }, [item.rotationY]);

  const commit = () => {
    const current = useEditorStore.getState().scene?.items.find((i) => i.id === item.id);
    if (!current) return;
    if (!edited.current) {
      setDraft(displayDegrees(current.rotationY));
      return;
    }
    edited.current = false;
    const raw = draft.trim();
    const degrees = raw ? Number(raw.replace(',', '.')) : NaN;
    if (!Number.isFinite(degrees)) {
      setDraft(displayDegrees(current.rotationY));
      return;
    }
    const normalized = ((degrees % 360) + 360) % 360;
    const currentDegrees = ((((current.rotationY * 180) / Math.PI) % 360) + 360) % 360;
    if (Math.abs(normalized - currentDegrees) > 1e-9)
      setRotation(item.id, (normalized * Math.PI) / 180);
    setDraft(displayDegrees((normalized * Math.PI) / 180));
  };

  return (
    <div className="flex h-8 items-center rounded-md border border-ink-200 px-2 text-ink-700">
      <input
        ref={input}
        type="number"
        inputMode="decimal"
        step="any"
        aria-label={t('editor.rotationAngle')}
        title={t('editor.rotationAngle')}
        value={draft}
        onChange={(event) => {
          edited.current = true;
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            edited.current = false;
            setDraft(
              displayDegrees(
                useEditorStore.getState().scene?.items.find((i) => i.id === item.id)?.rotationY ??
                  item.rotationY,
              ),
            );
            event.currentTarget.blur();
          }
        }}
        className="w-11 pointer-coarse:w-16 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        °
      </span>
    </div>
  );
}

/** The suspension rod reaches the ceiling above the item's CENTRE; the height limit uses the footprint (see maxHeightUnder). */
export function rodCeiling(room: RoomDocument, item: PlacedItem): number {
  return ceilingElevationAt(room, item.position.x, item.position.z);
}

/** The highest base an item may have: under the lowest ceiling over its footprint (LV-5e). */
export function maxHeightUnder(room: RoomDocument, item: CeilingItemLike, size: { width: number; depth: number; height: number }): number {
  return Math.max(0, lowestCeilingOverItem(room, item, size) - size.height);
}

function HeightInput({ item, product }: { item: PlacedItem; product: EditorProduct }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const setItemHeight = useEditorStore((s) => s.setItemHeight);
  const [draft, setDraft] = useState(() => displayCentimetres(item.position.y));
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  const size = geometricSize(product);
  const { x, z } = item.position;
  const { rotationY, anchor, wallIndex } = item;
  const { width, depth, height } = size;
  // Keyed on what the footprint minimum depends on, so a drag elsewhere does not recompute it.
  const maxCm = useMemo(
    () =>
      room
        ? maxHeightUnder(room, { anchor, rotationY, wallIndex, position: { x, z } }, { width, depth, height }) * 100
        : 0,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [x, z, rotationY, anchor, wallIndex, width, depth, height, room?.floorPolygon, room?.ceilingAreas, room?.ceilingFrame, room?.ceilingHeight],
  );

  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(displayCentimetres(item.position.y));
  }, [item.position.y]);

  const commit = () => {
    const current = useEditorStore.getState().scene?.items.find((i) => i.id === item.id);
    if (!current) return;
    if (edited.current) {
      edited.current = false;
      const raw = draft.trim();
      const centimetres = raw ? Number(raw.replace(',', '.')) : NaN;
      if (Number.isFinite(centimetres)) setItemHeight(item.id, centimetres / 100);
    }
    const settled = useEditorStore.getState().scene?.items.find((i) => i.id === item.id);
    setDraft(displayCentimetres(settled?.position.y ?? current.position.y));
  };

  return (
    <div className="flex h-8 items-center rounded-md border border-ink-200 px-2 text-ink-700 focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-500/40">
      <input
        ref={input}
        type="number"
        inputMode="decimal"
        step="any"
        min={0}
        max={maxCm}
        aria-label={t('editor.heightFromFloor')}
        title={t('editor.heightFromFloor')}
        value={draft}
        onChange={(event) => {
          edited.current = true;
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            edited.current = false;
            setDraft(
              displayCentimetres(
                useEditorStore.getState().scene?.items.find((i) => i.id === item.id)?.position.y ??
                  item.position.y,
              ),
            );
            event.currentTarget.blur();
          }
        }}
        className="w-12 pointer-coarse:w-16 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        cm
      </span>
    </div>
  );
}

/**
 * 54-B: how far a spot sinks into the ceiling slab, in cm (0 = flush below the ceiling). Same
 * commit-on-blur/Enter behaviour as the angle field beside it.
 */
function SpotRecessInput({
  item,
  product,
  scene,
}: {
  item: PlacedItem;
  product: EditorProduct;
  scene: SceneDocument | null;
}) {
  const { t } = useTranslation();
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const subject = { ...product, anchor: item.anchor };
  const stored = scene ? recessOf(scene, item.id, subject) : 0;
  const shown = displayCentimetres(stored);
  const [draft, setDraft] = useState(shown);
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);

  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(shown);
  }, [shown]);

  const commit = () => {
    if (!edited.current) {
      setDraft(shown);
      return;
    }
    edited.current = false;
    const raw = draft.trim();
    const centimetres = raw ? Number(raw.replace(',', '.')) : 0;
    if (Number.isFinite(centimetres)) setFixtureLight(item.id, { recess: centimetres / 100 });
    setDraft(shown);
  };

  return (
    <div className="flex h-8 items-center rounded-md border border-ink-200 px-2 text-ink-700">
      <input
        ref={input}
        type="number"
        inputMode="decimal"
        step="any"
        min={0}
        max={Math.round(maxRecess(subject) * 100)}
        aria-label={t('editor.spotRecess')}
        title={t('editor.spotRecess')}
        value={draft}
        onChange={(event) => {
          edited.current = true;
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            edited.current = false;
            setDraft(shown);
            event.currentTarget.blur();
          }
        }}
        className="w-10 pointer-coarse:w-16 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        cm
      </span>
    </div>
  );
}

function displayCentimetres(metres: number): string {
  return String(Math.round(metres * 10000) / 100);
}

function displayDegrees(radians: number): string {
  const degrees = ((((radians * 180) / Math.PI) % 360) + 360) % 360;
  return String((Math.round(degrees * 100) / 100) % 360);
}

/**
 * CV2-14b: the visible diffuser of a switched-on flush ceiling fixture (the disc under a flush mount). Unlit, faded by the brightness
 * override, not part of the model clone, never pickable and never in a shadow pass. Models with a "Glow" mesh get none.
 * S1-03b: mounted on and off; off (brightness 0) it writes no colour, so its program exists either way and a lamp switch never compiles
 * one; the off disc is also left out of the Render view (`glow-halo`, as before 03b when it was unmounted). It never writes depth, on or
 * off (review M1): `applyItemFade` caches a material's depthWrite and writes it back on every faded frame, so a switch-dependent depth
 * write would come back on an off disc after a ceiling fade and punch an invisible hole. Without a depth write it is drawn after the
 * opaque objects (`renderOrder` 1), in front of its own fixture's base (4 mm below it). Unchanged strength: unlit and not tone mapped, a
 * full-brightness disc is already near white over the display base.
 */
const ON_DISC_TAG = GATED_GLOW_TAG;
const OFF_DISC_TAG = renderExclude('glow-halo').userData;
function FixtureDisc({ shape, color, brightness }: { shape: FixtureProxyShape; color: string; brightness: number }) {
  // Only the discs subscribe to the view gate. Placement keeps them mounted with colour writes off.
  const shown = useLampGlowShown();
  const tinted = useMemo(() => new Color(color).multiplyScalar(brightness), [color, brightness]);
  // S7-07d: the render tag follows on/off (Render and the bake keep the flush emitter, and the disc keeps its place in the item-mesh
  // index), the colour write follows the switch and the current inspection view.
  const on = brightness > 0;
  const drawn = on && shown;
  return (
    <mesh
      name="fixture-disc"
      position={[0, shape.offsetY, 0]}
      rotation={[Math.PI / 2, 0, 0]}
      raycast={() => null}
      castShadow={false}
      receiveShadow={false}
      renderOrder={1}
      userData={on ? ON_DISC_TAG : OFF_DISC_TAG}
    >
      {shape.kind === 'rect' ? <planeGeometry args={[shape.width, shape.depth]} /> : <circleGeometry args={[shape.radius, 32]} />}
      <meshBasicMaterial color={tinted} toneMapped={false} colorWrite={drawn} depthWrite={false} />
    </mesh>
  );
}

function variantColour(p: Props): string | null {
  const v = p.product.variants.find((v) => v.id === p.item.variantId);
  return v && v.type === 'COLOUR' && /^#([0-9a-f]{3}){1,2}$/i.test(v.value) ? v.value : null;
}

/** Task 57-B: a loaded model's glass, as `Model`'s `onGlass` reports it. */
export interface ModelGlass {
  /** Union bounds (x, y) of the glass meshes in the model's parent frame, or null without glass. */
  bounds: { minX: number; maxX: number; minY: number; maxY: number } | null;
  /**
   * CV2-16g1b-1b-render: how far (m) a sliding IN_FRAME model's `Slide_*` parts move when open, only for such a model that has glass (a sürme: its
   * fixed pane stays glazed and the strip the moving pane leaves is clear). The daylight scale reads it (`openGlazedShare`).
   */
  slideTravel?: number;
}

function modelGlass(root: Object3D, glassMeshes: readonly Object3D[]): ModelGlass {
  if (!glassMeshes.length) return { bounds: null };
  // Detached from the scene graph here, so the root's world matrix is its own transform in its parent.
  root.updateMatrixWorld(true);
  const box = new Box3();
  for (const mesh of glassMeshes) box.expandByObject(mesh);
  if (box.isEmpty()) return { bounds: null };
  return { bounds: { minX: box.min.x, maxX: box.max.x, minY: box.min.y, maxY: box.max.y } };
}

export function Model({
  url,
  catalogueIdentity,
  variantValue,
  fixture,
  chandelier = false,
  emission,
  onGlowModel,
  touch,
  cutouts,
  onUnsupported,
  castShadows = true,
  onGlass,
  slide,
  layerRender,
}: {
  url: string;
  catalogueIdentity?: CatalogueModelIdentity;
  variantValue: string | null;
  /** A light-giving product (`fixtureType` not NONE): its materials are prepared for the glow. */
  fixture: boolean;
  chandelier?: boolean;
  emission: FixtureEmission;
  /** Reports whether the loaded model carries its own "Glow" mesh (null again once it unloads). */
  onGlowModel?: (hasGlow: boolean | null) => void;
  touch: boolean;
  cutouts: readonly RecessCutout[];
  /** A host material the opening cannot be cut into: the caller shows its proxy instead of an uncut model. */
  onUnsupported?: (url: string) => void;
  /**
   * Task 57-B: false makes no mesh of the model cast a shadow (a fitted door/window product, whose sun shadow comes from
   * a frame stand-in instead). Glass meshes (`isGlassMaterial`) never cast one either way.
   */
  castShadows?: boolean;
  /**
   * Task 57-B: reports the loaded model's glass: the union x/y bounds of its glass meshes in the frame the model is
   * placed in (null bounds without glass), and null again once it unloads.
   */
  onGlass?: (glass: ModelGlass | null) => void;
  /**
   * CV2-16g1b-1b-render: a sliding door product's moving parts. The `Slide_*` nodes of the model move `travel` along -x when `open` (a 300 ms
   * `useOpenProgress` animation); without such nodes SURFACE and POCKET move the whole model and IN_FRAME stays closed. Absent for every other model,
   * which then renders exactly as before.
   */
  slide?: { mode: SlideMode; travel: number; open: boolean };
  /**
   * CV2-21b: a curtain on a layered rail: the render order of every child mesh (the back layer first) and the render-only fold scale on the
   * model's local z. Absent for every other model, which renders exactly as before.
   */
  layerRender?: Pick<CurtainLayerPlan, 'renderOrder' | 'foldScale' | 'open'>;
}) {
  const gltf = useGLTF(catalogueUrlForBrowser(url));
  const { gl } = useThree();
  // CV2-21d: only a curtain with a render plan (on a layered rail) is ever split; every other model is untouched.
  const openable = layerRender !== undefined;
  const slideMode = slide?.mode;
  const slideTravel = slide?.travel;
  // Clone per instance so the same product placed twice never shares mutable tint materials.
  const model = useMemo(() => {
    const cloned = gltf.scene.clone(true);
    const slotGeometry = fixture ? splitFixtureSlots(cloned) : [];
    if (fixture && chandelier) slotGeometry.push(...inferChandelierCups(cloned));
    // CV2-21d: a curtain on a layered rail can open: its two panels (split once per URL) or, failing that, the whole pair get a rig. Done
    // before the per-instance materials are cloned below, so each half owns its clone.
    const panelRig = openable ? applyCurtainPanels(cloned, gltf.scene) : null;
    // R3F raycasts every child of a draggable group on each pointer move. On touch, the
    // bounding box below handles picking without testing every triangle in every model.
    if (touch) cloned.raycast = () => false;
    const tints: { material: { color: Color }; original: Color }[] = [];
    const parts: FixturePart[] = [];
    const glowModel = hasGlowMesh(cloned);
    let modelHasGlow = fixture && glowModel;
    // The legacy map glow is only safe for a single, unlabelled non-chandelier product.
    let modelSlots = 0;
    if (fixture) cloned.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        modelSlots++;
        if (mesh.userData?.inferredOpal || luminairePart(mesh.name, m) === 'emitter') modelHasGlow = true;
      }
    });
    const singleChandelier = chandelier && modelSlots === 1;
    // Only these are the instance's own: the cached GLTF's materials are never hooked or disposed (a material without
    // `clone` stays shared and makes the host unsupported for recess).
    const owned: Material[] = [];
    let shared = 0;
    const glassMeshes: Object3D[] = [];
    const metals: MeshStandardMaterial[] = [];
    // The metals' environment is built by the first metal of the first model and cached per renderer; without a usable renderer a metal falls back.
    let environment: Texture | null | undefined;
    const metalEnvironment = () => {
      if (environment === undefined) {
        try {
          environment = editorEnvironment(gl);
        } catch {
          environment = null;
        }
      }
      return environment;
    };
    cloned.traverse((o) => {
      const mesh = o as unknown as {
        isMesh?: boolean;
        name?: string;
        material?: ({ clone?: () => unknown; color?: Color } & Record<string, unknown>) | Array<{ clone?: () => unknown; color?: Color }>;
        castShadow?: boolean;
        receiveShadow?: boolean;
      };
      if (mesh.isMesh) {
        // Task 57-B: glass lets the sun through, so it casts no shadow.
        const glass = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).some((material) =>
          isGlassMaterial(material as GlassCandidate | undefined, mesh.name),
        );
        if (glass) glassMeshes.push(o);
        const slots = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const inferred = o.userData?.inferredOpal === true;
        const emitting = fixture && (inferred || slots.every((m) => luminairePart(mesh.name ?? '', m, singleChandelier) !== 'housing'));
        const shadowless = (fixture ? emitting : glass) || !castShadows;
        // S7-07d D4: set once here; a lamp switch or the bake gate never changes it (a lamp casts like any model, on or off).
        mesh.castShadow = !shadowless;
        mesh.receiveShadow = true;
        if (chandelier && mesh.castShadow && o instanceof Mesh) {
          const distance = chandelierShadow(o);
          if (distance) owned.push(distance);
        }
        // A mesh literally named "Glow" (SPOT/LED_STRIP GLBs generated for task 11) is this
        // fixture's own light-emitting part: dim it to dark when the fixture is switched off,
        // instead of treating it like an ordinary tintable surface.
        const isGlow = mesh.name === 'Glow';
        const source = mesh.material;
        const clone = (material: { clone?: () => unknown; color?: Color }) => {
          const next = material.clone?.() as
            | ({ color?: Color } & Record<string, unknown>)
            | undefined;
          // Three's Material.clone does not guarantee compile hooks: carry the source's own over (CV2-09b2, C20).
          if (next)
            for (const hook of ['onBeforeCompile', 'customProgramCacheKey'] as const)
              if (Object.prototype.hasOwnProperty.call(material, hook))
                next[hook] = (material as unknown as Record<string, unknown>)[hook];
          if (next instanceof MeshStandardMaterial && isEditorMetal(next)) {
            const metalEnv = metalEnvironment();
            applyEditorMaterial(next, metalEnv);
            if (metalEnv) metals.push(next);
          }
          if (next) owned.push(next as unknown as Material);
          else shared++;
          if (!isGlow && next?.color) tints.push({ material: next as { color: Color }, original: next.color.clone() });
          if (fixture || isGlow) {
            const role = inferred ? 'emitter' : luminairePart(mesh.name ?? '', material, singleChandelier);
            if (fixture && next) recordLuminairePart(next as unknown as Material, role, inferred || o.userData?.inferredHousing === true);
            const legacy = !chandelier && !modelHasGlow && modelSlots === 1 && !mesh.name &&
              !((material as Material).name) && !isEditorMetal(material as MeshStandardMaterial);
            const masked = fixture && next && hasHousingMask(next as unknown as Material);
            if (role === 'emitter' || legacy || masked) {
              const part = prepareFixturePart(mesh as { castShadow: boolean }, next, {
                isGlow: isGlow || (role === 'emitter' && !(next as MeshStandardMaterial | undefined)?.emissiveMap &&
                  !(next as MeshStandardMaterial | undefined)?.emissive?.getHex()),
                modelHasGlow: false,
              });
              parts.push({ ...part, diffuser: !isGlow && part.diffuser, shadowless });
            }
          }
          return next ?? material;
        };
        if (Array.isArray(source)) (mesh as unknown as { material: unknown }).material = source.map(clone);
        else if (source) (mesh as unknown as { material: unknown }).material = clone(source);
      }
    });
    const rig = slideMode && slideTravel !== undefined ? createSlideRig(cloned, slideMode, slideTravel) : null;
    const glass = modelGlass(cloned, glassMeshes);
    // A sürme keeps its fixed glazed pane when open and clears a strip as wide as the travel (IN_FRAME with moving nodes only; a barn or pocket door clears the hole).
    if (rig && slideMode === 'IN_FRAME' && rig.nodes.length > 0 && glass.bounds && slideTravel !== undefined) glass.slideTravel = slideTravel;
    return { scene: cloned, tints, owned, slotGeometry, shared, parts, metals, hasGlow: modelHasGlow, glass, rig, panelRig };
  }, [gltf.scene, gl, fixture, chandelier, touch, castShadows, slideMode, slideTravel, openable]);
  // OC-03: a metal's reflection follows the day/night base light. Only a uniform changes: no re-clone, no recompile.
  const exteriorMode = useExteriorMode();
  useLayoutEffect(() => {
    setEditorMetalEnvIntensity(model.metals, exteriorMode);
  }, [model, exteriorMode]);
  const emissionRef = useRef(emission);
  // Declared before the tint effect: a fresh clone's emissive colour is built from its final tint with the current light colour.
  useLayoutEffect(() => {
    emissionRef.current = emission;
  }, [emission]);
  const transition = useRef<{ from: Color[]; to: Color[]; startedAt: number | null } | null>(null);
  const initialized = useRef<typeof model.scene | null>(null);
  // Loaded (or re-cloned) geometry changes what a static lamp shadow map should show.
  useEffect(() => {
    requestLampShadowRefresh();
  }, [model.scene]);
  useCatalogueModelEvidence(catalogueIdentity, model.scene, gltf.scene);
  // The per-instance clones are owned: release them with the instance (shared textures/geometry stay untouched).
  useEffect(() => () => {
    model.owned.forEach((material) => material.dispose());
    model.slotGeometry.forEach((geometry) => geometry.dispose());
  }, [model]);
  useRecessMasks(model.scene, cutouts, {
    onUnsupported: onUnsupported && (() => onUnsupported(url)),
    blocked: model.shared > 0,
  });

  useEffect(() => {
    onGlowModel?.(fixture ? model.hasGlow : null);
    return () => onGlowModel?.(null);
  }, [model, fixture, onGlowModel]);

  useEffect(() => {
    onGlass?.(model.glass);
    return () => onGlass?.(null);
  }, [model, onGlass]);

  useLayoutEffect(() => {
    const target = model.tints.map(({ original }) => (variantValue ? new Color(variantValue) : original.clone()));
    const immediate =
      initialized.current !== model.scene ||
      (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    initialized.current = model.scene;
    if (immediate) {
      model.tints.forEach(({ material }, index) => material.color.copy(target[index]!));
      syncEmissiveTint(model.parts, emissionRef.current);
      transition.current = null;
      return;
    }
    transition.current = {
      from: model.tints.map(({ material }) => material.color.clone()),
      to: target,
      startedAt: null,
    };
  }, [model, variantValue]);

  // Only LampGlow subscribes to the view change, leaving all non-light models alone.

  // CV2-21d: the layer's open fraction eases the panels (or the whole pair, fallback C) toward their stack sides.
  const panelApply = useCallback((fraction: number) => model.panelRig?.set(fraction), [model]);
  // The panels moved: the static shadow maps are redrawn once when the ease settles (a curtain that casts none never asks).
  const panelsSettled = useCallback(() => {
    if (castShadows) requestLampShadowRefresh();
  }, [castShadows]);
  useOpenFraction(layerRender?.open ?? 0, panelApply, panelsSettled);
  // CV2-21b: applied to this instance's own clone only (never the cached GLTF); undone when the curtain leaves a layered rail.
  const layerOrder = layerRender?.renderOrder;
  const layerScale = layerRender?.foldScale;
  const layered = useRef(false);
  useLayoutEffect(() => {
    if (layerOrder === undefined || layerScale === undefined) {
      if (!layered.current) return;
      layered.current = false;
      applyCurtainLayer(model.scene, 0, 1);
      return;
    }
    layered.current = true;
    applyCurtainLayer(model.scene, layerOrder, layerScale);
  }, [model, layerOrder, layerScale]);

  useFrame(() => {
    const active = transition.current;
    if (!active) return;
    if (active.startedAt === null) active.startedAt = performance.now();
    const progress = Math.min(1, (performance.now() - active.startedAt) / 300);
    for (let index = 0; index < model.tints.length; index++)
      model.tints[index]!.material.color.copy(active.from[index]!).lerp(active.to[index]!, progress);
    syncEmissiveTint(model.parts, emissionRef.current);
    if (progress === 1) transition.current = null;
  });
  const lampGlow = model.parts.length > 0 ? <LampGlow parts={model.parts} emission={emission} /> : null;
  if (slide && model.rig) return (
    <>
      <primitive object={model.scene} />
      <SlideMover rig={model.rig} open={slide.open} />
      {lampGlow}
    </>
  );
  return (
    <>
      <primitive object={model.scene} />
      {lampGlow}
    </>
  );
}

/**
 * S7-07d (review 2): a lamp model's glow (on/off, light colour) behind the lamp-glow gate. The only `Model` part that reads the gate, and
 * mounted only for a model with lamp parts. Its layout effect runs before `Model`'s own (child first); `Model`'s tint effect then re-syncs
 * the emissive tint from the final colour (`syncEmissiveTint`). No re-clone, no recompile, and shadows are not touched (a lamp casts like
 * any model, on or off).
 */
function LampGlow({ parts, emission }: { parts: readonly FixturePart[]; emission: FixtureEmission }) {
  const shown = useLampGlowShown();
  useLayoutEffect(() => {
    applyFixtureEmission(parts, emission, shown);
  }, [parts, emission, shown]);
  return null;
}

/** CV2-16g1b-1b-render: animates a slide product's moving parts; mounted only for a sliding model, so every other `Model` adds no frame work. */
function SlideMover({ rig, open }: { rig: SlideRig; open: boolean }) {
  const apply = useCallback((progress: number) => rig.set(progress), [rig]);
  useOpenProgress(open, apply);
  return null;
}

/**
 * Placeholder box. While a GLB loads it is a translucent block; products with no model show their
 * photo (or a generic silhouette + name) on the four sides so the room reads as furnished (FR-DSN-14).
 */
function Proxy({
  failed = false,
  product,
  tone,
  cutouts,
}: {
  failed?: boolean;
  product: EditorProduct;
  tone: 'loading' | 'placeholder';
  cutouts: readonly RecessCutout[];
}) {
  const size = geometricSize(product);
  const [texture, setTexture] = useState<Texture | null>(null);
  const { invalidate } = useThree();
  useEffect(() => {
    if (tone !== 'placeholder') return;
    let alive = true;
    void loadProxyTexture(product).then((tex) => {
      if (alive) {
        setTexture(tex);
        invalidate();
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id, product.name, product.thumbnailUrl, tone]);

  // A solid stand-in surrounds the inferred light positions. It cannot stand in for a real optical housing.
  const fixture = product.fixtureType !== 'NONE';
  const kind = !failed ? tone : fixture ? 'failed-fixture' : 'failed-model';
  const shadow = !fixture;
  if (!texture) return <SimpleProxyBox size={size} tone={kind} cutouts={cutouts} shadow={shadow} />;
  return <PhotoProxyBox size={size} texture={texture} tone={kind} cutouts={cutouts} shadow={shadow} />;
}

type ProxySize = ReturnType<typeof geometricSize>;
type ProxyTone = 'loading' | 'placeholder' | 'failed-fixture' | 'failed-model';

function useProxyMesh(tone: ProxyTone, shadow: boolean) {
  const [mesh, setMesh] = useState<Mesh | null>(null);
  // Merge the tags. Replacing userData would drop the picking state saved by item fade.
  const attach = useCallback((m: Mesh | null) => {
    setMesh(m);
    if (!m) return;
    m.userData.renderPlaceholder = tone;
    m.userData.fixtureProxy = !shadow;
  }, [tone, shadow]);
  return { mesh, attach };
}

function SimpleProxyBox({
  shadow,
  size,
  tone,
  cutouts,
}: {
  size: ProxySize;
  shadow: boolean;
  tone: ProxyTone;
  cutouts: readonly RecessCutout[];
}) {
  const { mesh, attach } = useProxyMesh(tone, shadow);
  // The box is a stand-in: picking drops hits above the opening's floor, whatever its listing height is.
  useRecessMasks(mesh, cutouts, { pick: 'above' });
  return (
    <mesh ref={attach} position={[0, size.height / 2, 0]} castShadow={shadow}>
      <boxGeometry args={[size.width, size.height, size.depth]} />
      <meshStandardMaterial
        color={tone === 'loading' ? '#d9d2c8' : '#c9b9a0'}
        roughness={0.9}
        transparent
        opacity={tone === 'loading' ? 0.6 : 0.95}
      />
    </mesh>
  );
}

function PhotoProxyBox({
  tone,
  shadow,
  size,
  texture,
  cutouts,
}: {
  size: ProxySize;
  tone: ProxyTone;
  shadow: boolean;
  texture: Texture;
  cutouts: readonly RecessCutout[];
}) {
  const { mesh, attach } = useProxyMesh(tone, shadow);
  // The box is a stand-in: picking drops hits above the opening's floor, whatever its listing height is.
  useRecessMasks(mesh, cutouts, { pick: 'above' });
  // Box face order: +x, -x, +y (top), -y, +z (front), -z. Built as one array and passed whole:
  // six `attach="material-N"` children can leave holes in the mesh's material array, and a hole
  // makes three's Mesh.raycast throw ("reading 'side'"), which kills every pointer event, so the
  // item could not even be selected or dragged (task 52-A).
  const faces = useMemo(() => {
    const photo = () => new MeshStandardMaterial({ map: texture, roughness: 0.85 });
    return [
      photo(),
      photo(),
      new MeshStandardMaterial({ color: '#d9d2c8', roughness: 0.9 }),
      new MeshStandardMaterial({ color: '#b8afa4', roughness: 0.9 }),
      photo(),
      photo(),
    ];
  }, [texture]);
  useEffect(() => () => faces.forEach((m) => m.dispose()), [faces]);
  return (
    <mesh ref={attach} position={[0, size.height / 2, 0]} castShadow={shadow} material={faces}>
      <boxGeometry args={[size.width, size.height, size.depth]} />
    </mesh>
  );
}

function SelectionRing({
  product,
  blocked,
  warned,
}: {
  product: EditorProduct;
  blocked: boolean;
  warned: boolean;
}) {
  const size = geometricSize(product);
  const color = blocked ? '#b3261e' : warned ? '#b7791f' : '#c9643a';
  const pad = 0.04;
  const tag = useRenderTag('exclude', 'selection'); // LV-8i
  // The invisible parent only orients the decal; three.js still raycasts invisible meshes, and this
  // 1 m diamond 6 mm above the item's base would win every pick around it. Over a host top that
  // swallowed presses meant for the host (CV2-08b), so only the footprint decal stays pickable.
  return (
    <mesh position={[0, 0.006, 0]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null} {...tag}>
      <ringGeometry args={[0, 1, 4]} />
      <meshBasicMaterial visible={false} />
      <mesh>
        <planeGeometry args={[size.width + pad * 2, size.depth + pad * 2]} />
        {/* S7-07a §9 item 8: a UI overlay keeps its colour under the baked camera's ACES. */}
        <meshBasicMaterial color={color} transparent opacity={0.28} depthWrite={false} toneMapped={false} />
      </mesh>
    </mesh>
  );
}

/**
 * While a ceiling item is dragged, a ring on the floor straight below it shows where it is going:
 * the drag follows the floor point under the cursor (task 42), so this ring stays under the cursor.
 */
function FloorTargetMarker({ itemY }: { itemY: number }) {
  return (
    <group position={[0, -itemY + 0.008, 0]} rotation={[-Math.PI / 2, 0, 0]} {...renderExclude('helper')}>
      <mesh raycast={() => null}>
        <ringGeometry args={[0.1, 0.13, 40]} />
        <meshBasicMaterial color={SELECTED_OUTLINE_COLOR} transparent opacity={0.85} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh raycast={() => null}>
        <circleGeometry args={[0.025, 20]} />
        <meshBasicMaterial color={SELECTED_OUTLINE_COLOR} transparent opacity={0.85} depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  );
}

/**
 * The rod from a hanging item's top up to the ceiling over its centre (`ceilingHeight`). 61-G: whether there is a rod
 * at all follows the drop's rule: the gap to the lowest local ceiling over the footprint (`localCeiling`,
 * `localCeilingOver`), so a flush item next to a dropped-ceiling edge has no rod.
 */
function SuspensionRod({
  item,
  product,
  localCeiling,
  ceilingHeight,
}: {
  item: PlacedItem;
  product: EditorProduct;
  localCeiling: number;
  ceilingHeight: number;
}) {
  const size = geometricSize(product);
  if (localCeiling - item.position.y - size.height <= 0.005) return null;
  const gap = ceilingHeight - item.position.y - size.height;
  if (gap <= 0.005) return null;
  return (
    <mesh position={[0, size.height + gap / 2, 0]} raycast={() => null}>
      <cylinderGeometry args={[0.008, 0.008, gap, 8]} />
      <meshStandardMaterial color="#52525b" roughness={0.7} />
    </mesh>
  );
}

const HANDLE_RADIUS = 0.065;

/**
 * Review A-S5: the invisible touch target of the orange handle, rescaled every frame from the camera distance, fov (or
 * orthographic zoom) and the canvas height so it covers at least 44 CSS px in both directions at any zoom. Raycastable
 * but invisible (S6): `visible={false}` would also hide it from the raycaster. Its own component keeps the handle
 * hook-light (`surfacePickGuards.test.tsx`).
 */
function TouchHandleProxy(handlers: Record<string, (e: ThreeEvent<PointerEvent>) => void>) {
  const mesh = useRef<Mesh>(null);
  const point = useMemo(() => new Vector3(), []);
  useFrame(({ camera, size }) => {
    const target = mesh.current;
    if (!target) return;
    target.getWorldPosition(point);
    const { radius, length } = touchProxySize(worldPerPixel(camera, point, size.height));
    target.scale.set(radius, length, radius);
  });
  const data = useMemo(() => renderTag('exclude', { touchProxy: true }, 'handle'), []); // LV-8i
  return (
    <mesh ref={mesh} scale={[TOUCH_HANDLE_RADIUS, HANDLE_LENGTH, TOUCH_HANDLE_RADIUS]} userData={data} {...handlers}>
      <cylinderGeometry args={[1, 1, 1, 12]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} />
    </mesh>
  );
}
const READOUT =
  'pointer-events-none select-none whitespace-nowrap rounded-full bg-ink-950/85 px-2 py-0.5 text-[11px] font-semibold text-ink-50 shadow';

/**
 * Task 61-I: drei's `pointerEvents` prop only reaches the wrapper in `transform` mode, so the wrapper itself carries
 * `pointer-events: none`. It sits a fixed 36 CSS px left of the handle (clear of the 44 px touch target and of a
 * right thumb) instead of 22 cm to the side, which on a phone put it right under the finger: WebKit then sent the
 * press's events to the readout instead of the canvas.
 */
export const DROP_READOUT_STYLE = {
  pointerEvents: 'none',
  transform: 'translate3d(calc(-100% - 36px), -50%, 0)',
} as const;

/** Task 61-D: "Sarkma 30 cm" beside the handle while it is dragged. */
function DropReadout({ cm }: { cm: number }) {
  const { t } = useTranslation();
  return (
    <Html zIndexRange={[5, 0]} pointerEvents="none" style={DROP_READOUT_STYLE} {...renderExclude('label')}>
      {/* aria-hidden: the toolbar's "Sarkma (cm)" field is the accessible value. */}
      <div className={READOUT} data-testid="drop-readout" aria-hidden>
        {t('editor.roomHeight.dropReadout', { cm })}
      </div>
    </Html>
  );
}

/**
 * The orange cylinder above a selected height-adjustable item. A WALL item: drag sets its height from the floor
 * (`setItemHeight`). A chandelier/pendant (task 61-D): drag sets its **drop** below the ceiling (`setItemDrop`: 1 cm
 * steps, flush within 3 cm, bottom never under 1 m), with a live "Sarkma N cm" readout. Down = lower item either way.
 * One drag = one undo entry (`setDragging`). On touch screens an invisible wider cylinder of the same length makes it
 * easy to grab without stealing the item's own gestures (it stops propagation only for presses on the handle itself).
 */
function VerticalHeightHandle({ item, product }: Pick<Props, 'item' | 'product'>) {
  const size = geometricSize(product);
  const { camera, gl } = useThree();
  const room = useEditorStore((s) => s.room);
  const setItemHeight = useEditorStore((s) => s.setItemHeight);
  const setItemDrop = useEditorStore((s) => s.setItemDrop);
  const setDragging = useEditorStore((s) => s.setDragging);
  const setHoveredHandle = useEditorStore((s) => s.setHoveredHandle);
  const hanging = isHangingItem(item, product);
  const [active, setActive] = useState(false);
  const coarse = useMemo(() => isTouchFirst(), []);
  const raycaster = useMemo(() => new Raycaster(), []);
  const drag = useRef<{
    plane: Plane;
    offsetY: number;
    startY: number;
    startClientY: number;
    screenFallback: boolean;
    pointerId: number;
    detach: () => void;
  } | null>(null);

  /** Ends the press: from R3F's release, or from the window listener when R3F did not route it here (61-I). */
  const end = (pointerId: number, target?: Element) => {
    const state = drag.current;
    if (!state || state.pointerId !== pointerId) return;
    state.detach();
    drag.current = null;
    setActive(false);
    target?.releasePointerCapture?.(pointerId);
    setDragging(false, pointerId);
    // Pointer capture can suppress the native "out" this element would otherwise get on release.
    if (useEditorStore.getState().hoveredHandle === 'height') setHoveredHandle(null);
  };
  const finish = (e: ThreeEvent<PointerEvent>) => {
    if (!drag.current || drag.current.pointerId !== e.pointerId) return;
    e.stopPropagation();
    end(e.pointerId, e.target as Element);
  };

  /** Follows the finger/cursor at `clientX/Y`; a drag ended elsewhere (safety net, cancel) just stops here. */
  const moveTo = (clientX: number, clientY: number) => {
    const state = drag.current;
    if (!state || !room) return;
    if (!useEditorStore.getState().dragging) {
      state.detach();
      drag.current = null;
      setActive(false);
      return;
    }
    const rect = gl.domElement.getBoundingClientRect();
    const ndc = {
      x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: -((clientY - rect.top) / rect.height) * 2 + 1,
    };
    raycaster.setFromCamera(ndc as never, camera);
    const hit = new Vector3();
    const y =
      !state.screenFallback && raycaster.ray.intersectPlane(state.plane, hit)
        ? hit.y + state.offsetY
        : state.startY + ((state.startClientY - clientY) * room.ceilingHeight) / Math.max(1, rect.height);
    if (hanging) setItemDrop(item.id, dropForHandleY(room, item, size, y));
    else setItemHeight(item.id, y);
  };
  // The window listeners outlive the render that added them: they call the latest render's `moveTo`/`end`.
  const latest = useRef({ moveTo, end });
  useEffect(() => {
    latest.current = { moveTo, end };
  });
  useEffect(() => () => drag.current?.detach(), []);

  const handlers = {
    onPointerDown: (e: ThreeEvent<PointerEvent>) => {
      if (useEditorStore.getState().surfacePick) return;
      e.stopPropagation();
      if (inspectActive() || e.button !== 0 || !room) return;
      // CV3-03 §9.2: the item's wall through the one resolver (a run member on a face has no wall index).
      const { scene: current, templates } = useEditorStore.getState();
      const wall = itemWallOf(room, current, templates, item);
      const normal =
        item.anchor === 'WALL' && wall
          ? new Vector3(wall.inwardNormal[0], 0, wall.inwardNormal[1])
          : new Vector3(camera.position.x - item.position.x, 0, camera.position.z - item.position.z).normalize();
      if (normal.lengthSq() < 1e-8) normal.set(0, 0, 1);
      const plane = new Plane().setFromNormalAndCoplanarPoint(
        normal,
        // The plane is vertical, so any point on the item's axis works (the handle sits above or below it).
        new Vector3(item.position.x, item.position.y + size.height / 2, item.position.z),
      );
      const hit = new Vector3();
      const screenFallback = Math.abs(e.ray.direction.dot(normal)) < 0.02 || !e.ray.intersectPlane(plane, hit);
      // Review: a second finger never takes over or ends a drag another finger holds.
      if (drag.current && drag.current.pointerId !== e.pointerId) return;
      drag.current?.detach();
      const pointerId = e.pointerId;
      drag.current = {
        plane,
        offsetY: screenFallback ? 0 : item.position.y - hit.y,
        startY: item.position.y,
        startClientY: e.clientY,
        screenFallback,
        pointerId,
        // 61-I: every move/release/cancel of this pointer, whichever element it lands on (see handleDrag.ts).
        detach: trackPointer(pointerId, {
          onMove: (event) => latest.current.moveTo(event.clientX, event.clientY),
          onEnd: () => latest.current.end(pointerId),
        }),
      };
      (e.target as Element).setPointerCapture?.(e.pointerId);
      setDragging(true, pointerId);
      setActive(true);
    },
    // Moves are applied by the window listener; this only keeps them from reaching the item or the room below.
    onPointerMove: (e: ThreeEvent<PointerEvent>) => {
      if (drag.current && drag.current.pointerId === e.pointerId) e.stopPropagation();
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onPointerOver: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      setHoveredHandle('height');
    },
    onPointerOut: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      if (useEditorStore.getState().hoveredHandle === 'height') setHoveredHandle(null);
    },
  };

  // LV-8i: the handle (cylinder, touch proxy, readout) is editor-only.
  const handleData = useMemo(
    () => renderTag('exclude', { editorInteraction: 'handle', heightHandle: item.id, dropHandle: hanging }, 'handle'),
    [item.id, hanging],
  );
  // Review N5: a chandelier's handle hangs below it. Above a flush one it would sit inside the ceiling slab, where the
  // ceiling mesh is nearer to the camera and takes the ray first; below, nothing of the room is in front of it.
  return (
    <group
      position={[0, handleOffsetY(hanging, size.height), 0]}
      userData={handleData}
    >
      <mesh renderOrder={10} {...handlers}>
        <cylinderGeometry args={[HANDLE_RADIUS, HANDLE_RADIUS, HANDLE_LENGTH, 12]} />
        {/* transparent: puts it in the same render pass as the fading walls so renderOrder can draw it on top. */}
        <meshBasicMaterial color="#c9643a" transparent depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
      {coarse && <TouchHandleProxy {...handlers} />}
      {hanging && active && room && <DropReadout cm={dropCm(dropOf(room, item, size))} />}
    </group>
  );
}

/** What a drag of an item follows, taken at the grab (pointerdown): the plane, the offset and the wall context. */
interface Grab {
  target: Element;
  pointerId: number;
  plane: Plane;
  offset: Vector3;
  grabHeight: number;
  /** FLOOR: the committed height of the item when `offset` was taken; the drag plane follows the store (`floorDragHit`). */
  levelY: number;
  surfaceLift: number;
  /** Wall item: the wall `alongOffset` was measured on, and the grab point's distance from the item's centre along it. */
  wallIndex?: number;
  alongOffset: number;
}

/**
 * Pointer drag on the floor (FLOOR), cached host tops (SURFACE), wall line (WALL) or the
 * ceiling plane (CEILING). Rotation is done from the toolbar / handle, not by dragging.
 */
export function Draggable({
  item,
  product,
  editable: itemEditable,
  interactive,
  selected,
  touch,
  cutouts,
  children,
}: Props & { touch: boolean; cutouts: readonly RecessCutout[]; children: React.ReactNode }) {
  const group = useRef<Group>(null);
  // LV-8i: the item root is drawn in the render but its `visible` belongs to the shell fade; the touch hit boxes are editor-only. Stable per
  // instance (the item fade writes userData on the meshes).
  const rootData = useMemo(() => renderTag('keep', { editorInteraction: 'item' }), []);
  const pickTag = useRenderTag('exclude', 'pick-box');
  // INS-00 3.5a: every canvas pointer path below reads the one gate.
  const editable = interactive ?? itemEditable;
  // The touch hit box stands in for the host's triangles, so it filters hits in an opening exactly like they do (C16).
  const hitBox = useRef<Mesh>(null);
  const cutoutsRef = useRef(cutouts);
  useLayoutEffect(() => {
    cutoutsRef.current = cutouts;
  }, [cutouts]);
  const hasCutouts = cutouts.length > 0;
  // CV3-09s-6 review: the hit box is the host's whole envelope, nearer than a vase on one of its shelves; like the desktop pick box
  // (`useInRunPickBox`) it yields a ray that meets a shelf guest, so a finger on the vase selects and drags it. A closed door still
  // takes the tap: the module's own triangles stay raycastable on touch.
  const hitBoxRaycast = useMemo(
    () =>
      function (this: Mesh, raycaster: Raycaster, intersects: Intersection[]) {
        const start = intersects.length;
        Mesh.prototype.raycast.call(this, raycaster, intersects);
        if (intersects.length > start && shelfGuestUnderRay(item.id, raycaster.ray)) intersects.length = start;
      },
    [item.id],
  );
  // Only a host that has a shelf guest gets the override (every other hit box keeps the stock raycast).
  const hostsShelfGuest = useEditorStore((s) => !!s.scene?.items.some((i) => i.parentItemId === item.id && i.shelf));
  useLayoutEffect(() => {
    const box = hitBox.current;
    if (!touch || !hasCutouts || !box) return;
    return filterRecessRaycast(box, () => cutoutsRef.current, 'above');
  }, [touch, hasCutouts, hostsShelfGuest]);
  const { camera, gl, controls } = useThree();
  // 54-E: an item fixed to a wall or the ceiling fades with that surface (floor furniture never
  // does). Re-applied every frame while faded, since a re-render resets declarative opacities.
  // The selected one stays at least half visible, so what is being edited is clear.
  const faded = useRef(1);
  // CV3-03 D10: a run module (and its guests) fades with its run's room wall.
  const fadeWall = useEditorStore((s) => runFade(s.room, s.scene, s.templates).walls.get(item.id));
  // Review m8: a guest of the selected run module stays as visible as its host.
  const hostSelected = useEditorStore((s) => {
    const root = runFade(s.room, s.scene, s.templates).roots.get(item.id);
    return root !== undefined && s.selectedId === root;
  });
  const ghosted = useEditorStore((s) => layerGhosted(s.scene, s.selectedId, item.id));
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    // INS-00 3.8: the inspected item ignores the wall and ceiling fade (a ceiling pendant stays opaque, a wall shelf stays).
    const base = inspectedItemAlpha(item.id, itemFadeAlpha(item, shellFade, fadeWall));
    const shown = selected || hostSelected ? Math.max(0.5, base) : base;
    // CV2-21c: the curtains in front of a selected back curtain fade to a ghost so its outline is visible (render only).
    const alpha = ghosted ? Math.min(shown, CURTAIN_GHOST_ALPHA) : shown;
    if (alpha === 1 && faded.current === 1) return;
    faded.current = alpha;
    applyItemFade(g, alpha);
  });
  // CV2-21b §4.3 (touch only): a back-layer curtain a closed DRAPE/BLACKOUT in front fully covers is not drawn while the camera is in front
  // of that curtain; shown again while it is selected. It hides through its OWN inner group (`occlusionGroup`), never the outer item group,
  // whose `visible` belongs to the shell fade (`applyItemFade`). Written only when the answer changes, and a change redraws the static
  // shadow maps once (a hidden curtain casts none).
  const layerPlan = useEditorStore((s) => curtainLayerPlans(s.scene, s.room, s.products).get(item.id) ?? null);
  const occlusion = layerPlan?.occlusion ?? null;
  const panelBoxes = layerPlan ? openPanelBoxes(geometricSize(product).width, layerPlan.open) : null;
  const occlusionGroup = useRef<Group>(null);
  useFrame(({ camera }) => {
    const g = occlusionGroup.current;
    if (!g) return;
    const hide = touch && occlusion !== null && !selected && cameraOnRoomSide(occlusion, camera.position);
    if (g.visible === !hide) return;
    g.visible = !hide;
    requestLampShadowRefresh();
  });
  const select = useEditorStore((s) => s.select);
  const moveItem = useEditorStore((s) => s.moveItem);
  const setDragging = useEditorStore((s) => s.setDragging);
  const setHoveredItem = useEditorStore((s) => s.setHoveredItem);
  const room = useEditorStore((s) => s.room);
  const size = geometricSize(product);
  // z8tj1hg56j: a small wall or ceiling item has a larger invisible pick area (desktop and touch); see smallItemPick.ts.
  const viewOnly = useEditorStore((s) => s.presenting || s.inspect !== null);
  const pickPad = editable && !viewOnly ? pickPadSize(item.anchor, size) : null;
  const pickPadRaycast = useMemo(
    () =>
      function (this: Mesh, raycaster: Raycaster, intersects: Intersection[]) {
        const start = intersects.length;
        Mesh.prototype.raycast.call(this, raycaster, intersects);
        if (intersects.length > start && padYields(item.id, raycaster.ray)) intersects.length = start;
      },
    [item.id],
  );

  // Frozen mid-drag (of this item, another item, or a handle) so the overlay does not jump around
  // while the pointer is busy elsewhere; only the frontmost item under the pointer gets it, via the
  // usual stopPropagation (a handle mounted over this same item stops its own event first).
  // No new hover during a pinch either (CV3-03c phone test): its fingers sweep across the modules, and every hover change
  // is a store change, a commit and an outline mounted mid-zoom. Leaving is never gated: R3F reports it once (it drops
  // the object from its hovered set first), so a skipped out left the yellow outline on until another item took the
  // hover (phone round 2).
  const onPointerOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (!editable || inspectActive() || useEditorStore.getState().dragging || isMultiTouchGesture()) return;
    setHoveredItem(item.id);
  };
  const onPointerOut = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    // Not gated on `editable`: leaving must always clear a hover, also one left over from before inspect started.
    if (useEditorStore.getState().dragging) return;
    if (useEditorStore.getState().hoveredItemId === item.id) setHoveredItem(null);
  };
  const dragState = useRef<Grab | null>(null);
  const raycaster = useMemo(() => new Raycaster(), []);
  /**
   * Task 65: what a finger on this item means (touch only, see touchArbitration.ts). `pending` is the grab taken at
   * pointerdown on the selected item, kept apart from `dragState` because the store subscriber above clears `dragState`
   * whenever the store is not dragging, which is exactly the state of a pending drag.
   */
  const arb = useRef<TouchArbState>({ kind: 'idle' });
  const pending = useRef<Grab | null>(null);
  const endPending = () => {
    const grab = pending.current;
    pending.current = null;
    grab?.target.releasePointerCapture?.(grab.pointerId);
  };
  // B3: a second finger anywhere ends a pending drag here; an active one is cancelled by SecondFingerCancel (it also hands
  // the controls back to the camera), and the subscriber above then clears `dragState`.
  useEffect(
    () =>
      onSecondFinger(() => {
        const r = touchSecondFinger(arb.current);
        arb.current = r.state;
        if (r.effect === 'endPending') endPending();
      }),
    [],
  );

  useEffect(() => useEditorStore.subscribe((store) => {
    const current = dragState.current;
    if (current && (!store.dragging || store.dragPointerId !== current.pointerId)) {
      dragState.current = null;
      current.target.releasePointerCapture?.(current.pointerId);
    }
  }), []);

  // CV3-05a3 §6.4: a run member while run editing is on (tap, select-then-drag along its run, second-finger cancel).
  const runGesture = useRunMemberGesture(item.id);

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    // INS-00 D2 (3.7): the first statement. While inspecting the item is view only and the camera keeps the gesture: nothing
    // below runs (no touch arbitration, no orbit hold, no pointer capture, no selection, no locked-module notice).
    if (inspectActive()) {
      e.stopPropagation();
      return;
    }
    // CV2-21c: on touch, a tap that lands on a closed curtain in front of this one belongs to that front curtain (the boxes of stacked
    // curtains nearly coincide): this one lets the event pass instead of taking it. The layer chips reach the others.
    if (yieldsTapToFront(layerPlan, { touch: touch && e.pointerType === 'touch', selectedId: useEditorStore.getState().selectedId, itemId: item.id }, e.point)) return;
    e.stopPropagation();
    if (useEditorStore.getState().dragging) return;
    if (!editable || useEditorStore.getState().surfacePick) return; // read-only modes (walkthrough) never change the selection
    if (runGesture.down(e)) return;
    const locked = isRunLocked(useEditorStore.getState().scene, item.id);
    if (e.pointerType === 'touch') {
      onTouchDown(e, locked);
      return;
    }
    select(item.id);
    if (e.button !== 0) return;
    // CV3-03c review m1: a run member (or its slot guest) is locked until 05a; say so once per gesture, never drag it.
    if (locked) {
      notifyRunLocked(item.id);
      return;
    }
    const grab = grabAt(e);
    if (!grab) return;
    dragState.current = grab;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDragging(true, e.pointerId);
  };

  /** Task 65 (B1, B2): a finger on this item. Nothing is selected or dragged here; see touchArbitration.ts. */
  const onTouchDown = (e: ThreeEvent<PointerEvent>, locked: boolean) => {
    if (inspectActive()) return; // D2, see onPointerDown
    endPending();
    const r = touchDown({
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      selected: useEditorStore.getState().selectedId === item.id,
      locked,
      multi: isMultiTouchGesture(),
    });
    arb.current = r.state;
    // CV3-03c phone test: a locked module is never dragged, so a finger on it may be the first of a pinch, which the
    // orbit controls zoom with; the camera is held off only until the finger lifts (a tap must not nudge the view).
    if (r.effect === 'holdCameraLocked') holdOrbitWhileDown(controls, e.pointerId);
    // B1: the camera keeps the gesture, but ignores the first few pixels, so the jitter of a tap does not nudge the view.
    if (r.effect === 'deadZone') holdOrbitWhileDown(controls, e.pointerId, { x: e.clientX, y: e.clientY });
    if (r.effect !== 'holdCamera') return;
    // The selected item: a pending drag. The grab (offset, plane) is taken now, so the item does not jump when the slop is
    // passed; the pointer is captured now, so a fast finger that leaves the item still delivers the move that passes it.
    const grab = grabAt(e);
    if (!grab) {
      arb.current = { kind: 'idle' };
      return;
    }
    pending.current = grab;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    holdOrbitWhileDown(controls, e.pointerId);
  };

  const startPendingDrag = () => {
    const grab = pending.current;
    pending.current = null;
    if (!grab) {
      arb.current = { kind: 'idle' };
      return;
    }
    dragState.current = grab;
    setDragging(true, grab.pointerId);
  };

  /** The grab of this item under the ray of `e`: plane, offset and the rest of what a drag follows (null: nothing to grab). */
  const grabAt = (e: ThreeEvent<PointerEvent>): Grab | null => {
    // The grab plane is the physical host top for a recessed guest (its own y is the derived base, C20); the move
    // ray uses the same top planes (`rayPlanesOf`), so the grabbed point stays under the cursor.
    // A surface guest is grabbed at the point under the cursor, like a floor item: grabbing a tall guest (a TV's screen)
    // on its base plane would put the hit behind the guest, off its host's top, and every move would be refused.
    // `surfaceLift` is that point's height over the guest's grab plane (host top for a recess guest, C20), so the move
    // ray is followed at the same lift.
    const surfaceBase = item.anchor === 'SURFACE' ? surfaceGrabPlaneY(item, useEditorStore.getState().products) : 0;
    const y = item.anchor === 'WALL' ? item.position.y : item.anchor === 'SURFACE' ? Math.max(surfaceBase, e.point.y) : e.point.y;
    const plane = new Plane(new Vector3(0, 1, 0), -y);
    const hit = new Vector3();
    if (!e.ray.intersectPlane(plane, hit)) return null;
    // A wall item is followed on its wall's plane (see wallUnderRay); remember where along the wall it
    // was grabbed, so the grabbed point stays under the cursor.
    let alongOffset = 0;
    if (item.anchor === 'WALL' && room) {
      const walls = wallsOf(room.floorPolygon);
      const current = item.wallIndex === undefined ? undefined : walls[item.wallIndex];
      const grab = wallUnderRay(e.ray, walls, room.ceilingHeight, size.depth);
      if (current && grab && grab.wall.index === current.index) {
        const centre =
          (item.position.x - current.start[0]) * current.dir[0] +
          (item.position.z - current.start[1]) * current.dir[1];
        alongOffset = centre - grab.along;
      }
    }
    return {
      target: e.target as Element,
      pointerId: e.pointerId,
      plane,
      grabHeight: y - item.position.y,
      levelY: item.position.y,
      surfaceLift: y - surfaceBase,
      offset: new Vector3(item.position.x - hit.x, 0, item.position.z - hit.z),
      wallIndex: item.wallIndex,
      alongOffset,
    };
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    if (runGesture.move(e)) return;
    if (e.pointerType === 'touch' && arb.current.kind !== 'idle') {
      const r = touchMove(arb.current, e.pointerId, e.clientX, e.clientY);
      arb.current = r.state;
      if (r.effect === 'startDrag') startPendingDrag(); // the move that passed the slop is applied below
    }
    const d = dragState.current;
    if (!d || !room || d.pointerId !== e.pointerId) return;
    // The safety-net effect (Viewport.tsx) can clear the global flag out from under a stale
    // local ref if this drag's own pointerup/cancel was missed; treat that as "drag over" too.
    if (
      !useEditorStore.getState().dragging ||
      useEditorStore.getState().dragPointerId !== d.pointerId
    ) {
      dragState.current = null;
      return;
    }
    e.stopPropagation();
    pointerRay(e, gl, camera, raycaster);
    const hit = new Vector3();
    if (item.anchor === 'WALL') {
      // 1:1 with the cursor: follow the pointer on the wall face under it. Over the floor (or straight
      // down in a top view) no wall face is under the pointer and the floor-plane fallback below runs;
      // so does a wall face too short for the item, which the fallback never picks (CV2-07b C1).
      const onWall = wallUnderRay(
        raycaster.ray,
        wallsOf(room.floorPolygon),
        room.ceilingHeight,
        size.depth,
      );
      if (onWall && onWall.wall.length >= size.width - 1e-6) {
        const wall = onWall.wall;
        if (wall.index !== d.wallIndex) {
          d.wallIndex = wall.index;
          d.alongOffset = 0; // a new wall: the item centres on the cursor
        }
        // Only the along-wall coordinate is rounded: rounding x/z would pull the back face up to 0.5 mm into
        // the wall for half of all depths, which the validator reports as outside the room (live bug 2026-11-02).
        const point = wallMountPoint(wall, round(onWall.along + d.alongOffset), size);
        moveItem(
          item.id,
          { x: point.x, y: item.position.y, z: point.z },
          wall.index,
          { snap: false },
        );
        return;
      }
    }
    if (item.anchor === 'SURFACE') {
      useEditorStore
        .getState()
        .moveSurfaceGuest(item.id, raycaster.ray.origin, raycaster.ray.direction, d.offset, d.surfaceLift);
      return;
    }
    if (item.anchor === 'FLOOR') {
      // Retain the grabbed height above the support surface, on every level: the plane sits at the item's committed height
      // (LV-8h step 1: not `raisedAreas[0]`, and not decided from the pointer, which flip-flopped at an edge).
      const committed =
        useEditorStore.getState().scene?.items.find((i) => i.id === item.id)?.position ?? item.position;
      if (!floorDragHit(raycaster.ray, d, committed, hit)) return;
    } else if (item.anchor === 'CEILING') {
      if (!ceilingDragTarget(raycaster.ray, -d.plane.constant, hit)) return;
    } else if (!raycaster.ray.intersectPlane(d.plane, hit)) return;
    let x = hit.x + d.offset.x;
    let z = hit.z + d.offset.z;
    let wallIndex = item.wallIndex;
    if (item.anchor === 'WALL') {
      // Snap to the nearest wall long enough for the item — the same rule the floor → wall switch
      // uses (CV2-07b D3): walls facing the pointer point (pulled back into the room, so a pointer
      // just past a wall still counts as facing it), ranked from the item's back face there — then
      // project onto it, keeping depth/2 inside (FR-DSN-04). Its current wall stays when none
      // qualifies.
      const walls = wallsOf(room.floorPolygon);
      const best =
        nearestMountWall(
          walls,
          clampPointToPolygon([x, z], room.floorPolygon),
          backFaceMidpoint(x, z, placedItemRotationY(item, room.floorPolygon), size.depth),
          size.width,
          // Task 64: a wall whose free stretch a column or interior wall blocks completely cannot take the item.
          (wall) => wallHasRoomFor(wall, room.structures, size),
        ) ?? (item.wallIndex === undefined ? undefined : walls[item.wallIndex]);
      if (!best) return;
      // Exact back-face offset, rounded along the wall only (see the wall-face branch above).
      ({ x, z } = wallMountPoint(best, round(alongWall(best, x, z)), size));
      wallIndex = best.index;
    } else {
      x = round(x);
      z = round(z);
    }
    moveItem(item.id, { x, y: item.position.y, z }, wallIndex, {
      snap: false,
    });
  };

  /** Carries out what the arbitration decided for a finger's lift or cancel; true when it consumed the event. */
  const finishTouch = (e: ThreeEvent<PointerEvent>, effect: TouchArbEffect): boolean => {
    switch (effect) {
      case 'select':
      case 'selectLocked':
        e.stopPropagation();
        if (inspectActive()) return true; // D2: a lift that was decided before inspect started selects nothing
        select(item.id);
        if (effect === 'selectLocked') notifyRunLocked(item.id);
        return true;
      case 'endPending':
        e.stopPropagation();
        endPending();
        return true;
      case 'abortDrag':
        // The touch was cancelled mid-drag: the item goes back, no undo entry (a lift is `drop`, which is settled below).
        e.stopPropagation();
        dragState.current = null;
        (e.target as Element).releasePointerCapture?.(e.pointerId);
        useEditorStore.getState().cancelDrag();
        return true;
      case 'drop':
        return false;
      default:
        return true;
    }
  };

  const onPointerCancel = (e: ThreeEvent<PointerEvent>) => {
    if (runGesture.up(e, true)) return;
    if (e.pointerType === 'touch' && arb.current.kind !== 'idle') {
      const r = touchCancel(arb.current, e.pointerId);
      const own = r.state !== arb.current;
      arb.current = r.state;
      if (own) {
        finishTouch(e, r.effect);
        return;
      }
    }
    onPointerUp(e);
  };

  const onPointerUp = (e: ThreeEvent<PointerEvent>) => {
    if (runGesture.up(e)) return;
    if (e.pointerType === 'touch' && arb.current.kind !== 'idle') {
      const r = touchUp(arb.current, e.pointerId, e.clientX, e.clientY, isMultiTouchGesture());
      const own = r.state !== arb.current;
      arb.current = r.state;
      if (own && finishTouch(e, r.effect)) return;
    }
    if (!dragState.current || dragState.current.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragState.current = null;
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    const store = useEditorStore.getState();
    if (store.dragging && store.dragPointerId === e.pointerId) {
      // Keep wall attraction on drop, without pulling the grabbed point off the cursor mid-drag.
      if (item.anchor === 'FLOOR' && !e.altKey) {
        const current = store.scene?.items.find((i) => i.id === item.id);
        if (current) moveItem(item.id, current.position, current.wallIndex, { snap: true });
      }
      setDragging(false, e.pointerId);
    }
  };

  const rotation: [number, number, number] = [
    0,
    room ? placedItemRotationY(item, room.floorPolygon) : item.rotationY,
    0,
  ];

  return (
    <group
      ref={group}
      userData={rootData}
      name={`placed-item-${item.id}`}
      position={[item.position.x, item.position.y, item.position.z]}
      rotation={rotation}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={(event) => {
        const { wallPick, placementPick } = useEditorStore.getState();
        if (wallPick || placementPick) event.stopPropagation();
      }}
    >
      {touch && (
        // CV2-21d: a curtain whose layer is open has two panel boxes (each panel is `1 - open * 0.75` of its half, at its outer edge), so a tap in
        // the gap goes through to the curtain behind; otherwise the one box, as before.
        panelBoxes ? (
          panelBoxes.map((box, p) => (
            <mesh key={p} ref={p === 0 ? hitBox : undefined} name="touch-hit-box" position={[box.x, size.height / 2, 0]} {...pickTag}>
              <boxGeometry args={[box.width, size.height, size.depth]} />
              <meshBasicMaterial visible={false} />
            </mesh>
          ))
        ) : (
          <mesh ref={hitBox} name="touch-hit-box" position={[0, size.height / 2, 0]} {...(hostsShelfGuest ? { raycast: hitBoxRaycast } : {})} {...pickTag}>
            <boxGeometry args={[size.width, size.height, size.depth]} />
            <meshBasicMaterial visible={false} />
          </mesh>
        )
      )}
      {pickPad && (
        <mesh name="small-item-pick" position={[0, size.height / 2, 0]} raycast={pickPadRaycast} {...pickTag}>
          <boxGeometry args={[pickPad.width, pickPad.height, pickPad.depth]} />
          <meshBasicMaterial visible={false} />
        </mesh>
      )}
      <group ref={occlusionGroup} name="item-model" {...renderKeep()}>{children}</group>
    </group>
  );
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * CV3-03c phone round 2: a finger on a locked module is not captured (it never drags), so the orbit controls took it: the
 * few pixels every tap moves turned the camera, and damping carried the turn on after the lift, so each tap on a kitchen
 * module nudged the view. A finger on furniture that drags is captured and never turns the camera; a locked module now
 * behaves the same: one-finger rotation is off until that finger lifts or is cancelled. A second finger (pinch: dolly
 * and pan) is not affected.
 *
 * Task 65 (B2) uses the same hold for the pending drag of the selected item. In the 2D top view one finger pans (the controls
 * never rotate there), so the hold covers `enablePan` instead, and a second finger ends it at once: two fingers pan and
 * zoom, and the hold must not take the pan away from them.
 */
/** INS-00: the live inspect flag, read at event time so a handler never acts on a render that predates the mode. */
const inspectActive = (): boolean => useEditorStore.getState().inspect !== null;

function holdOrbitWhileDown(controls: unknown, pointerId: number, deadZone?: { x: number; y: number }) {
  const orbit = controls as {
    enableRotate?: boolean;
    enablePan?: boolean;
    rotateSpeed?: number;
    panSpeed?: number;
    touches?: { ONE?: number };
  } | null;
  if (!orbit) return;
  const pans = orbit.enableRotate !== true && orbit.enablePan === true && orbit.touches?.ONE === TOUCH_PAN;
  if (orbit.enableRotate !== true && !pans) return;
  // The dead zone zeroes the speed instead of switching the control off: the controls keep tracking the finger (they began
  // rotating or panning at pointerdown), each move re-bases on the finger's position, so when the speed returns the swipe
  // carries on from where the finger is, without a jump. Switching the control off would also drop the gesture for good.
  const key = deadZone ? (pans ? 'panSpeed' : 'rotateSpeed') : pans ? 'enablePan' : 'enableRotate';
  const saved = orbit[key];
  (orbit as Record<string, unknown>)[key] = deadZone ? 0 : false;
  const mode = useEditorStore.getState().cameraMode;
  const unsubscribe = useEditorStore.subscribe((state) => {
    // The camera mode changed mid-hold (the rig and its controls are replaced): give the old controls their value back.
    if (state.cameraMode !== mode) release();
  });
  const release = () => {
    (orbit as Record<string, unknown>)[key] = saved;
    unsubscribe();
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    window.removeEventListener('pointerdown', next, true);
    window.removeEventListener('pointermove', move, true);
  };
  const end = (e: PointerEvent) => {
    if (e.pointerId === pointerId) release();
  };
  // Review R2-S1: a lift that never arrives (a system gesture, the app going to the background, an overlay taking the
  // touch) must not leave rotation off for good. The first finger of the next gesture ends the hold before the orbit
  // controls see it (capture on the window); a locked module under it starts a new one.
  const next = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || e.pointerId === pointerId) return;
    if (e.isPrimary || pans) release();
  };
  // The dead zone ends when the finger has travelled past the drag slop: this very move already turns the camera.
  const move = (e: PointerEvent) => {
    if (deadZone && e.pointerId === pointerId && Math.hypot(e.clientX - deadZone.x, e.clientY - deadZone.y) > DRAG_SLOP_PX) release();
  };
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  window.addEventListener('pointerdown', next, true);
  if (deadZone) window.addEventListener('pointermove', move, true);
}

/** `TOUCH.PAN` of the orbit controls (`touches.ONE` in the 2D top view). */
const TOUCH_PAN = 1;

/** CV3-03c review m1 / CV3-05a m16: a run member (or its slot guest) refuses the generic gestures, with its notice. */
const notifyRunLocked = (id: string) =>
  useEditorStore.setState((s) => ({
    placementNotice: runLockNotice(s.scene, id, s.runEditingEnabled()) ?? RUN_LOCKED,
    placementNoticeSeq: s.placementNoticeSeq + 1,
  }));
