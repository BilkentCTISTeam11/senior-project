/**
 * M9-1e-A §1 step 4 — chains per wall and band with their kitchen evidence, and the storage-cabinet joiner rule.
 */
import type { KitchenScanOptions, ReasonCode } from './types';
import type { ScanBox, ScanResult, Unmatched } from './scan';

export type Role = 'cabinet' | 'tall' | 'wall' | 'oven' | 'ovenTall' | 'dishwasher' | 'fridge';

export interface GroupBox extends ScanBox {
  role: Role;
  /** A storage cabinet that joined the chain by touching a kitchen member. */
  joiner: boolean;
}

export interface RunGroup {
  wall: number;
  kind: 'BASE' | 'WALL';
  boxes: GroupBox[];
}

const MIN_BOX_WIDTH = 0.27;

function roleOf(s: ScanBox): Role | ReasonCode {
  const { kind, band } = s;
  switch (kind) {
    case 'base':
    case 'tall':
    case 'storage':
      return band === 'BASE' ? 'cabinet' : band === 'TALL' && kind !== 'storage' ? 'tall' : 'BAND_AMBIGUOUS';
    case 'wall':
      return band === 'WALL' ? 'wall' : 'BAND_AMBIGUOUS';
    case 'oven':
      return band === 'BASE' ? 'oven' : band === 'TALL' ? 'ovenTall' : 'NO_TEMPLATE';
    case 'range':
      return band === 'BASE' ? 'oven' : 'NO_TEMPLATE';
    case 'dishwasher':
      return band === 'BASE' ? 'dishwasher' : 'BAND_AMBIGUOUS';
    case 'fridge':
      return band === 'TALL' ? 'fridge' : 'NO_TEMPLATE';
    default:
      return 'NO_TEMPLATE';
  }
}

const isRole = (v: Role | ReasonCode): v is Role =>
  ['cabinet', 'tall', 'wall', 'oven', 'ovenTall', 'dishwasher', 'fridge'].includes(v);

export function buildGroups(scan: ScanResult, o: KitchenScanOptions): { groups: RunGroup[]; unmatched: Unmatched[] } {
  const unmatched: Unmatched[] = [];
  const roleBoxes: GroupBox[] = [];
  for (const s of scan.attached) {
    const role = roleOf(s);
    if (!isRole(role)) {
      unmatched.push({ box: s.box, category: s.category, reasons: [s.kind === 'storage' ? 'NOT_KITCHEN' : role] });
      continue;
    }
    if ((role === 'cabinet' || role === 'tall' || role === 'wall') && s.box.width < MIN_BOX_WIDTH) {
      unmatched.push({ box: s.box, category: s.category, reasons: ['TOO_NARROW'] });
      continue;
    }
    roleBoxes.push({ ...s, role, joiner: false });
  }

  const key = (b: GroupBox) => `${b.wall}|${b.role === 'wall' ? 'WALL' : 'BASE'}`;
  const byGroup = new Map<string, GroupBox[]>();
  for (const b of roleBoxes) byGroup.set(key(b), [...(byGroup.get(key(b)) ?? []), b]);

  const groups: RunGroup[] = [];
  for (const [k, members] of [...byGroup.entries()].sort((x, y) => {
    const [xw, xk] = x[0].split('|') as [string, string];
    const [yw, yk] = y[0].split('|') as [string, string];
    return Number(xw) - Number(yw) || (xk < yk ? -1 : xk > yk ? 1 : 0);
  })) {
    const [wallText, kind] = k.split('|') as [string, 'BASE' | 'WALL'];
    const evidence = members.filter((m) => m.kind !== 'storage');
    const kept: GroupBox[] = [];
    for (const m of members) {
      if (m.kind !== 'storage') {
        kept.push(m);
        continue;
      }
      // A storage cabinet joins a run only by touching a kitchen member of it (the rule is geometric, not semantic).
      const touches = evidence.some((e) => Math.max(m.a - e.b, e.a - m.b) <= o.joinerGap);
      if (touches && kind === 'BASE') kept.push({ ...m, joiner: true });
      else unmatched.push({ box: m.box, category: m.category, reasons: ['NOT_KITCHEN'] });
    }
    if (!kept.some((m) => !m.joiner)) continue;
    groups.push({ wall: Number(wallText), kind, boxes: kept.sort((x, y) => x.a - y.a || (x.box.id < y.box.id ? -1 : 1)) });
  }
  return { groups, unmatched };
}
