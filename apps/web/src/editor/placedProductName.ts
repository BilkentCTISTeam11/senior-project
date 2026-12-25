import { useEditorStore } from './editor.store';

/** The product name of an item in the open design; undefined when the editor does not know it. */
export function placedProductName(itemId: string): string | undefined {
  const { scene, products } = useEditorStore.getState();
  const item = scene?.items.find((i) => i.id === itemId);
  return item && products[item.productId]?.name;
}
