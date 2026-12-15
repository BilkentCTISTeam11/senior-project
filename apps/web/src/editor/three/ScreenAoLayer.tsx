import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { type PerspectiveCamera, type Scene, Vector2, type WebGLRenderer } from 'three';
import { deviceTier } from '../../lib/device';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import { useRenderUi } from '../render/renderUi.store';
import {
  closeScreenAoGate,
  disableScreenAoForSession,
  installScreenAoHooksIn,
  onScreenAoProducerChange,
  onScreenAoSessionChange,
  registerScreenAoProducer,
  renderLiveFrame,
  retainScreenAoHooks,
  screenAoActive,
  screenAoDisabledByQuery,
  screenAoHooksWanted,
  screenAoProducerOwner,
  screenAoSessionDisabled,
  screenAoSettings,
  screenAoSize,
  ScreenAoPerfGuard,
  writeScreenAoFrame,
} from './screenAo';
import { ScreenAoPass } from './screenAoPass';

/** Review item 4: AO target resizes wait until the canvas size has been stable this long. */
export const SCREEN_AO_RESIZE_DEBOUNCE_MS = 250;

const usePerspective = () => useThree((s) => !(s.camera as { isOrthographicCamera?: boolean }).isOrthographicCamera);

function halfFloatTargets(gl: WebGLRenderer): boolean {
  const extensions = (gl as Partial<WebGLRenderer>).extensions;
  if (!extensions || typeof extensions.has !== 'function') return false;
  return extensions.has('EXT_color_buffer_float') || extensions.has('EXT_color_buffer_half_float');
}

/**
 * S7-07e: contact shadows (forward GTAO) for the live canvas. Mounted inside the Canvas next to `BakedCamera`.
 *
 * - Desktop perspective canvases install the material hook in every mode, gate closed (review item 5).
 * - Desktop walkthrough (owner O1/O3), live loop running: `ScreenAoTakeover` renders the AO and then the scene.
 */
export function ScreenAoLayer() {
  const tier = useMemo(() => deviceTier(), []);
  const disabledByQuery = useMemo(() => screenAoDisabledByQuery(), []);
  const perspective = usePerspective();
  const hooks = screenAoHooksWanted(tier, perspective, disabledByQuery);
  return hooks ? <ScreenAoHooks tier={tier} disabledByQuery={disabledByQuery} /> : null;
}

function ScreenAoHooks({ tier, disabledByQuery }: { tier: 'desktop' | 'touch'; disabledByQuery: boolean }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const mode = useEditorStore((s) => s.cameraMode);
  const loopPaused = useRenderUi((s) => s.liveLoopPaused);
  const sessionDisabled = useSyncExternalStore(onScreenAoSessionChange, screenAoSessionDisabled, screenAoSessionDisabled);
  const supported = useMemo(() => halfFloatTargets(gl), [gl]);
  const [contextLost, setContextLost] = useState(false);

  useEffect(() => retainScreenAoHooks(), []);

  // Review item 10: three restores its own state after a context loss; the AO targets are dropped and recreated.
  useEffect(() => {
    const canvas = gl.domElement;
    if (!canvas?.addEventListener) return;
    const lost = () => setContextLost(true);
    const restored = () => setContextLost(false);
    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', restored);
    return () => {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
    };
  }, [gl]);

  // Before R3F's render each frame: new materials get the hook before their first compile.
  useFrame(() => {
    installScreenAoHooksIn(scene);
  });

  const active = screenAoActive({
    tier,
    mode,
    perspective: true,
    loopPaused,
    disabledByQuery,
    halfFloatTargets: supported,
    sessionDisabled,
    contextLost,
  });
  return active ? <ScreenAoTakeover /> : null;
}

/** The priority-1 render takeover: AO producer, then the scene (spec T2). Unmounting gives rendering back to R3F. */
function ScreenAoTakeover() {
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const [owner] = useState<object>(() => ({}));
  const owns = useSyncExternalStore(onScreenAoProducerChange, () => screenAoProducerOwner() === owner, () => false);

  useEffect(() => {
    const pass = new ScreenAoPass(scene as Scene, camera);
    const css = new Vector2();
    const buffer = new Vector2();
    const pending = { width: 0, height: 0, since: 0 };
    let checked = false;
    const unregister = registerScreenAoProducer((renderer, _scene, frameCamera) => {
      if (screenAoSessionDisabled()) return;
      if (!(frameCamera as PerspectiveCamera).isPerspectiveCamera) {
        closeScreenAoGate();
        return;
      }
      try {
        pass.camera = frameCamera;
        renderer.getSize(css);
        const size = screenAoSize(css.x, css.y);
        const now = performance.now();
        if (pass.width <= 1 || pass.height <= 1) pass.resize(size.width, size.height);
        else if (size.width !== pass.width || size.height !== pass.height) {
          if (size.width !== pending.width || size.height !== pending.height) Object.assign(pending, { ...size, since: now });
          else if (now - pending.since >= SCREEN_AO_RESIZE_DEBOUNCE_MS) pass.resize(size.width, size.height);
        }
        const settings = screenAoSettings(useBakeStore.getState().lightmapApplied);
        pass.setRadius(settings.radius);
        pass.produce(renderer);
        if (!checked) {
          checked = true;
          const context = renderer.getContext();
          for (const target of pass.targets) {
            renderer.setRenderTarget(target);
            if (context.checkFramebufferStatus(context.FRAMEBUFFER) !== context.FRAMEBUFFER_COMPLETE) throw new Error('incomplete AO framebuffer');
          }
        }
        renderer.setRenderTarget(null);
        renderer.getDrawingBufferSize(buffer);
        const perspective = frameCamera as PerspectiveCamera;
        writeScreenAoFrame({
          map: pass.gtaoMap,
          depth: pass.aoDepth,
          mapWidth: pass.width,
          mapHeight: pass.height,
          bufferWidth: buffer.x,
          bufferHeight: buffer.y,
          near: perspective.near,
          far: perspective.far,
          intensity: settings.intensity,
        });
      } catch (error) {
        renderer.setRenderTarget(null);
        disableScreenAoForSession(error instanceof Error ? error.message : 'producer error');
      }
    }, owner);
    return () => {
      unregister?.();
      closeScreenAoGate();
      pass.dispose();
    };
  }, [scene, camera, owner]);

  return owns ? <ScreenAoRender /> : null;
}

/** Mounted only by the instance that owns the producer (review item 6: one takeover at a time). */
function ScreenAoRender() {
  const guard = useMemo(() => new ScreenAoPerfGuard(), []);
  useEffect(() => guard.start(performance.now()), [guard]);
  useFrame(({ gl, scene, camera }) => {
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (guard.frame(performance.now(), hidden)) disableScreenAoForSession('slow frames');
    renderLiveFrame(gl, scene, camera);
  }, 1);
  return null;
}
