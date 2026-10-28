import { Edges, useGLTF } from '@react-three/drei';
import { type ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import { Component, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GripVertical, Lightbulb, LightbulbOff, Palette, Repeat2, RotateCcw, RotateCw, Trash2 } from 'lucide-react';
import { Color, type Group, MeshStandardMaterial, Plane, Raycaster, type Texture, Vector3 } from 'three';
import { type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import {
  ceilingElevationAt,
  floorElevationAt,
  geometricSize,
  placedItemRotationY,
  SPOT_DEFAULT_ANGLE_DEG,
  wallsOf,
} from '@keyif/scene-engine';
import { availableVariants } from '../variants';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { isTouchFirst } from '../../lib/device';
import { ItemMeasurement } from './MeasurementOverlay';
import { requestLampShadowRefresh } from './lampShadows';
import { wallUnderRay } from './wallDrag';
import { ceilingDragTarget } from './ceilingDrag';
import { isHeightAdjustable, maxRecess, recessOf } from '../heightRules';
import { loadProxyTexture } from './proxyTexture';
import { applyItemFade, itemFadeAlpha } from './shellFade';

interface Props {
  item: PlacedItem;
  product: EditorProduct;
  selected: boolean;
  blocked: boolean;
  warned: boolean;
  editable: boolean;
  /** Emitting fixtures do not cast their own shadow into the room. */
  emitsLight?: boolean;
}

/** GLB when available (FR-DSN-02); bounding-box proxy while loading or when no asset (FR-DSN-14, NFR-REL-01). */
export const PlacedItemMesh = memo(function PlacedItemMesh(props: Props) {
  const room = useEditorStore((s) => s.room);
  const showMeasurements = useEditorStore((s) => s.measurements.dimensions || s.measurements.spacing);
  // A per-item selector, not a prop from the scene loop: only this item re-renders when hover moves.
  const hovered = useEditorStore((s) => s.hoveredItemId === props.item.id);
  const dragging = useEditorStore((s) => s.dragging);
  const [touch] = useState(isTouchFirst);
  const url =
    props.product.assetVersions.find((a) => a.version === props.item.assetVersion)?.glbUrl ??
    props.product.asset?.glbUrl ??
    null;
  return (
    <Draggable {...props} touch={touch}>
      {url ? (
        <ModelErrorBoundary
          fallback={<Proxy product={props.product} tone="placeholder" emitsLight={props.emitsLight} />}
        >
          <Suspense fallback={<Proxy product={props.product} tone="loading" emitsLight={props.emitsLight} />}>
            <Model
              url={url}
              variantValue={variantColour(props)}
              emitsLight={props.emitsLight}
              touch={touch}
            />
          </Suspense>
        </ModelErrorBoundary>
      ) : (
        <Proxy product={props.product} tone="placeholder" emitsLight={props.emitsLight} />
      )}
      {(props.selected || props.blocked || props.warned) && (
        <SelectionRing product={props.product} blocked={props.blocked} warned={props.warned} />
      )}
      {(props.selected || hovered) && props.editable && (
        <ItemOutline product={props.product} selected={props.selected} />
      )}
      {showMeasurements && props.editable && (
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
          ceilingHeight={ceilingElevationAt(room, props.item.position.x, props.item.position.z)}
        />
      )}
      {props.item.anchor === 'CEILING' && props.selected && dragging && (
        <FloorTargetMarker itemY={props.item.position.y} />
      )}
      {props.selected &&
        props.editable &&
        room &&
        (props.item.anchor === 'WALL' || props.item.anchor === 'CEILING') &&
        isHeightAdjustable(props.product) && (
          <VerticalHeightHandle item={props.item} product={props.product} />
        )}
    </Draggable>
  );
});

export function SelectedItemToolbar() {
  const selectedId = useEditorStore((s) => s.selectedId);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const mode = useEditorStore((s) => s.cameraMode);
  const sheet = useEditorStore((s) => s.sheet);
  const item = scene?.items.find((candidate) => candidate.id === selectedId);
  const product = item && products[item.productId];
  const wallPick = useEditorStore((s) => s.wallPick);
  return item && product && !sheet && !wallPick && mode !== 'WALKTHROUGH' ? (
    <SelectionToolbar key={item.id} item={item} product={product} />
  ) : null;
}

function SelectionToolbar({ item, product }: Pick<Props, 'item' | 'product'>) {
  const { t } = useTranslation();
  const rotateItem = useEditorStore((s) => s.rotateItem);
  const openSheet = useEditorStore((s) => s.openSheet);
  const startReplace = useEditorStore((s) => s.startReplace);
  const removeItem = useEditorStore((s) => s.removeItem);
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const scene = useEditorStore((s) => s.scene);
  const storedPosition = useEditorStore((s) => s.toolbarPosition);
  const setToolbarPosition = useEditorStore((s) => s.setToolbarPosition);
  const viewport = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [toolbarSize, setToolbarSize] = useState({ width: 200, height: 42 });
  const dragStart = useRef<{ x: number; y: number; toolbarX: number; toolbarY: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const viewportElement = viewport.current;
    const toolbarElement = toolbar.current;
    if (!viewportElement || !toolbarElement) return;
    const observer = new ResizeObserver(() => {
      setViewportSize({ width: viewportElement.clientWidth, height: viewportElement.clientHeight });
      setToolbarSize({ width: toolbarElement.offsetWidth, height: toolbarElement.offsetHeight });
    });
    observer.observe(viewportElement);
    observer.observe(toolbarElement);
    return () => observer.disconnect();
  }, []);

  const position = clampToolbarPosition(
    storedPosition ?? {
      x: viewportSize.width / 2,
      y: viewportSize.height - toolbarSize.height / 2 - 104,
    },
    viewportSize,
    toolbarSize,
  );

  const stopCanvasEvent = (event: React.PointerEvent<HTMLDivElement>) => event.stopPropagation();
  const isFixture = product.fixtureType !== 'NONE';
  const lightOn = scene?.lighting.fixtures?.find((fixture) => fixture.itemId === item.id)?.on ?? true;

  return (
    <div ref={viewport} className="pointer-events-none absolute inset-0 z-[5]">
      <div
        ref={toolbar}
        className="pointer-events-auto absolute flex w-max -translate-x-1/2 -translate-y-1/2 flex-wrap items-center justify-center gap-1 rounded-lg border border-ink-200 bg-white/95 p-1 shadow-md backdrop-blur"
        style={{
          left: position.x,
          top: position.y,
          maxWidth: Math.max(0, viewportSize.width - 16),
        }}
        onPointerDown={stopCanvasEvent}
        onPointerMove={stopCanvasEvent}
        onPointerUp={stopCanvasEvent}
        onPointerCancel={stopCanvasEvent}
      >
        <button
          type="button"
          aria-label={t('editor.dragToolbar')}
          title={t('editor.dragToolbar')}
          // Not styled as a button (Figma/TradingView toolbar): no rounded hover fill, just the grab
          // cursor and a subtle colour shift; the touch target stays 32×32 (size-8), the visible glyph
          // is smaller. The right border doubles as the separator from the first real button.
          className="flex size-8 shrink-0 touch-none cursor-grab items-center justify-center border-r border-ink-200 text-ink-500 hover:text-ink-700 active:cursor-grabbing"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            dragStart.current = {
              x: event.clientX,
              y: event.clientY,
              toolbarX: position.x,
              toolbarY: position.y,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            event.stopPropagation();
            if (!dragStart.current) return;
            setToolbarPosition(
              clampToolbarPosition(
                {
                  x: dragStart.current.toolbarX + event.clientX - dragStart.current.x,
                  y: dragStart.current.toolbarY + event.clientY - dragStart.current.y,
                },
                viewportSize,
                toolbarSize,
              ),
            );
          }}
          onPointerUp={(event) => {
            event.stopPropagation();
            dragStart.current = null;
            event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onPointerCancel={(event) => {
            event.stopPropagation();
            dragStart.current = null;
          }}
        >
          <GripVertical className="size-3.5" />
        </button>
        {item.anchor !== 'WALL' && (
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
        {(item.anchor === 'WALL' || item.anchor === 'CEILING') && isHeightAdjustable(product) && (
          <HeightInput item={item} product={product} />
        )}
        {availableVariants(product).length > 0 && (
          <ToolbarButton label={t('editor.variant')} onClick={() => openSheet('variant')}>
            <Palette className="size-4" />
          </ToolbarButton>
        )}
        {isFixture && (
          <ToolbarButton
            label={t('editor.toggleLight')}
            pressed={lightOn}
            onClick={() => setFixtureLight(item.id, { on: !lightOn })}
          >
            {lightOn ? <Lightbulb className="size-4" /> : <LightbulbOff className="size-4" />}
          </ToolbarButton>
        )}
        {product.fixtureType === 'SPOT' && <SpotAngleInput item={item} scene={scene} />}
        {product.fixtureType === 'SPOT' && maxRecess(product) > 0 && (
          <SpotRecessInput item={item} product={product} scene={scene} />
        )}
        <ToolbarButton label={t('editor.replace')} onClick={() => startReplace(item.id)}>
          <Repeat2 className="size-4" />
        </ToolbarButton>
        <ToolbarButton label={t('editor.delete')} onClick={() => removeItem(item.id)} danger>
          <Trash2 className="size-4" />
        </ToolbarButton>
      </div>
    </div>
  );
}

function clampToolbarPosition(
  position: { x: number; y: number },
  viewport: { width: number; height: number },
  toolbar: { width: number; height: number },
) {
  const margin = 8;
  const xLimit = viewport.width / 2 - toolbar.width / 2 - margin;
  const yLimit = viewport.height / 2 - toolbar.height / 2 - margin;
  return {
    x:
      viewport.width / 2 +
      Math.max(
        -Math.max(0, xLimit),
        Math.min(Math.max(0, xLimit), position.x - viewport.width / 2),
      ),
    y:
      viewport.height / 2 +
      Math.max(
        -Math.max(0, yLimit),
        Math.min(Math.max(0, yLimit), position.y - viewport.height / 2),
      ),
  };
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
        className="w-11 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        °
      </span>
    </div>
  );
}

function HeightInput({ item, product }: { item: PlacedItem; product: EditorProduct }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const setItemHeight = useEditorStore((s) => s.setItemHeight);
  const [draft, setDraft] = useState(() => displayCentimetres(item.position.y));
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);
  const size = geometricSize(product);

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
    <div className="flex h-8 items-center rounded-md border border-ink-200 px-2 text-ink-700">
      <input
        ref={input}
        type="number"
        inputMode="decimal"
        step="any"
        min={0}
        max={
          Math.max(
            0,
            (room ? ceilingElevationAt(room, item.position.x, item.position.z) : size.height) -
              size.height,
          ) * 100
        }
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
        className="w-12 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        cm
      </span>
    </div>
  );
}

function SpotAngleInput({ item, scene }: { item: PlacedItem; scene: SceneDocument | null }) {
  const { t } = useTranslation();
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const storedAngle =
    scene?.lighting.fixtures?.find((f) => f.itemId === item.id)?.angle ?? SPOT_DEFAULT_ANGLE_DEG;
  const [draft, setDraft] = useState(() => String(storedAngle));
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);

  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(String(storedAngle));
  }, [storedAngle]);

  const commit = () => {
    if (!edited.current) {
      setDraft(String(storedAngle));
      return;
    }
    edited.current = false;
    const raw = draft.trim();
    const degrees = raw ? Number(raw.replace(',', '.')) : NaN;
    if (Number.isFinite(degrees)) setFixtureLight(item.id, { angle: degrees });
    setDraft(String(storedAngle));
  };

  return (
    <div className="flex h-8 items-center rounded-md border border-ink-200 px-2 text-ink-700">
      <input
        ref={input}
        type="number"
        inputMode="decimal"
        step="any"
        min={10}
        max={90}
        aria-label={t('editor.spotAngle')}
        title={t('editor.spotAngle')}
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
            setDraft(String(storedAngle));
            event.currentTarget.blur();
          }
        }}
        className="w-11 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        °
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
  const stored = scene ? recessOf(scene, item.id, product) : 0;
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
        max={Math.round(maxRecess(product) * 100)}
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
        className="w-10 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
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

function ToolbarButton({
  label,
  onClick,
  children,
  danger,
  pressed,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      onClick={onClick}
      className={
        danger
          ? 'flex size-8 items-center justify-center rounded-md text-danger-600 hover:bg-danger-50'
          : 'flex size-8 items-center justify-center rounded-md text-ink-700 hover:bg-ink-100'
      }
    >
      {children}
    </button>
  );
}

/**
 * NFR-REL-01: a CDN/asset failure degrades this item to its proxy instead of taking the
 * whole editor down. Class component because React error boundaries have no hook form.
 */
export class ModelErrorBoundary extends Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: unknown): void {
    console.warn('3D asset failed to load; showing proxy', error);
  }
  override render(): React.ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function variantColour(p: Props): string | null {
  const v = p.product.variants.find((v) => v.id === p.item.variantId);
  return v && v.type === 'COLOUR' && /^#([0-9a-f]{3}){1,2}$/i.test(v.value) ? v.value : null;
}

export function Model({
  url,
  variantValue,
  emitsLight = false,
  touch,
}: {
  url: string;
  variantValue: string | null;
  emitsLight?: boolean;
  touch: boolean;
}) {
  const gltf = useGLTF(url);
  // Clone per instance so the same product placed twice never shares mutable tint materials.
  const model = useMemo(() => {
    const cloned = gltf.scene.clone(true);
    // R3F raycasts every child of a draggable group on each pointer move. On touch, the
    // bounding box below handles picking without testing every triangle in every model.
    if (touch) cloned.raycast = () => false;
    const tints: { material: { color: Color }; original: Color }[] = [];
    cloned.traverse((o) => {
      const mesh = o as unknown as {
        isMesh?: boolean;
        name?: string;
        material?: ({ clone?: () => unknown; color?: Color } & Record<string, unknown>) | Array<{ clone?: () => unknown; color?: Color }>;
        castShadow?: boolean;
        receiveShadow?: boolean;
      };
      if (mesh.isMesh) {
        mesh.castShadow = !emitsLight;
        mesh.receiveShadow = true;
        // A mesh literally named "Glow" (SPOT/LED_STRIP GLBs generated for task 11) is this
        // fixture's own light-emitting part: dim it to dark when the fixture is switched off,
        // instead of treating it like an ordinary tintable surface.
        const isGlow = mesh.name === 'Glow';
        const source = mesh.material;
        const clone = (material: { clone?: () => unknown; color?: Color }) => {
          const next = material.clone?.() as
            | ({ color?: Color } & Record<string, unknown>)
            | undefined;
          if (isGlow) {
            if (next && 'emissiveIntensity' in next) next.emissiveIntensity = emitsLight ? 1 : 0;
          } else if (next?.color) {
            tints.push({ material: next as { color: Color }, original: next.color.clone() });
          }
          return next ?? material;
        };
        if (Array.isArray(source)) (mesh as unknown as { material: unknown }).material = source.map(clone);
        else if (source) (mesh as unknown as { material: unknown }).material = clone(source);
      }
    });
    return { scene: cloned, tints };
  }, [gltf.scene, emitsLight, touch]);
  const transition = useRef<{ from: Color[]; to: Color[]; startedAt: number | null } | null>(null);
  const initialized = useRef<typeof model.scene | null>(null);
  // Loaded (or re-cloned) geometry changes what a static lamp shadow map should show.
  useEffect(() => {
    requestLampShadowRefresh();
  }, [model.scene]);

  useLayoutEffect(() => {
    const target = model.tints.map(({ original }) => (variantValue ? new Color(variantValue) : original.clone()));
    const immediate =
      initialized.current !== model.scene ||
      (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    initialized.current = model.scene;
    if (immediate) {
      model.tints.forEach(({ material }, index) => material.color.copy(target[index]!));
      transition.current = null;
      return;
    }
    transition.current = {
      from: model.tints.map(({ material }) => material.color.clone()),
      to: target,
      startedAt: null,
    };
  }, [model, variantValue]);

  useFrame(() => {
    const active = transition.current;
    if (!active) return;
    if (active.startedAt === null) active.startedAt = performance.now();
    const progress = Math.min(1, (performance.now() - active.startedAt) / 300);
    for (let index = 0; index < model.tints.length; index++)
      model.tints[index]!.material.color.copy(active.from[index]!).lerp(active.to[index]!, progress);
    if (progress === 1) transition.current = null;
  });
  return <primitive object={model.scene} />;
}

/**
 * Placeholder box. While a GLB loads it is a translucent block; products with no model show their
 * photo (or a generic silhouette + name) on the four sides so the room reads as furnished (FR-DSN-14).
 */
function Proxy({
  product,
  tone,
  emitsLight = false,
}: {
  product: EditorProduct;
  tone: 'loading' | 'placeholder';
  emitsLight?: boolean;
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
  }, [product.id, product.thumbnailUrl, tone]);

  // Box face order: +x, -x, +y (top), -y, +z (front), -z. Built as one array and passed whole:
  // six `attach="material-N"` children can leave holes in the mesh's material array, and a hole
  // makes three's Mesh.raycast throw ("reading 'side'"), which kills every pointer event, so the
  // item could not even be selected or dragged (task 52-A).
  const faces = useMemo(() => {
    if (!texture) return null;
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
  useEffect(() => () => faces?.forEach((m) => m.dispose()), [faces]);
  if (!faces)
    return (
      <mesh key="plain-proxy" position={[0, size.height / 2, 0]} castShadow={!emitsLight}>
        <boxGeometry args={[size.width, size.height, size.depth]} />
        <meshStandardMaterial
          color={tone === 'loading' ? '#d9d2c8' : '#c9b9a0'}
          roughness={0.9}
          transparent
          opacity={tone === 'loading' ? 0.6 : 0.95}
        />
      </mesh>
    );
  return (
    <mesh key="textured-proxy" position={[0, size.height / 2, 0]} castShadow={!emitsLight} material={faces}>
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
  return (
    <mesh position={[0, 0.006, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[0, 1, 4]} />
      <meshBasicMaterial visible={false} />
      <mesh>
        <planeGeometry args={[size.width + pad * 2, size.depth + pad * 2]} />
        <meshBasicMaterial color={color} transparent opacity={0.28} depthWrite={false} />
      </mesh>
    </mesh>
  );
}

/** Selected = red, hovered-only = yellow (no matching design token; a plain, high-contrast hex).
 * Independent of the SelectionRing floor fill: a blocked/warned item keeps its red/amber decal and,
 * once selected, this same red outline — the two layers never fight over one colour. */
const SELECTED_OUTLINE_COLOR = '#b3261e';
const HOVERED_OUTLINE_COLOR = '#eab308';

function ItemOutline({ product, selected }: { product: EditorProduct; selected: boolean }) {
  const size = geometricSize(product);
  return (
    <mesh position={[0, size.height / 2, 0]} raycast={() => null}>
      <boxGeometry args={[size.width, size.height, size.depth]} />
      <meshBasicMaterial visible={false} />
      <Edges
        color={selected ? SELECTED_OUTLINE_COLOR : HOVERED_OUTLINE_COLOR}
        lineWidth={selected ? 2 : 1.5}
        renderOrder={20}
        depthTest={false}
        depthWrite={false}
        // drei's Line material defaults to opaque, which three.js draws in the opaque pass —
        // *before* the fading walls' transparent pass, so a wall drawn afterwards paints right
        // over this outline regardless of depthTest/renderOrder. Marking it transparent moves it
        // into the same (later) pass, where renderOrder actually keeps it on top.
        transparent
      />
    </mesh>
  );
}

/**
 * While a ceiling item is dragged, a ring on the floor straight below it shows where it is going:
 * the drag follows the floor point under the cursor (task 42), so this ring stays under the cursor.
 */
function FloorTargetMarker({ itemY }: { itemY: number }) {
  return (
    <group position={[0, -itemY + 0.008, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <mesh raycast={() => null}>
        <ringGeometry args={[0.1, 0.13, 40]} />
        <meshBasicMaterial color={SELECTED_OUTLINE_COLOR} transparent opacity={0.85} depthWrite={false} />
      </mesh>
      <mesh raycast={() => null}>
        <circleGeometry args={[0.025, 20]} />
        <meshBasicMaterial color={SELECTED_OUTLINE_COLOR} transparent opacity={0.85} depthWrite={false} />
      </mesh>
    </group>
  );
}

function SuspensionRod({
  item,
  product,
  ceilingHeight,
}: {
  item: PlacedItem;
  product: EditorProduct;
  ceilingHeight: number;
}) {
  const size = geometricSize(product);
  const gap = ceilingHeight - item.position.y - size.height;
  if (gap <= 0.005) return null;
  return (
    <mesh position={[0, size.height + gap / 2, 0]} raycast={() => null}>
      <cylinderGeometry args={[0.008, 0.008, gap, 8]} />
      <meshStandardMaterial color="#52525b" roughness={0.7} />
    </mesh>
  );
}

function VerticalHeightHandle({ item, product }: Pick<Props, 'item' | 'product'>) {
  const size = geometricSize(product);
  const { camera, gl } = useThree();
  const room = useEditorStore((s) => s.room);
  const setItemHeight = useEditorStore((s) => s.setItemHeight);
  const setDragging = useEditorStore((s) => s.setDragging);
  const setHoveredHandle = useEditorStore((s) => s.setHoveredHandle);
  const raycaster = useMemo(() => new Raycaster(), []);
  const drag = useRef<{
    plane: Plane;
    offsetY: number;
    startY: number;
    startClientY: number;
    screenFallback: boolean;
  } | null>(null);

  const finish = (e: ThreeEvent<PointerEvent>) => {
    if (!drag.current) return;
    e.stopPropagation();
    drag.current = null;
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    setDragging(false);
    // Pointer capture can suppress the native "out" this element would otherwise get on release.
    if (useEditorStore.getState().hoveredHandle === 'height') setHoveredHandle(null);
  };

  return (
    <mesh
      position={[0, size.height + 0.1, 0]}
      renderOrder={10}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.button !== 0 || !room) return;
        const wall =
          item.wallIndex === undefined ? undefined : wallsOf(room.floorPolygon)[item.wallIndex];
        const normal =
          item.anchor === 'WALL' && wall
            ? new Vector3(wall.inwardNormal[0], 0, wall.inwardNormal[1])
            : new Vector3(
                camera.position.x - item.position.x,
                0,
                camera.position.z - item.position.z,
              ).normalize();
        if (normal.lengthSq() < 1e-8) normal.set(0, 0, 1);
        const plane = new Plane().setFromNormalAndCoplanarPoint(
          normal,
          new Vector3(item.position.x, item.position.y + size.height + 0.1, item.position.z),
        );
        const hit = new Vector3();
        const screenFallback =
          Math.abs(e.ray.direction.dot(normal)) < 0.02 || !e.ray.intersectPlane(plane, hit);
        drag.current = {
          plane,
          offsetY: screenFallback ? 0 : item.position.y - hit.y,
          startY: item.position.y,
          startClientY: e.clientY,
          screenFallback,
        };
        (e.target as Element).setPointerCapture?.(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const state = drag.current;
        if (!state || !room) return;
        if (!useEditorStore.getState().dragging) {
          drag.current = null;
          return;
        }
        e.stopPropagation();
        const rect = gl.domElement.getBoundingClientRect();
        const ndc = {
          x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
          y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
        };
        raycaster.setFromCamera(ndc as never, camera);
        const hit = new Vector3();
        const y =
          !state.screenFallback && raycaster.ray.intersectPlane(state.plane, hit)
            ? hit.y + state.offsetY
            : state.startY +
              ((state.startClientY - e.clientY) * room.ceilingHeight) / Math.max(1, rect.height);
        setItemHeight(item.id, y);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onPointerOver={(e) => {
        e.stopPropagation();
        setHoveredHandle('height');
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        if (useEditorStore.getState().hoveredHandle === 'height') setHoveredHandle(null);
      }}
    >
      <cylinderGeometry args={[0.065, 0.065, 0.16, 12]} />
      {/* transparent: puts it in the same render pass as the fading walls so renderOrder can draw it on top. */}
      <meshBasicMaterial color="#c9643a" transparent depthTest={false} depthWrite={false} />
    </mesh>
  );
}

/**
 * Pointer drag on the floor plane (FLOOR/SURFACE), along the wall line (WALL) or the
 * ceiling plane (CEILING). Rotation is done from the toolbar / handle, not by dragging.
 */
function Draggable({
  item,
  product,
  editable,
  selected,
  touch,
  children,
}: Props & { touch: boolean; children: React.ReactNode }) {
  const group = useRef<Group>(null);
  const { camera, gl } = useThree();
  // 54-E: an item fixed to a wall or the ceiling fades with that surface (floor furniture never
  // does). Re-applied every frame while faded, since a re-render resets declarative opacities.
  // The selected one stays at least half visible, so what is being edited is clear.
  const faded = useRef(1);
  useFrame(() => {
    const g = group.current;
    if (!g) return;
    const alpha = selected ? Math.max(0.5, itemFadeAlpha(item)) : itemFadeAlpha(item);
    if (alpha === 1 && faded.current === 1) return;
    faded.current = alpha;
    applyItemFade(g, alpha);
  });
  const select = useEditorStore((s) => s.select);
  const moveItem = useEditorStore((s) => s.moveItem);
  const setDragging = useEditorStore((s) => s.setDragging);
  const setHoveredItem = useEditorStore((s) => s.setHoveredItem);
  const room = useEditorStore((s) => s.room);
  const size = geometricSize(product);

  // Frozen mid-drag (of this item, another item, or a handle) so the overlay does not jump around
  // while the pointer is busy elsewhere; only the frontmost item under the pointer gets it, via the
  // usual stopPropagation (a handle mounted over this same item stops its own event first).
  const onPointerOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (!editable || useEditorStore.getState().dragging) return;
    setHoveredItem(item.id);
  };
  const onPointerOut = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (!editable || useEditorStore.getState().dragging) return;
    if (useEditorStore.getState().hoveredItemId === item.id) setHoveredItem(null);
  };
  const dragState = useRef<{
    plane: Plane;
    offset: Vector3;
    grabHeight: number;
    /** Wall item: the wall `alongOffset` was measured on, and the grab point's distance from the item's centre along it. */
    wallIndex?: number;
    alongOffset: number;
  } | null>(null);
  const raycaster = useMemo(() => new Raycaster(), []);

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (!editable) return; // read-only modes (walkthrough) never change the selection
    select(item.id);
    if (e.button !== 0) return;
    const y = item.anchor === 'WALL' ? item.position.y : e.point.y;
    const plane = new Plane(new Vector3(0, 1, 0), -y);
    const hit = new Vector3();
    if (!e.ray.intersectPlane(plane, hit)) return;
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
    dragState.current = {
      plane,
      grabHeight: y - item.position.y,
      offset: new Vector3(item.position.x - hit.x, 0, item.position.z - hit.z),
      wallIndex: item.wallIndex,
      alongOffset,
    };
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDragging(true);
  };

  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    const d = dragState.current;
    if (!d || !room) return;
    // The safety-net effect (Viewport.tsx) can clear the global flag out from under a stale
    // local ref if this drag's own pointerup/cancel was missed; treat that as "drag over" too.
    if (!useEditorStore.getState().dragging) {
      dragState.current = null;
      return;
    }
    e.stopPropagation();
    const rect = gl.domElement.getBoundingClientRect();
    const ndc = {
      x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
    };
    raycaster.setFromCamera(ndc as never, camera);
    const hit = new Vector3();
    if (item.anchor === 'WALL') {
      // 1:1 with the cursor: follow the pointer on the wall face under it. Over the floor (or straight
      // down in a top view) no wall face is under the pointer and the floor-plane fallback below runs.
      const onWall = wallUnderRay(
        raycaster.ray,
        wallsOf(room.floorPolygon),
        room.ceilingHeight,
        size.depth,
      );
      if (onWall) {
        const wall = onWall.wall;
        if (wall.index !== d.wallIndex) {
          d.wallIndex = wall.index;
          d.alongOffset = 0; // a new wall: the item centres on the cursor
        }
        const t = Math.max(
          size.width / 2,
          Math.min(wall.length - size.width / 2, onWall.along + d.alongOffset),
        );
        moveItem(
          item.id,
          {
            x: round(wall.start[0] + wall.dir[0] * t + wall.inwardNormal[0] * (size.depth / 2)),
            y: item.position.y,
            z: round(wall.start[1] + wall.dir[1] * t + wall.inwardNormal[1] * (size.depth / 2)),
          },
          wall.index,
          { snap: false },
        );
        return;
      }
    }
    if (item.anchor === 'FLOOR' || item.anchor === 'SURFACE') {
      // Retain the grabbed height above the support surface, including raised platforms.
      const elevation = room.raisedAreas[0]?.elevation ?? 0;
      const raisedHit = new Vector3();
      const onRaised = elevation > 0 && raycaster.ray.intersectPlane(
        new Plane(new Vector3(0, 1, 0), -(elevation + d.grabHeight)), raisedHit,
      ) && floorElevationAt(room, raisedHit.x + d.offset.x, raisedHit.z + d.offset.z) === elevation;
      const level = (onRaised ? elevation : 0) + d.grabHeight;
      if (!raycaster.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), -level), hit)) return;
    } else if (item.anchor === 'CEILING') {
      if (!ceilingDragTarget(raycaster.ray, -d.plane.constant, hit)) return;
    } else if (!raycaster.ray.intersectPlane(d.plane, hit)) return;
    let x = hit.x + d.offset.x;
    let z = hit.z + d.offset.z;
    let wallIndex = item.wallIndex;
    if (item.anchor === 'WALL') {
      // Snap to the nearest wall: project onto it, keep depth/2 inside (FR-DSN-04).
      const walls = wallsOf(room.floorPolygon);
      let best = walls[0]!;
      let bestD = Infinity;
      for (const w of walls) {
        const t = Math.max(
          0,
          Math.min(w.length, (x - w.start[0]) * w.dir[0] + (z - w.start[1]) * w.dir[1]),
        );
        const px = w.start[0] + w.dir[0] * t;
        const pz = w.start[1] + w.dir[1] * t;
        const dd = Math.hypot(px - x, pz - z);
        if (dd < bestD) {
          bestD = dd;
          best = w;
        }
      }
      const t = Math.max(
        size.width / 2,
        Math.min(
          best.length - size.width / 2,
          (x - best.start[0]) * best.dir[0] + (z - best.start[1]) * best.dir[1],
        ),
      );
      x = best.start[0] + best.dir[0] * t + best.inwardNormal[0] * (size.depth / 2);
      z = best.start[1] + best.dir[1] * t + best.inwardNormal[1] * (size.depth / 2);
      wallIndex = best.index;
    }
    moveItem(item.id, { x: round(x), y: item.position.y, z: round(z) }, wallIndex, {
      snap: false,
    });
  };

  const onPointerUp = (e: ThreeEvent<PointerEvent>) => {
    if (!dragState.current) return;
    e.stopPropagation();
    dragState.current = null;
    (e.target as Element).releasePointerCapture?.(e.pointerId);
    // Keep wall attraction on drop, without pulling the grabbed point off the cursor mid-drag.
    if (item.anchor === 'FLOOR' && !e.altKey) {
      const current = useEditorStore.getState().scene?.items.find((i) => i.id === item.id);
      if (current) moveItem(item.id, current.position, current.wallIndex, { snap: true });
    }
    setDragging(false);
  };

  const rotation: [number, number, number] = [
    0,
    room ? placedItemRotationY(item, room.floorPolygon) : item.rotationY,
    0,
  ];

  return (
    <group
      ref={group}
      name={`placed-item-${item.id}`}
      position={[item.position.x, item.position.y, item.position.z]}
      rotation={rotation}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={(event) => {
        if (useEditorStore.getState().wallPick) event.stopPropagation();
      }}
    >
      {touch && (
        <mesh position={[0, size.height / 2, 0]}>
          <boxGeometry args={[size.width, size.height, size.depth]} />
          <meshBasicMaterial visible={false} />
        </mesh>
      )}
      {children}
    </group>
  );
}

const round = (n: number) => Math.round(n * 1000) / 1000;
