/**
 * PRO-V2-12 §5: the kinds of electrical points. `height` is the start value of a new point, in metres from the main finished floor of the room
 * to the middle of the plate. Every height is our default, to be changed per point.
 */
export type ElectricalGroup = 'SOCKET' | 'SWITCH' | 'DATA' | 'LIGHT';
interface KindFacts {
  group: ElectricalGroup;
  /** The DXF block of the kind on the sheet. */
  symbol: string;
  height: number;
  /** How many groups of lights it can switch; 0 for a point that is no switch. */
  switches: 0 | 1 | 2;
}

export const ELECTRICAL_KINDS = {
  SOCKET: { group: 'SOCKET', symbol: 'ELEKTRIK_PRIZ', height: 0.4, switches: 0 },
  SOCKET_DOUBLE: { group: 'SOCKET', symbol: 'ELEKTRIK_PRIZ_IKILI', height: 0.4, switches: 0 },
  SOCKET_WET: { group: 'SOCKET', symbol: 'ELEKTRIK_PRIZ_ISLAK_HACIM', height: 1.1, switches: 0 },
  SOCKET_WORKTOP: { group: 'SOCKET', symbol: 'ELEKTRIK_PRIZ_TEZGAH', height: 1.15, switches: 0 },
  SWITCH: { group: 'SWITCH', symbol: 'ELEKTRIK_ANAHTAR', height: 1.1, switches: 1 },
  SWITCH_DOUBLE: { group: 'SWITCH', symbol: 'ELEKTRIK_ANAHTAR_IKILI', height: 1.1, switches: 2 },
  SWITCH_TWO_WAY: { group: 'SWITCH', symbol: 'ELEKTRIK_ANAHTAR_VAVIYEN', height: 1.1, switches: 1 },
  SWITCH_CROSS: { group: 'SWITCH', symbol: 'ELEKTRIK_ANAHTAR_ARA_VAVIYEN', height: 1.1, switches: 1 },
  SWITCH_DIMMER: { group: 'SWITCH', symbol: 'ELEKTRIK_ANAHTAR_DIMER', height: 1.1, switches: 1 },
  TV: { group: 'DATA', symbol: 'ELEKTRIK_TV', height: 0.4, switches: 0 },
  DATA: { group: 'DATA', symbol: 'ELEKTRIK_DATA', height: 0.4, switches: 0 },
  WALL_LIGHT: { group: 'LIGHT', symbol: 'ELEKTRIK_APLIK', height: 1.9, switches: 0 },
} as const satisfies Record<string, KindFacts>;
export type ElectricalKind = keyof typeof ELECTRICAL_KINDS;

/** The facts of a kind; null for one this version does not know: it is kept, not drawn, and counted in a note. */
export const electricalKind = (kind: string): KindFacts | null => (Object.hasOwn(ELECTRICAL_KINDS, kind) ? ELECTRICAL_KINDS[kind as ElectricalKind] : null);
