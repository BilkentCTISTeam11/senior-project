// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { carcassLayout, storageMotion } from '@keyif/scene-engine';
import { MAX_OPEN_ITEMS, isEntryOpen, useStorageView } from './storageView.store';
import { storageCatalog, storageItem } from './three/storageTestKit';
import { configuredModulePlan } from './three/ConfiguredItemMesh';

const device = vi.hoisted(() => ({ touch: false }));
vi.mock('../lib/device', () => ({ isTouchFirst: () => device.touch, deviceTier: () => (device.touch ? 'touch' : 'desktop') }));
vi.mock('react-i18next', async (original) => ({ ...(await original<Record<string, unknown>>()), useTranslation: () => ({ t: (k: string) => k }) }));

const groupsOf = (seedKey: string) => {
  const item = storageItem(seedKey, 'x');
  const plan = configuredModulePlan(storageCatalog().get(`tpl-${seedKey}`), item.productId, item.config!)!;
  return storageMotion(carcassLayout(plan.input), plan.input.interior);
};
const s = () => useStorageView.getState();

beforeEach(() => {
  device.touch = false;
  useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null });
});

describe('storageView.store', () => {
  it('toggleItem opens every hinged door (not drawers), then closes', () => {
    const groups = groupsOf('gardirop-kapakli');
    s().register('a', groups);
    s().toggleItem('a');
    const open = Object.keys(s().open.a!.groups);
    expect(open.length).toBeGreaterThan(0);
    for (const key of open) expect(groups.find((g) => g.key === key)!.kind).toBe('HINGE');
    expect(s().announcement?.key).toBe('doorsOpened');
    s().toggleItem('a');
    expect(s().open.a).toBeUndefined();
    expect(s().announcement?.key).toBe('doorsClosed');
  });

  it('a sliding item exposes the next bay, then closes', () => {
    const groups = groupsOf('gardirop-surgulu');
    s().register('a', groups);
    const bays = [...new Set(groups.flatMap((g) => g.bays ?? []))].sort();
    for (const bay of bays) {
      s().toggleItem('a');
      expect(s().open.a!.exposedBay).toBe(bay);
    }
    s().toggleItem('a');
    expect(isEntryOpen(s().open.a)).toBe(false);
  });

  it('toggleGroup flips one door set or drawer; exposeZone opens exactly what uncovers the zone and marks it auto', () => {
    const groups = groupsOf('gardirop-kapakli');
    s().register('a', groups);
    const drawer = groups.find((g) => g.kind === 'PULL')!;
    s().toggleGroup('a', drawer.key);
    expect(s().open.a!.groups[drawer.key]).toBe(true);
    expect(s().announcement?.key).toBe('drawerOpened');
    s().closeAll();
    const door = groups.find((g) => g.kind === 'HINGE')!;
    s().exposeZone('a', door.zones[0]!);
    expect(s().open.a!.auto).toBe(true);
    expect(Object.keys(s().open.a!.groups)).toContain(door.key);
    s().closeAuto();
    expect(s().open.a).toBeUndefined();
  });

  it('exposeZone on an open zone closes what the editor had opened, and leaves a hand-opened item alone', () => {
    const groups = groupsOf('gardirop-kapakli');
    s().register('a', groups);
    const door = groups.find((g) => g.kind === 'HINGE')!;
    s().exposeZone('a', door.zones[0]!);
    expect(s().open.a).toBeDefined();
    s().exposeZone('a', 'b1z9');
    expect(s().open.a).toBeUndefined();
    s().toggleGroup('a', door.key);
    s().exposeZone('a', 'b1z9');
    expect(s().open.a).toBeDefined();
  });

  it('I2: a changed group set or a forgotten item drops the entry', () => {
    const groups = groupsOf('gardirop-kapakli');
    s().register('a', groups);
    s().toggleItem('a');
    s().register('a', groups);
    expect(s().open.a).toBeDefined();
    s().register('a', groups.slice(1));
    expect(s().open.a).toBeUndefined();
    s().toggleItem('a');
    s().forget('a');
    expect(s().open.a).toBeUndefined();
    expect(s().motion.a).toBeUndefined();
  });

  it('I3: 2 open items on phones, 6 on desktop, the oldest closes', () => {
    expect(MAX_OPEN_ITEMS).toEqual({ phone: 2, desktop: 6 });
    device.touch = true;
    const groups = groupsOf('gardirop-kapakli');
    for (const id of ['a', 'b', 'c']) {
      s().register(id, groups);
      s().toggleItem(id);
    }
    expect(s().order).toEqual(['b', 'c']);
  });

  it('is not persisted: nothing is written to web storage', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    s().register('a', groupsOf('gardirop-kapakli'));
    s().toggleItem('a');
    expect(set).not.toHaveBeenCalled();
  });
});
