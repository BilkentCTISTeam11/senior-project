import { Bounds, ContactShadows, OrbitControls, useBounds, useGLTF } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import {
  Component,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box3,
  PMREMGenerator,
  Vector3,
  type BufferGeometry,
  type Group,
  type Material,
  type Object3D,
  type Texture,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  autoUpgradeArmed,
  createFitMeasure,
  hdReducer,
  INITIAL_HD_STATE,
  restartFitMeasure,
  shouldUpgrade,
  stepFitMeasure,
  upgradeThreshold,
  wantsHd,
} from './modelTier';

/**
 * CV2-15 Part B: the product 3D viewer shared by the product page modal and /embed/product. It opens on the 1024
 * derivative (`urls.initial`) and swaps to the 2048 primary (`urls.upgrade`) on a close-up (desktop, `autoUpgrade`) or
 * the HD button. The primary loads in a hidden layer, its textures are uploaded one per frame and its shaders compiled
 * against the real scene, then it replaces the derivative in one commit without a camera re-fit.
 * CV2-15c: the HD button is a toggle. Turning it off mounts the cached derivative hidden beside the visible primary,
 * shows it on its first frame, then unmounts and disposes the primary. An explicit choice disables the close-up trigger.
 */

export interface PreviewProduct {
  width: number;
  depth: number;
  height: number;
  asset: { glbUrl: string | null; mobileGlbUrl?: string | null } | null;
}

export type ModelTier = 'low' | 'high';

export interface ProductViewerCanvasProps {
  product: PreviewProduct;
  urls: { initial: string; upgrade: string | null };
  /** Close-up auto-upgrade (desktop). Touch browsers only get the HD button (CV2-15 owner Q2). */
  autoUpgrade: boolean;
  /** 'room': local lights + in-process RoomEnvironment (product page modal); 'none': lights only (/embed). */
  environment?: 'room' | 'none';
  onReady: () => void;
  onError: () => void;
  onTierChange?: (tier: ModelTier) => void;
  /** OrbitControls minimum distance; default 0.7 × the largest dimension (/embed). */
  minDistance?: number;
  /** Bounds fit margin; default 1.3 (/embed). */
  margin?: number;
  /** Where focus goes when the focused HD button disappears (e.g. the dialog's close button). */
  restoreFocus?: () => void;
}

export function LoadingBox({ product }: { product: PreviewProduct }) {
  return (
    <mesh name="loading-box" position={[0, product.height / 2, 0]}>
      <boxGeometry args={[product.width, product.height, product.depth]} />
      <meshBasicMaterial color="#83958b" wireframe />
    </mesh>
  );
}

/** A clone of the GLTF scene scaled to the product's largest dimension and stood on the floor at the origin. */
function useNormalisedModel(source: Object3D, product: PreviewProduct): Object3D {
  return useMemo(() => {
    const scene = source.clone(true);
    const box = new Box3().setFromObject(scene);
    const size = box.getSize(new Vector3());
    const actual = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(actual) || actual <= 0) throw new Error('Empty model');
    scene.scale.multiplyScalar(Math.max(product.width, product.depth, product.height) / actual);
    box.setFromObject(scene);
    const center = box.getCenter(new Vector3());
    scene.position.sub(new Vector3(center.x, box.min.y, center.z));
    scene.updateMatrixWorld(true);
    return scene;
  }, [source, product.width, product.depth, product.height]);
}

function ProductModel({
  url,
  product,
  fit = true,
  visible = true,
  onReady,
}: {
  url: string;
  product: PreviewProduct;
  /** Fit the camera to this model when it mounts. */
  fit?: boolean;
  /** False while it is prepared behind the still-visible primary (switching HD off). */
  visible?: boolean;
  onReady: () => void;
}) {
  // Meshopt is bundled by drei; no remote environment or decoder request is needed.
  const gltf = useGLTF(url, false, true);
  const bounds = useBounds();
  const model = useNormalisedModel(gltf.scene, product);
  const fitOnMount = useRef(fit);
  useLayoutEffect(() => {
    if (fitOnMount.current) bounds.refresh(model).reset().clip().fit();
  }, [bounds, model]);
  const announced = useRef(false);
  useFrame(() => {
    if (!announced.current) {
      announced.current = true;
      onReady();
    }
  });
  // Cached GLTF geometry/materials belong to useGLTF, not to this mounted clone.
  return (
    <group name="viewer-low-tier" visible={visible}>
      <primitive object={model} dispose={null} />
    </group>
  );
}

/** Every texture the object's materials reference, each once. */
function collectTextures(root: Object3D): Texture[] {
  const textures = new Set<Texture>();
  root.traverse((object) => {
    const material = (object as { material?: Material | Material[] }).material;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) {
      for (const value of Object.values(m)) {
        if ((value as Texture | null)?.isTexture) textures.add(value as Texture);
      }
    }
  });
  return [...textures];
}

/** Frees the GPU resources of a loaded GLTF scene (geometries, materials, textures), each once. */
function disposeObjectResources(root: Object3D): void {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  root.traverse((object) => {
    const mesh = object as { geometry?: BufferGeometry; material?: Material | Material[] };
    if (mesh.geometry) geometries.add(mesh.geometry);
    for (const m of Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : []) {
      materials.add(m);
    }
  });
  for (const texture of collectTextures(root)) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
}

export interface UpgradeLifecycle {
  /** Marks that an upgrade was requested (loading, hidden or swapped): release/unmount will dispose and evict it. */
  markStarted: () => void;
  /** Records the loaded high GLTF scene (owned by the useGLTF cache entry) for disposal. */
  setLoaded: (scene: Object3D) => void;
  /** False after unmount: stops the upload loop and the compile continuation. */
  alive: RefObject<boolean>;
  /**
   * CV2-15c: frees the current upgrade (dispose + evict) once the high model is no longer mounted, and re-arms the
   * lifecycle so a later `markStarted` starts a new cycle. No-op when nothing is started.
   */
  release: () => void;
  /** Final disposal (unmount, lost context): releases and never records again; idempotent. */
  disposeNow: () => void;
}

/**
 * @internal Exported for tests. Owns the 2048 model's lifetime. The low model is never touched: it stays cached and is shared with the editor.
 * Disposal on unmount waits a macrotask so a StrictMode unmount/remount cancels it; a `disposed` flag makes it final.
 * Each cycle (markStarted … release) disposes its scene and clears its cache entry exactly once.
 */
export function useUpgradeLifecycle(
  url: string | null,
  clear: (url: string) => void = (u) => useGLTF.clear(u),
): UpgradeLifecycle {
  const [fixed] = useState(() => ({ url, clear }));
  const started = useRef(false);
  const loaded = useRef<Object3D | null>(null);
  const alive = useRef(true);
  const disposed = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const release = useCallback(() => {
    if (!started.current || !fixed.url) return;
    started.current = false;
    const scene = loaded.current;
    loaded.current = null;
    if (scene) disposeObjectResources(scene);
    fixed.clear(fixed.url);
  }, [fixed]);
  const disposeNow = useCallback(() => {
    if (disposed.current) return;
    disposed.current = true;
    release();
  }, [release]);
  useEffect(() => {
    alive.current = true;
    if (pending.current !== null) {
      clearTimeout(pending.current);
      pending.current = null;
    }
    return () => {
      alive.current = false;
      pending.current = setTimeout(() => {
        pending.current = null;
        disposeNow();
      }, 0);
    };
  }, [disposeNow]);
  const markStarted = useCallback(() => {
    if (!disposed.current) started.current = true;
  }, []);
  const setLoaded = useCallback((scene: Object3D) => {
    // Only called by a mounted HighTier, so the scene is wanted: record it and (re-)arm the cycle so it is disposed even
    // if a release ran between the "on" press and this load. After the final disposal nothing is recorded: such a
    // scene is never mounted (the high subtree is gone and its cache entry was cleared), so it is garbage-collected
    // without ever having been uploaded to the GPU.
    if (disposed.current) return;
    started.current = true;
    loaded.current = scene;
  }, []);
  return useMemo(
    () => ({ markStarted, setLoaded, alive, release, disposeNow }),
    [markStarted, setLoaded, release, disposeNow],
  );
}

class ViewerBoundaryImpl extends Component<
  { children: ReactNode; onError: () => void },
  { failed: boolean }
> {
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
export { ViewerBoundaryImpl as ViewerBoundary };

/** Catches a failed 2048 load/parse; the viewer stays on the derivative and never reports an error. */
class UpgradeBoundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * @internal Exported for tests. The 2048 model, mounted hidden. Once loaded: one texture upload per frame, then
 * `compileAsync` against the real scene (so shader variants match the lights and environment), then `onPrewarmed`
 * swaps it in.
 */
export function HighTier({
  url,
  product,
  visible,
  alive,
  onLoaded,
  onPrewarmed,
  onFailed,
}: {
  url: string;
  product: PreviewProduct;
  visible: boolean;
  alive: RefObject<boolean>;
  onLoaded: (scene: Object3D) => void;
  onPrewarmed: () => void;
  onFailed: (error: unknown) => void;
}) {
  const gltf = useGLTF(url, false, true);
  const model = useNormalisedModel(gltf.scene, product);
  const group = useRef<Group>(null);
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const queue = useRef<Texture[] | null>(null);
  const compiling = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    onLoaded(gltf.scene);
    queue.current = collectTextures(model);
  }, [gltf.scene, model, onLoaded]);
  useFrame(() => {
    const pendingTextures = queue.current;
    if (!pendingTextures || compiling.current || !alive.current || !mounted.current) return;
    const next = pendingTextures.shift();
    if (next) {
      gl.initTexture(next);
      return;
    }
    const target = group.current;
    if (!target) return;
    compiling.current = true;
    gl.compileAsync(target, camera, scene).then(
      () => {
        if (alive.current && mounted.current) onPrewarmed();
      },
      (error: unknown) => {
        if (alive.current && mounted.current) onFailed(error);
      },
    );
  });
  return (
    <group ref={group} name="viewer-high-tier" visible={visible}>
      <primitive object={model} dispose={null} />
    </group>
  );
}

/** Latches a close-up: camera closer than `upgradeThreshold(fitted, minDistance)` after the fit has settled. */
function CloseUpTrigger({
  enabled,
  ready,
  onTrigger,
}: {
  enabled: boolean;
  ready: boolean;
  onTrigger: () => void;
}) {
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  const measure = useRef(createFitMeasure());
  const restart = useRef(false);
  const fired = useRef(false);
  // The first ready frame follows the initial fit; a resize makes `Bounds observe` refit, so re-measure then.
  useEffect(() => {
    if (ready) restart.current = true;
  }, [ready, width, height]);
  useFrame(({ camera, controls }) => {
    if (!enabled || fired.current) return;
    const orbit = controls as unknown as { target?: Vector3; minDistance?: number } | null;
    if (!orbit?.target || typeof orbit.minDistance !== 'number') return;
    const now = performance.now() / 1000;
    if (restart.current) {
      restart.current = false;
      restartFitMeasure(measure.current, now);
    }
    const distance = camera.position.distanceTo(orbit.target);
    stepFitMeasure(measure.current, now, distance);
    const fitted = measure.current.fitted;
    if (fitted !== null && shouldUpgrade(distance, upgradeThreshold(fitted, orbit.minDistance))) {
      fired.current = true;
      onTrigger();
    }
  });
  return null;
}

const ROOM_ENVIRONMENT_INTENSITY = 0.3;
/**
 * With the room environment supplying fill light, the direct lights are dimmed (and the ambient mostly dropped) so the
 * modal is not over-exposed. /embed ('none') keeps the original intensities exactly.
 */
const LIGHTS = {
  none: { ambient: 0.6, direct: 1 },
  room: { ambient: 0, direct: 0.6 },
} as const;

/** three's RoomEnvironment (MIT, built in-process) prefiltered once; no remote HDR request. */
function RoomLighting() {
  // Keyed by the context-restore count: a restored WebGL context gets a freshly prefiltered environment.
  const get = useThree((s) => s.get);
  useLayoutEffect(() => {
    const { gl, scene } = get();
    const pmrem = new PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const target = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    const previous = { environment: scene.environment, intensity: scene.environmentIntensity };
    scene.environment = target.texture;
    scene.environmentIntensity = ROOM_ENVIRONMENT_INTENSITY;
    return () => {
      if (scene.environment === target.texture) {
        scene.environment = previous.environment;
        scene.environmentIntensity = previous.intensity;
      }
      target.dispose();
    };
  }, [get]);
  return null;
}

export function ProductViewerCanvas(props: ProductViewerCanvasProps) {
  // A different model pair is a different viewer: its upgrade state and lifecycle start over.
  return <TieredViewer key={`${props.urls.initial}|${props.urls.upgrade ?? ''}`} {...props} />;
}

function TieredViewer({
  product,
  urls,
  autoUpgrade,
  environment = 'none',
  onReady,
  onError,
  onTierChange,
  minDistance,
  margin = 1.3,
  restoreFocus,
}: ProductViewerCanvasProps) {
  const { t } = useTranslation();
  const upgrade = urls.upgrade;
  const life = useUpgradeLifecycle(upgrade);
  const [ready, setReady] = useState(false);
  const [hd, dispatchHd] = useReducer(hdReducer, INITIAL_HD_STATE);
  /** The tier on screen; the other one may be mounted hidden while a switch is prepared. */
  const [shown, setShown] = useState<ModelTier>('low');
  /** The upgrade failed or the context was lost after it: stay on the derivative for this session. */
  const [upgradeOff, setUpgradeOff] = useState(false);
  const [restoreCount, setRestoreCount] = useState(0);
  /** Mirrors `hd` synchronously so handlers fired before the next commit see the latest choice. */
  const hdRef = useRef(hd);
  /** An upgrade was requested at least once: a later context loss recovers instead of failing. */
  const everUpgraded = useRef(false);
  const callbacks = useRef({ onReady, onError, onTierChange, restoreFocus });
  useLayoutEffect(() => {
    callbacks.current = { onReady, onError, onTierChange, restoreFocus };
  });

  const want = !!upgrade && wantsHd(hd) && !upgradeOff;
  const wantRef = useRef(want);
  useLayoutEffect(() => {
    wantRef.current = want;
  });
  const highShown = shown === 'high' && !upgradeOff;
  /** Mounted while wanted (loading/prewarming/shown) or while it stays visible during the switch back. */
  const highMounted = !!upgrade && !upgradeOff && (want || highShown);
  /** The derivative is mounted unless the primary is shown and still wanted; hidden while it is being prepared. */
  const lowMounted = !highShown || !want;
  const lowVisible = !highShown;
  /** A switch is in flight (going up or coming back): the toggle ignores presses. */
  const busy = want !== highShown;

  useEffect(() => {
    callbacks.current.onTierChange?.(highShown ? 'high' : 'low');
  }, [highShown]);

  // Once the primary is unmounted (switched off, failed), free it and its cache entry; a later "on" loads it again.
  // A layout effect runs inside the commit that unmounted it, so no click (and its markStarted) can land in between.
  useLayoutEffect(() => {
    if (!highMounted) life.release();
  }, [highMounted, life]);

  const startUpgrade = useCallback(() => {
    everUpgraded.current = true;
    life.markStarted();
  }, [life]);
  const toggleHd = useCallback(() => {
    if (!upgrade) return;
    if (!wantsHd(hdRef.current)) startUpgrade();
    hdRef.current = hdReducer(hdRef.current, 'toggle');
    dispatchHd('toggle');
  }, [upgrade, startUpgrade]);
  const closeUp = useCallback(() => {
    if (!upgrade || !autoUpgradeArmed(hdRef.current) || wantsHd(hdRef.current)) return;
    startUpgrade();
    hdRef.current = hdReducer(hdRef.current, 'closeUp');
    dispatchHd('closeUp');
  }, [upgrade, startUpgrade]);
  const stayLow = useCallback((error: unknown) => {
    console.warn(
      'Product viewer: high-detail model unavailable, keeping the standard model',
      error,
    );
    setUpgradeOff(true);
  }, []);
  const announcedReady = useRef(false);
  const lowReady = useCallback(() => {
    if (!announcedReady.current) {
      announcedReady.current = true;
      setReady(true);
      callbacks.current.onReady();
    }
    // Switching back: the derivative is mounted (hidden) beside the primary. It never flickers because its GLTF stays
    // resident (never cleared or disposed), so it mounts without suspending; now show it and drop the primary in one
    // commit.
    if (!wantRef.current) setShown('low');
  }, []);
  const prewarmed = useCallback(() => {
    if (wantRef.current) setShown('high');
  }, []);

  const extent = Math.max(product.width, product.depth, product.height);
  const lights = LIGHTS[environment];

  return (
    <>
      <Canvas
        dpr={[1, 1.5]}
        camera={{ position: [extent * 2, extent * 1.5, extent * 2], fov: 45 }}
        onCreated={({ gl }) => {
          const canvas = gl.domElement;
          const onLost = (event: Event) => {
            if (!everUpgraded.current) {
              canvas.removeEventListener('webglcontextlost', onLost);
              callbacks.current.onError();
              return;
            }
            // Lost after an upgrade (e.g. memory pressure): recover on the derivative and never upgrade again.
            event.preventDefault();
            life.disposeNow();
            setUpgradeOff(true);
          };
          canvas.addEventListener('webglcontextlost', onLost);
          // The PMREM render target died with the old context; rebuild the environment on the new one.
          canvas.addEventListener('webglcontextrestored', () => setRestoreCount((n) => n + 1));
        }}
      >
        <ambientLight intensity={lights.ambient} />
        <directionalLight position={[3, 5, 4]} intensity={2 * lights.direct} />
        <directionalLight position={[-4, 2, 1]} intensity={0.8 * lights.direct} />
        <directionalLight position={[1, 3, -4]} intensity={1.2 * lights.direct} />
        {environment === 'room' && <RoomLighting key={restoreCount} />}
        <OrbitControls
          makeDefault
          enableDamping
          enablePan={false}
          minPolarAngle={0.1}
          maxPolarAngle={Math.PI / 2 - 0.05}
          minDistance={minDistance ?? extent * 0.7}
          maxDistance={extent * 8}
        />
        <Bounds fit clip observe margin={margin} maxDuration={0.3}>
          <Suspense fallback={lowVisible ? <LoadingBox product={product} /> : null}>
            {lowMounted && (
              <ProductModel
                url={urls.initial}
                product={product}
                fit={!ready}
                visible={lowVisible}
                onReady={lowReady}
              />
            )}
          </Suspense>
          {highMounted && upgrade && (
            <UpgradeBoundary onError={stayLow}>
              <Suspense fallback={null}>
                <HighTier
                  url={upgrade}
                  product={product}
                  visible={highShown}
                  alive={life.alive}
                  onLoaded={life.setLoaded}
                  onPrewarmed={prewarmed}
                  onFailed={stayLow}
                />
              </Suspense>
            </UpgradeBoundary>
          )}
        </Bounds>
        <CloseUpTrigger
          enabled={autoUpgrade && !!upgrade && !upgradeOff && autoUpgradeArmed(hd)}
          ready={ready}
          onTrigger={closeUp}
        />
        <ContactShadows
          position={[0, -0.001, 0]}
          opacity={0.35}
          scale={extent * 4}
          blur={2.5}
          far={extent * 2}
          resolution={256}
        />
      </Canvas>
      {upgrade && ready && !upgradeOff && (
        <HdButton
          pressed={want}
          busy={busy}
          label={t('catalog.modelHdLabel')}
          text={want && !highShown ? t('catalog.modelHdLoading') : t('catalog.modelHd')}
          onPress={toggleHd}
          onGoneWhileFocused={() => callbacks.current.restoreFocus?.()}
        />
      )}
      <div
        role="status"
        aria-live="polite"
        data-testid="product-viewer-hd-status"
        style={visuallyHidden}
      >
        {upgradeOff
          ? ''
          : highShown && want
            ? t('catalog.modelHdDone')
            : want
              ? t('catalog.modelHdLoading')
              : !highShown && hd.mode === 'user-off'
                ? t('catalog.modelHdOff')
                : ''}
      </div>
    </>
  );
}

const visuallyHidden = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;

/**
 * ≥ 44 px toggle (`aria-pressed`); stays focusable while a switch is in flight (aria-disabled + aria-busy, presses
 * ignored here).
 */
function HdButton({
  pressed,
  busy,
  label,
  text,
  onPress,
  onGoneWhileFocused,
}: {
  pressed: boolean;
  busy: boolean;
  label: string;
  text: string;
  onPress: () => void;
  onGoneWhileFocused: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const gone = useRef(onGoneWhileFocused);
  useLayoutEffect(() => {
    gone.current = onGoneWhileFocused;
  });
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      // Runs before the node is removed: if it held focus, hand focus on instead of dropping it to <body>.
      if (button && button.ownerDocument.activeElement === button) gone.current();
    };
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      data-testid="product-viewer-hd"
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={() => {
        if (!busy) onPress();
      }}
      style={{
        position: 'absolute',
        top: 16,
        left: 16,
        minWidth: 44,
        minHeight: 44,
        padding: '0 16px',
        borderRadius: 22,
        border: pressed ? '2px solid #fff' : '1px solid rgba(255,255,255,0.35)',
        background: pressed ? 'rgb(36,54,45)' : 'rgba(36,54,45,0.85)',
        color: '#fff',
        font: '600 14px/1 system-ui, sans-serif',
        cursor: busy ? 'progress' : 'pointer',
        opacity: busy ? 0.8 : 1,
        transition: 'background 150ms ease, border-color 150ms ease',
      }}
    >
      {text}
    </button>
  );
}
