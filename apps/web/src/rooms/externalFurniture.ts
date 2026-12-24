import type { TFunction } from 'i18next';
import type { PlanFurnitureItem } from '@keyif/scene-engine';

/** PRO-V1-8: the server marks an off-platform product and sends no label; the plan's vendor column and a deleted product's name are written here. */
export const labelExternalFurniture = (items: PlanFurnitureItem[], t: TFunction): PlanFurnitureItem[] =>
  items.map((item) => (item.external ? { ...item, name: item.name || t('editor.external.nameless'), vendorName: t('editor.external.vendor') } : item));
