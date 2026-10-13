import { Edges } from '@react-three/drei';
import { useEditorStore } from '../editor.store';
import type { RoomDocument } from '@keyif/scene-schema';
import { capturedPickAllowed } from './capturedPicking';
import { capturedObjectBox } from './capturedObjects';

/** Editable box proxies; drag is deferred to M8-12c. */
export function CapturedObjectsMesh({
  objects,
  editable = false,
}: {
  objects: RoomDocument['capturedObjects'];
  editable?: boolean;
}) {
  const selected = useEditorStore((s) => s.selectedCapturedId);
  const select = useEditorStore((s) => s.selectCaptured);
  return (
    <group name="captured-objects">
      {objects
        .filter((object) => object.visible)
        .map((object) => {
          const box = capturedObjectBox(object);
          return (
            <mesh
              key={object.id}
              name={`captured-object-${object.id}`}
              position={box.position}
              rotation={box.rotation}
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
              <meshStandardMaterial
                color={object.colorHex ?? '#808080'}
                transparent
                opacity={0.6}
                depthWrite={false}
              />
              {object.id === selected && editable && <Edges color="#c9643a" raycast={() => {}} />}
            </mesh>
          );
        })}
    </group>
  );
}
