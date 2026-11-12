import { itemDims } from '@keyif/scene-engine';
import { dimsOf, useEditorStore } from './editor.store';
import { runFade } from './runs';
import { inspectSubject } from './three/inspectRigPlan';

/**
 * INS-00 3.2: the W x D x H label of the inspected item, in cm, from the item's own dimensions (`itemDims`: the product size, a
 * configured or stretched size included), never from the mesh. A composition shows the extents of the union box of its members (a world-axis bounding box). It sits under the exit pill (INS-5 adds the pill at the top centre); it takes no pointer.
 */
export const dimensionsInCm = (size: { width: number; depth: number; height: number }): [number, number, number] => [
  Math.round(size.width * 100),
  Math.round(size.depth * 100),
  Math.round(size.height * 100),
];

export function InspectDimensionsLabel() {
  const text = useEditorStore((s) => {
    if (!s.inspect || !s.scene) return null;
    const dims = dimsOf(s.products);
    const target = s.scene.items.find((item) => item.id === s.inspect!.itemId);
    if (!target) return null;
    if (!s.inspect.compositionId) {
      const size = itemDims(target, dims);
      return size ? dimensionsInCm(size).join(' × ') : null;
    }
    // The union AABB of the members' oriented boxes (as the inspect fit sees it), so an L-shaped or turned group reads right.
    const subject = s.room ? inspectSubject(s.scene, s.room, dims, s.inspect, runFade(s.room, s.scene, s.templates)) : null;
    if (!subject) return null;
    return dimensionsInCm({
      width: subject.box.max[0] - subject.box.min[0],
      depth: subject.box.max[2] - subject.box.min[2],
      height: subject.box.max[1] - subject.box.min[1],
    }).join(' × ');
  });
  if (!text) return null;
  return (
    <div
      data-testid="inspect-dimensions"
      role="status"
      style={{
        position: 'absolute', left: '50%', transform: 'translateX(-50%)', top: 'calc(env(safe-area-inset-top, 0px) + 60px)', zIndex: 20,
        pointerEvents: 'none', padding: '4px 10px', borderRadius: 999, font: '500 13px/1.2 system-ui, sans-serif', whiteSpace: 'nowrap',
        background: 'rgba(20,20,20,0.7)', color: '#fff',
      }}
    >
      {text} cm
    </div>
  );
}
