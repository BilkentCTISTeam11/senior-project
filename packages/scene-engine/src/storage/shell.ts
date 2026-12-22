import { type Part } from '../carcass/partFormat';

/**
 * Whether a part belongs to the storage shell (the carcass itself): it carries neither a `zone` (interior fittings: shelves, rods,
 * the top box floor) nor a `group` (drawer boxes and fronts carry SIDE/BOTTOM/BACK parts too). One rule for every reader of the
 * layout by role, so the fill and the motion code never disagree about which SIDE or BOTTOM is the carcass.
 */
export function isShellPart(p: Part): boolean {
  return p.zone === undefined && p.group === undefined;
}

/** The shell parts of one role. */
export function shellParts(parts: Part[], role: Part['role']): Part[] {
  return parts.filter((p) => p.role === role && isShellPart(p));
}
