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
/**
 * CV3-10-3 (owner Q3, 2026-12-01): the wall tool's two card families. `lambri` offers the SLAT and BOARD styles, `panel` ("Duvar paneli") FRAMED
 * and FLAT; the first style is where the card starts.
 */
export type WallFamily = 'lambri' | 'panel';

export interface CustomDesignType {
  key: string;
  group: CustomDesignGroup;
  /** `null`: not released yet ("yakında"). */
  tool: 'kitchen' | 'storage' | 'wall' | null;
  /** The storage tool's starting preset (a wardrobe card starts on the hinged type; the setup step offers the others). */
  preset?: StoragePresetKey;
  /** CV3-10-3: the wall tool's card family (`tool: 'wall'`). */
  wallFamily?: WallFamily;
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
  // CV3-10-3: Lambri = çıtalı / ahşap lambri (SLAT, BOARD), Duvar paneli = boiserie and flat panels (FRAMED, FLAT). TV duvarı is a preset inside
  // the tool (10-4), not a card.
  { key: 'wainscot', group: 'wall', tool: 'wall', wallFamily: 'lambri', flag: 'customStorage', cardArt: 'wainscot' },
  { key: 'wallPanel', group: 'wall', tool: 'wall', wallFamily: 'panel', flag: 'customStorage', cardArt: 'wallPanel' },
];

export interface CustomDesignFlags {
  customFurniture: boolean;
  customStorage: boolean;
  /**
   * CV3-10-3: `features.wallTreatments` AND `features.designWalls` (the tool writes WALL_ZONEs, which the API gates by both). Off: the wall cards
   * stay "yakında" exactly as before.
   */
  wallTool?: boolean;
}

/** The wall tool's styles per card family, the first being the card's starting style. */
export const WALL_FAMILY_STYLES = { lambri: ['SLAT', 'BOARD'], panel: ['FRAMED', 'FLAT'] } as const;

/** A card is released when its tool exists and, for the wall cards, the wall tool is on. */
export const toolReleased = (type: CustomDesignType, flags: Pick<CustomDesignFlags, 'wallTool'>): boolean => type.tool !== null && (type.tool !== 'wall' || flags.wallTool === true);

/** The cards a design may show: a storage type needs both flags (the custom-furniture one gates the whole tool family). */
export function visibleDesignTypes(flags: CustomDesignFlags): CustomDesignType[] {
  if (!flags.customFurniture) return [];
  return CUSTOM_DESIGN_TYPES.filter((type) => (type.flag === 'customStorage' ? flags.customStorage : true));
}

/** The hub is worth showing only when something besides the kitchen is on: with only the kitchen flag the entry opens the kitchen sheet as before. */
export const hubEnabled = (flags: CustomDesignFlags): boolean => visibleDesignTypes(flags).some((t) => t.group !== 'kitchen');
