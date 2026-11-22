/**
 * CV3-09 §7.1 (09h) — the registry of the "Özel tasarım" hub. A client constant in v1 (CV3-CD-00 §3 sketched a server list, which can
 * replace it without a UI change): one entry per card with its group, the tool it opens, its feature flag and its card art (a glyph key).
 * A card shows only when its flag is on; types nobody has built yet are "yakında" cards of the same list.
 */
import type { StoragePresetKey } from './storage';

export type CustomDesignGroup = 'kitchen' | 'storage' | 'wall';
/** `customFurniture`: `features.customFurniture`; `customStorage`: needs that one and `features.customStorage`. */
export type CustomDesignFlag = 'customFurniture' | 'customStorage';
export type CustomDesignArt = 'kitchen' | 'wardrobe' | 'bookcase' | 'tv' | 'vestiyer' | 'wallPanel' | 'wainscot';

export interface CustomDesignType {
  key: string;
  group: CustomDesignGroup;
  /** `null`: not released yet ("yakında"). */
  tool: 'kitchen' | 'storage' | null;
  /** The storage tool's starting preset (a wardrobe card starts on the hinged type; the setup step offers the others). */
  preset?: StoragePresetKey;
  flag: CustomDesignFlag;
  cardArt: CustomDesignArt;
}

export const CUSTOM_DESIGN_GROUPS: readonly CustomDesignGroup[] = ['kitchen', 'storage', 'wall'];

export const CUSTOM_DESIGN_TYPES: readonly CustomDesignType[] = [
  { key: 'kitchen', group: 'kitchen', tool: 'kitchen', flag: 'customFurniture', cardArt: 'kitchen' },
  { key: 'wardrobe', group: 'storage', tool: 'storage', preset: 'wardrobe-hinged', flag: 'customStorage', cardArt: 'wardrobe' },
  { key: 'bookcase', group: 'storage', tool: 'storage', preset: 'bookcase', flag: 'customStorage', cardArt: 'bookcase' },
  { key: 'tv', group: 'storage', tool: 'storage', preset: 'tv', flag: 'customStorage', cardArt: 'tv' },
  { key: 'vestiyer', group: 'storage', tool: 'storage', preset: 'vestiyer', flag: 'customStorage', cardArt: 'vestiyer' },
  { key: 'wallPanel', group: 'wall', tool: null, flag: 'customStorage', cardArt: 'wallPanel' },
  { key: 'wainscot', group: 'wall', tool: null, flag: 'customStorage', cardArt: 'wainscot' },
];

export interface CustomDesignFlags {
  customFurniture: boolean;
  customStorage: boolean;
}

/** The cards a design may show: a storage type needs both flags (the custom-furniture one gates the whole tool family). */
export function visibleDesignTypes(flags: CustomDesignFlags): CustomDesignType[] {
  if (!flags.customFurniture) return [];
  return CUSTOM_DESIGN_TYPES.filter((type) => (type.flag === 'customStorage' ? flags.customStorage : true));
}

/** The hub is worth showing only when something besides the kitchen is on: with only the kitchen flag the entry opens the kitchen sheet as before. */
export const hubEnabled = (flags: CustomDesignFlags): boolean => visibleDesignTypes(flags).some((t) => t.group !== 'kitchen');
