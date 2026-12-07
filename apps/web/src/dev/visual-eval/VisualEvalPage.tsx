import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useState } from 'react';
import { OrthographicCamera, PerspectiveCamera, type Camera } from 'three';
import { SceneDocumentSchema, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../../editor/editor.store';
import { product } from '../../editor/recessTestKit';
import { Lights } from '../../editor/three/Lights';
import { RoomShell } from '../../editor/three/RoomShell';
import { CatalogueProxy } from './CatalogueProxy';
import { viewFor, categoryColor, type EvalView } from './camera';

/**
 * S4.5 Phase D dev-only review renderer (`/dev/visual-eval?pair=<id>&side=L|R&view=persp|top`, only with `vite dev`).
 * Real RoomShell and Lights; items are plain boxes coloured by product category (box geometry only, preregistration section 7).
 * Data comes from `/visual-eval-data.json` (a stripped export of the exact candidate scenes; it carries no algorithm roles and the
 * answer key is never loaded). The camera is derived from the room only, so both sides of a pair and all pairs of a room share it.
 */
interface EvalProduct { productId: string; category: string; width: number; depth: number; height: number; modelUrl?: string }
interface EvalEntry { id: string; room: RoomDocument; products: EvalProduct[]; left: SceneDocument; right: SceneDocument | null }
const W = 960, H = 640;

declare global { interface Window { __visualEval?: { ready: boolean; frames: number; error?: string; models?: Record<string, 'loaded' | 'fallback'>; expectedModels?: number; camera?: { view: EvalView; frame: number } } } }

function Rig({ view, room }: { view: EvalView; room: RoomDocument }) {
  const { camera, size, set } = useThree();
  useEffect(() => {
    const v = viewFor(room.floorPolygon as [number, number][], view, size.width, size.height);
    let cam: Camera;
    if (v.kind === 'persp') {
      const c = new PerspectiveCamera(v.fov, size.width / size.height, 0.05, 200);
      c.position.set(...v.eye); c.up.set(0, 1, 0); c.lookAt(...v.target); cam = c;
    } else {
      const c = new OrthographicCamera(-size.width / 2, size.width / 2, size.height / 2, -size.height / 2, 0.1, 100);
      c.zoom = v.zoom; c.position.set(...v.eye); c.up.set(0, 0, -1); c.lookAt(...v.target); c.updateProjectionMatrix(); cam = c;
    }
    cam.updateMatrixWorld();
    set({ camera: cam as Parameters<typeof set>[0] extends infer P ? (P extends { camera?: infer C } ? NonNullable<C> : never) : never });
    if (window.__visualEval?.models) window.__visualEval.camera = { view, frame: window.__visualEval.frames };
  }, [room, view, size.width, size.height, set]);
  void camera;
  return null;
}
function Counter() {
  useFrame(() => { if (window.__visualEval) window.__visualEval.frames++; });
  return null;
}
function Contents({ entry, scene, catalogue }: { entry: EvalEntry; scene: SceneDocument; catalogue: boolean }) {
  const room = useEditorStore((s) => s.room)!;
  const sc = useEditorStore((s) => s.scene)!;
  const products = useEditorStore((s) => s.products);
  const byId = useMemo(() => new Map(entry.products.map((p) => [p.productId, p])), [entry]);
  return (
    <>
      <color attach="background" args={['#cfd6dd']} />
      <Lights room={room} scene={sc} products={products} />
      <RoomShell room={room} scene={sc} />
      {scene.items.map((it) => {
        const p = byId.get(it.productId)!;
        const box = <mesh position={[0, p.height / 2, 0]} castShadow receiveShadow>
          <boxGeometry args={[p.width, p.height, p.depth]} />
          <meshStandardMaterial color={categoryColor(p.category)} roughness={0.85} />
        </mesh>;
        return <group key={it.id} position={[it.position.x, it.position.y, it.position.z]} rotation={[0, it.rotationY, 0]}>
          {catalogue && p.modelUrl ? <CatalogueProxy id={it.id} url={p.modelUrl} size={[p.width, p.height, p.depth]} fallback={box} /> : box}
        </group>;
      })}
    </>
  );
}

export function VisualEvalPage() {
  const q = new URLSearchParams(window.location.search);
  const catalogue = q.get('models') === 's51';
  const pairId = q.get('pair') ?? '', side = q.get('side') === 'R' ? 'R' : 'L', view: EvalView = q.get('view') === 'top' ? 'top' : 'persp';
  const [modelView, setModelView] = useState<EvalView>(view);
  useEffect(() => {
    if (!catalogue) return;
    const onView = (event: Event) => {
      const next = (event as CustomEvent<EvalView>).detail;
      if (next === 'persp' || next === 'top') setModelView(next);
    };
    window.addEventListener('renoda:visual-eval-view', onView);
    return () => window.removeEventListener('renoda:visual-eval-view', onView);
  }, [catalogue]);
  const [entry, setEntry] = useState<EvalEntry | null>(null);
  const [scene, setScene] = useState<SceneDocument | null>(null);
  useEffect(() => {
    window.__visualEval = { ready: false, frames: 0, ...(catalogue ? { models: {}, expectedModels: 0 } : {}) };
    fetch('/visual-eval-data.json')
      .then((r) => r.json())
      .then((all: Record<string, EvalEntry>) => {
        const e = all[pairId];
        if (!e) throw new Error(`unknown pair ${pairId}`);
        const raw = side === 'R' ? e.right : e.left;
        if (!raw) throw new Error('no such side');
        const parsed = SceneDocumentSchema.parse(raw);
        if (catalogue && window.__visualEval) {
          window.__visualEval.expectedModels = parsed.items.filter(({ productId }) => e.products.some((p) => p.productId === productId && p.modelUrl)).length;
        }
        const products = e.products.map((p) => product(p.productId, { anchorType: 'FLOOR', fixtureType: 'NONE', width: p.width, depth: p.depth, height: p.height, name: p.productId, asset: null, currentValidatedAsset: null, assetVersions: [] }));
        useEditorStore.setState({ cameraMode: 'ORBIT' });
        useEditorStore.getState().load({ designId: 'd', roomId: parsed.roomId, name: 'visual-eval', version: 1, room: e.room, scene: parsed, products });
        useEditorStore.setState({ selectedId: null });
        setEntry(e); setScene(parsed);
      })
      .catch((err: unknown) => { window.__visualEval = { ready: false, frames: 0, error: String(err) }; });
  }, [pairId, side, catalogue]);
  useEffect(() => {
    if (!entry) return;
    // ready = the wall fade of the room shell has settled (it eases over ~0.3 s); the harness waits for this flag.
    const startsAt = performance.now();
    const t = window.setInterval(() => {
      const status = window.__visualEval;
      if (!status || performance.now() - startsAt < 2500) return;
      if (Object.keys(status.models ?? {}).length < (status.expectedModels ?? 0)) return;
      status.ready = true;
      window.clearInterval(t);
    }, 100);
    return () => window.clearInterval(t);
  }, [entry]);
  if (!entry || !scene) return <div data-testid="visual-eval-loading" />;
  return (
    <div style={{ width: W, height: H }} data-testid="visual-eval">
      <Canvas shadows dpr={1} gl={{ preserveDrawingBuffer: true, antialias: true }} style={{ width: W, height: H }} camera={{ position: [0, 5, 0] }}>
        <Rig view={catalogue ? modelView : view} room={entry.room} />
        <Contents entry={entry} scene={scene} catalogue={catalogue} />
        <Counter />
      </Canvas>
    </div>
  );
}
