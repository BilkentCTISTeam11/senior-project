/**
 * CV3-09 §7.4 — which storage doors, drawers and sliding panels are open. **View state, not scene**: never persisted, never in
 * undo, never sent to the server, never an input to validation, collisions, snapping, walkway, cost or the save payload (I1).
 * A shared or reloaded design starts closed. Only `three/Storage*`, the storage UI (`Storage*`, the member toolbar and the
 * announcer) and this file may import it; `storageView.guard.test.ts` fails otherwise.
 *
 * The store learns an item's motion groups from the mesh that draws it (`register`), so the toolbar and the actions need no
 * engine call. Progress of an animation is not here either: it lives in the mesh's refs (§7.4), the store holds targets only.
 */
import { create } from 'zustand';
import type { MotionGroup } from '@keyif/scene-engine';
import { deviceTier } from '../lib/device';

/** I3: items in the open representation at once. */
export const MAX_OPEN_ITEMS = { phone: 2, desktop: 6 } as const;
/** Phones: a coarse pointer (the editor's one touch-first predicate, which the low-tier render budget follows too). */
export const maxOpenItems = (): number => (deviceTier() === 'touch' ? MAX_OPEN_ITEMS.phone : MAX_OPEN_ITEMS.desktop);

export interface StorageOpenEntry {
  /** Hinged leaves and drawers by group key; sliding panels are driven by `exposedBay` (the pose of `slidingPose`). */
  groups: Record<string, boolean>;
  exposedBay: number | null;
  /** Opened by the interior editor (selecting a zone): closed again when the module sheet closes. */
  auto?: boolean;
}

export type StorageAnnouncementKey = 'doorsOpened' | 'doorsClosed' | 'drawerOpened' | 'drawerClosed';

export interface StorageViewState {
  open: Record<string, StorageOpenEntry>;
  /** Open items, oldest first (I3). */
  order: string[];
  /** The motion groups of every mounted storage item (registered by the mesh). */
  motion: Record<string, readonly MotionGroup[]>;
  announcement: { seq: number; key: StorageAnnouncementKey } | null;

  register(itemId: string, groups: readonly MotionGroup[]): void;
  /** The item left the scene or the design was switched. */
  forget(itemId: string): void;
  /** All hinged doors (drawers when there are none); sliding: expose the next bay, then close. Anything open closes first. */
  toggleItem(itemId: string): void;
  /** One door set, one drawer or one sliding panel's bay. */
  toggleGroup(itemId: string, groupKey: string): void;
  /** Interior editor: open exactly what uncovers this zone. */
  exposeZone(itemId: string, zoneKey: string): void;
  closeAll(): void;
  closeAuto(): void;
}

export const isEntryOpen = (entry: StorageOpenEntry | undefined): boolean =>
  !!entry && (entry.exposedBay !== null || Object.values(entry.groups).some(Boolean));

const slideBays = (groups: readonly MotionGroup[]): number[] =>
  [...new Set(groups.filter((g) => g.kind === 'SLIDE').flatMap((g) => g.bays ?? []))].sort((a, b) => a - b);

/** Whether an entry still names groups and a bay that exist (I2: a changed group set closes the item). */
const entryFits = (entry: StorageOpenEntry, groups: readonly MotionGroup[]): boolean => {
  const keys = new Set(groups.map((g) => g.key));
  return Object.keys(entry.groups).every((k) => keys.has(k)) && (entry.exposedBay === null || slideBays(groups).includes(entry.exposedBay));
};

type Slice = Pick<StorageViewState, 'open' | 'order'>;

/** Sets or drops one entry and enforces the cap: opening beyond it closes the oldest open item(s) (their meshes animate shut). */
function withEntry(state: Slice, itemId: string, entry: StorageOpenEntry | null): Slice {
  const open = { ...state.open };
  let order = state.order.filter((id) => id !== itemId);
  if (entry && isEntryOpen(entry)) {
    open[itemId] = entry;
    order.push(itemId);
    const cap = maxOpenItems();
    while (order.length > cap) {
      const oldest = order.shift()!;
      delete open[oldest];
    }
  } else {
    delete open[itemId];
  }
  order = order.filter((id) => id in open);
  return { open, order };
}

let seq = 0;
const say = (key: StorageAnnouncementKey) => ({ announcement: { seq: ++seq, key } });

export const useStorageView = create<StorageViewState>()((set, get) => ({
  open: {},
  order: [],
  motion: {},
  announcement: null,

  register(itemId, groups) {
    set((s) => {
      const entry = s.open[itemId];
      const kept = entry && !entryFits(entry, groups) ? withEntry(s, itemId, null) : null;
      return { motion: { ...s.motion, [itemId]: groups }, ...(kept ?? {}) };
    });
  },

  forget(itemId) {
    set((s) => {
      if (!(itemId in s.motion) && !(itemId in s.open)) return s;
      const motion = { ...s.motion };
      delete motion[itemId];
      return { motion, ...withEntry(s, itemId, null) };
    });
  },

  toggleItem(itemId) {
    const s = get();
    const groups = s.motion[itemId];
    if (!groups?.length) return;
    const entry = s.open[itemId];
    const bays = slideBays(groups);
    if (isEntryOpen(entry)) {
      const next = entry!.exposedBay === null ? null : (bays.find((b) => b > entry!.exposedBay!) ?? null);
      if (entry!.exposedBay !== null && next !== null) {
        set({ ...withEntry(s, itemId, { ...entry!, exposedBay: next, auto: false }), ...say('doorsOpened') });
        return;
      }
      set({ ...withEntry(s, itemId, null), ...say('doorsClosed') });
      return;
    }
    if (bays.length) {
      set({ ...withEntry(s, itemId, { groups: {}, exposedBay: bays[0]! }), ...say('doorsOpened') });
      return;
    }
    const hinged = groups.filter((g) => g.kind === 'HINGE');
    const targets = hinged.length ? hinged : groups.filter((g) => g.kind === 'PULL');
    if (!targets.length) return;
    set({
      ...withEntry(s, itemId, { groups: Object.fromEntries(targets.map((g) => [g.key, true])), exposedBay: null }),
      ...say(hinged.length ? 'doorsOpened' : 'drawerOpened'),
    });
  },

  toggleGroup(itemId, groupKey) {
    const s = get();
    const group = s.motion[itemId]?.find((g) => g.key === groupKey);
    if (!group) return;
    const entry = s.open[itemId] ?? { groups: {}, exposedBay: null };
    if (group.kind === 'SLIDE') {
      const bay = group.bays?.[0];
      if (bay === undefined) return;
      const closing = entry.exposedBay !== null && !!group.bays?.includes(entry.exposedBay);
      set({ ...withEntry(s, itemId, { ...entry, exposedBay: closing ? null : bay, auto: false }), ...say(closing ? 'doorsClosed' : 'doorsOpened') });
      return;
    }
    const opening = !entry.groups[groupKey];
    const next: StorageOpenEntry = { ...entry, groups: { ...entry.groups, [groupKey]: opening }, auto: false };
    set({
      ...withEntry(s, itemId, next),
      ...say(group.kind === 'PULL' ? (opening ? 'drawerOpened' : 'drawerClosed') : opening ? 'doorsOpened' : 'doorsClosed'),
    });
  },

  exposeZone(itemId, zoneKey) {
    const s = get();
    const groups = (s.motion[itemId] ?? []).filter((g) => g.zones.includes(zoneKey));
    // An open zone (nothing in front of it): what the editor opened for the zone before closes; a user's own opening stays.
    if (!groups.length) {
      if (s.open[itemId]?.auto) set(withEntry(s, itemId, null));
      return;
    }
    const slide = groups.find((g) => g.kind === 'SLIDE');
    const entry: StorageOpenEntry = {
      groups: Object.fromEntries(groups.filter((g) => g.kind !== 'SLIDE').map((g) => [g.key, true])),
      exposedBay: slide?.bays?.[0] ?? null,
      auto: true,
    };
    set(withEntry(s, itemId, entry));
  },

  closeAll() {
    if (!get().order.length) return;
    set({ open: {}, order: [], ...say('doorsClosed') });
  },

  closeAuto() {
    set((s) => {
      const autos = s.order.filter((id) => s.open[id]?.auto);
      if (!autos.length) return s;
      return autos.reduce<Slice>((acc, id) => withEntry(acc, id, null), s);
    });
  },
}));
