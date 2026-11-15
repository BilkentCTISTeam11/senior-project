import { CAPTURED_GROUP_PREFIX, renderExclude } from '../render/renderTags';
import { useThree } from '@react-three/fiber';
import { CAPTURE_PICK_LAYER } from './capturedPicking';
import { memo, Suspense, useEffect, useMemo } from 'react';
import { pickProxyTemplate, capturedYawToGlbFront, type ProxyTemplate } from '@keyif/scene-engine';
import type { CapturedObject } from '@keyif/scene-schema';
import { useProxyTemplates } from '../editor.api';
import { ModelErrorBoundary } from './ModelErrorBoundary';
import {
  chooseCapturedModel,
  fitCapturedProxy,
  fitGeneratedModel,
  generatedLoadElapsedMs,
  startGeneratedLoadClock,
  prepareCapturedProxy,
  prepareGeneratedModel,
} from './capturedProxyModel';
import { Edges, useGLTF } from '@react-three/drei';
import { useEditorStore } from '../editor.store';
import type { RoomDocument } from '@keyif/scene-schema';
import { capturedPickAllowed } from './capturedPicking';
import { capturedObjectBox } from './capturedObjects';
import { useCapturedDrag } from './useCapturedDrag';

/** Captured GLBs with a named box as their sole picking target. */
const NO_TEMPLATES: readonly ProxyTemplate[] = [];

function CapturedPickingLayer() {
  const raycaster = useThree((state) => state.raycaster);
  useEffect(() => {
    const previous = raycaster.layers.mask;
    raycaster.layers.enable(CAPTURE_PICK_LAYER);
    return () => {
      raycaster.layers.mask = previous;
    };
  }, [raycaster]);
  return null;
}

export const CapturedObjectsMesh = memo(function CapturedObjectsMesh({
  objects,
  editable = false,
  outlined,
}: {
  objects: RoomDocument['capturedObjects'];
  editable?: boolean;
  /** M9-7b S1b: the second boxes of one item (R5 twins): drawn as an outline only, still the real object for picking. */
  outlined?: ReadonlySet<string>;
}) {
  const query = useProxyTemplates();
  const templates = query.isError ? NO_TEMPLATES : (query.data ?? NO_TEMPLATES);
  return (
    <group name="captured-objects">
      <CapturedPickingLayer />
      {objects
        .filter((object) => object.visible)
        .map((object) => (
          <CapturedObjectTemplate
            key={object.id}
            object={object}
            templates={templates}
            editable={editable}
            outline={outlined?.has(object.id) === true}
          />
        ))}
    </group>
  );
});

const CapturedObjectTemplate = memo(function CapturedObjectTemplate({
  object,
  templates,
  editable,
  outline,
}: {
  object: CapturedObject;
  templates: readonly ProxyTemplate[];
  editable: boolean;
  outline: boolean;
}) {
  // Picking depends on identity, kind/anchor and size, never the dragged pose or colour.
  const { id, category, rawCategory, anchor, width, depth, height } = object;
  const template = useMemo(
    () =>
      pickProxyTemplate(
        {
          id,
          category,
          rawCategory,
          anchor,
          width,
          depth,
          height,
          position: { x: 0, y: 0, z: 0 },
          rotationY: 0,
          visible: true,
          userCorrected: false,
        },
        templates,
      ),
    [id, category, rawCategory, anchor, width, depth, height, templates],
  );
  return <CapturedObjectProxy object={object} template={outline ? undefined : template} editable={editable} outline={outline} />;
});

export const CapturedObjectProxy = memo(CapturedObjectProxyView);
export function CapturedObjectProxyView({
  object,
  template,
  editable,
  outline = false,
}: {
  object: CapturedObject;
  template?: ProxyTemplate;
  editable: boolean;
  outline?: boolean;
}) {
  const selected = useEditorStore((s) => s.selectedCapturedId === object.id);
  const select = useEditorStore((s) => s.selectCaptured);
  const dragHandlers = useCapturedDrag(object, editable);
  const box = capturedObjectBox(object);
  const choice = outline ? ({ kind: 'box' } as ReturnType<typeof chooseCapturedModel>) : chooseCapturedModel(object, template);
  const proxy = (
    <ModelErrorBoundary
      key={template ? `${template.id}:${template.glbUrl}` : 'box'}
      fallback={<CapturedBox object={object} outline={outline} />}
    >
      <Suspense fallback={<CapturedBox object={object} outline={outline} />}>
        {template ? (
          <CapturedProxy object={object} template={template} />
        ) : (
          <CapturedBox object={object} outline={outline} />
        )}
      </Suspense>
    </ModelErrorBoundary>
  );
  return (
    <group name={`${CAPTURED_GROUP_PREFIX}${object.id}`}>
      {choice.kind === 'generated' ? (
        // A generated GLB that fails to load falls back to the proxy template, then the box.
        <ModelErrorBoundary key={choice.url} fallback={proxy}>
          <Suspense fallback={<CapturedBox object={object} />}>
            <CapturedGenerated object={object} url={choice.url} fit={choice.fit} />
          </Suspense>
        </ModelErrorBoundary>
      ) : (
        proxy
      )}
      <mesh
        name={`captured-object-${object.id}`}
        {...renderExclude('pick-box')}
        position={box.position}
        rotation={box.rotation}
        layers-mask={1 << CAPTURE_PICK_LAYER}
        {...dragHandlers}
        onPointerOver={(e) => {
          const store = useEditorStore.getState();
          if (
            capturedPickAllowed(e, {
              editable,
              dragging: store.dragging,
              wallPick: store.wallPick,
            })
          )
            store.setHoveredCaptured(object.id);
        }}
        onPointerOut={() => {
          const store = useEditorStore.getState();
          if (store.hoveredCapturedId === object.id) store.setHoveredCaptured(null);
        }}
        onClick={(e) => {
          const store = useEditorStore.getState();
          if (
            !capturedPickAllowed(e, {
              editable,
              dragging: store.dragging,
              wallPick: store.wallPick,
            })
          )
            return;
          e.stopPropagation();
          select(object.id);
        }}
      >
        <boxGeometry args={box.size} />
        <meshStandardMaterial colorWrite={false} depthWrite={false} />
        {selected && editable && <Edges color="#c9643a" raycast={() => {}} {...renderExclude('selection')} />}
      </mesh>
    </group>
  );
}

function CapturedBox({ object, outline = false }: { object: CapturedObject; outline?: boolean }) {
  const box = capturedObjectBox(object);
  return (
    <mesh position={box.position} rotation={box.rotation} raycast={() => null} {...renderExclude('proxy-box')}>
      <boxGeometry args={box.size} />
      {outline ? (
        // M9-7b S1b: the second box of one item is only a wire outline (the kept box carries the item).
        <meshBasicMaterial color="#808080" wireframe transparent opacity={0.5} depthWrite={false} />
      ) : (
        <meshStandardMaterial color={object.colorHex ?? '#808080'} transparent opacity={0.6} depthWrite={false} />
      )}
    </mesh>
  );
}
function CapturedProxy({ object, template }: { object: CapturedObject; template: ProxyTemplate }) {
  const gltf = useGLTF(template.glbUrl);
  const prepared = useMemo(
    () => prepareCapturedProxy(template.id, gltf.scene, object.colorHex),
    [template.id, gltf.scene, object.colorHex],
  );
  useEffect(() => prepared.retain(), [prepared]);
  const fit = fitCapturedProxy(prepared.bounds, object);
  return (
    <group
      position={[object.position.x, object.position.y, object.position.z]}
      rotation={[0, capturedYawToGlbFront(object.rotationY), 0]}
    >
      <primitive object={prepared.scene} position={fit.position} scale={fit.scale} />
    </group>
  );
}

function CapturedGenerated({
  object,
  url,
  fit: fitMode,
}: {
  object: CapturedObject;
  url: string;
  fit: 'UNIFORM' | 'BOX';
}) {
  const dev = import.meta.env.DEV;
  if (dev) startGeneratedLoadClock(url);
  const gltf = useGLTF(url);
  const prepared = useMemo(() => prepareGeneratedModel(gltf.scene), [gltf.scene]);
  useEffect(() => {
    if (dev)
      console.debug(`[generated-model] ${object.id} ${generatedLoadElapsedMs(url)} ms ${url}`);
  }, [dev, object.id, url]);
  const fit = fitGeneratedModel(prepared.bounds, object, fitMode);
  return (
    <group
      position={[object.position.x, object.position.y, object.position.z]}
      rotation={[0, capturedYawToGlbFront(object.rotationY), 0]}
    >
      <primitive object={prepared.scene} position={fit.position} scale={fit.scale} />
    </group>
  );
}
