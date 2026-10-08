import type { RoomDocument } from '@keyif/scene-schema';
import { capturedObjectBox } from './capturedObjects';

/** Captured furniture remains a non-interactive obstacle; never a reconstructed mesh. */
export function CapturedObjectsMesh({ objects }: { objects: RoomDocument['capturedObjects'] }) {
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
              raycast={() => {}}
            >
              <boxGeometry args={box.size} />
              <meshStandardMaterial color="#808080" transparent opacity={0.4} depthWrite={false} />
            </mesh>
          );
        })}
    </group>
  );
}
