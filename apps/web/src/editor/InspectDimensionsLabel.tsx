import { itemDims } from '@keyif/scene-engine';
import { dimsOf, useEditorStore } from './editor.store';
import { compositionOfItem } from './modularEditing';

/**
 * INS-00 3.2: the W x D x H label of the inspected item, in cm, from the item's own dimensions (`itemDims`: the product size, a
 * configured or stretched size included), never from the mesh. A composition shows the union of its members' footprint and the
 * tallest member. It sits under the exit pill (INS-5 adds the pill at the top centre); it takes no pointer.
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
    const composition = s.inspect.compositionId ? compositionOfItem(s.scene, target.id) : null;
    if (!composition) {
      const size = itemDims(target, dims);
      return size ? dimensionsInCm(size).join(' × ') : null;
    }
    const memberIds = new Set(composition.modules.map((m) => m.itemId));
    const sizes = s.scene.items.filter((item) => memberIds.has(item.id)).map((item) => itemDims(item, dims));
    const known = sizes.filter((size): size is NonNullable<typeof size> => size !== undefined);
    if (known.length === 0) return null;
    // Members of one group share an orientation in practice; the label is the sum of widths over the deepest and tallest.
    return dimensionsInCm({
      width: known.reduce((sum, size) => sum + size.width, 0),
      depth: Math.max(...known.map((size) => size.depth)),
      height: Math.max(...known.map((size) => size.height)),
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
