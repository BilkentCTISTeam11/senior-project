// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { carcassLayout, storageMotion } from '@keyif/scene-engine';
import { StorageAnnouncer } from './StorageAnnouncer';
import { StorageOpenButton } from './StorageOpenButton';
import { useStorageView } from './storageView.store';
import { configuredModulePlan } from './three/ConfiguredItemMesh';
import { storageCatalog, storageItem } from './three/storageTestKit';

vi.mock('../lib/device', () => ({ isTouchFirst: () => false, deviceTier: () => 'desktop' }));
vi.mock('react-i18next', async (original) => ({ ...(await original<Record<string, unknown>>()), useTranslation: () => ({ t: (k: string) => k }) }));

const item = storageItem('gardirop-kapakli', 'w1');
const plan = configuredModulePlan(storageCatalog().get(item.productId), item.productId, item.config!)!;
const groups = storageMotion(carcassLayout(plan.input), plan.input.interior);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
const mount = async (node: React.ReactNode) => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(node));
};
const toggle = () => container.querySelector<HTMLButtonElement>('[data-testid="storage-open-toggle"]');

beforeEach(() => useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null }));
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('StorageOpenButton', () => {
  it('is absent for an item without motion groups', async () => {
    await mount(<StorageOpenButton itemId="w1" />);
    expect(toggle()).toBeNull();
  });

  it('toggles the item with aria-pressed and the announcer speaks it', async () => {
    useStorageView.getState().register('w1', groups);
    await mount(
      <>
        <StorageOpenButton itemId="w1" />
        <StorageAnnouncer />
      </>,
    );
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    await act(async () => toggle()!.click());
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    expect(container.querySelector('[data-testid="storage-notice"]')!.textContent).toBe('editor.storage.announce.doorsOpened');
    await act(async () => toggle()!.click());
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
  });

  it('names what it opens: doors, drawers or panels', async () => {
    const g = (kind: 'HINGE' | 'PULL' | 'SLIDE') => [{ key: 'g', kind, partKeys: [], zones: [] }];
    for (const [kind, noun] of [['HINGE', 'doors'], ['PULL', 'drawers'], ['SLIDE', 'panels']] as const) {
      useStorageView.getState().register('n1', g(kind));
      await mount(<StorageOpenButton itemId="n1" />);
      expect(toggle()!.getAttribute('aria-label')).toBe(`editor.storage.openLabel.${noun}`);
      await act(async () => root.unmount());
      container.remove();
    }
    useStorageView.getState().register('n1', g('HINGE'));
    await mount(<StorageOpenButton itemId="n1" />);
  });

  it('a sliding wardrobe with drawer bays still opens panels; a hinged leaf with drawers opens doors', async () => {
    const mixed = (...kinds: ('HINGE' | 'PULL' | 'SLIDE')[]) => kinds.map((kind, i) => ({ key: `g${i}`, kind, partKeys: [], zones: [] }));
    for (const [kinds, noun] of [[['SLIDE', 'PULL', 'SLIDE'], 'panels'], [['HINGE', 'PULL'], 'doors']] as const) {
      useStorageView.getState().register('n2', mixed(...kinds));
      await mount(<StorageOpenButton itemId="n2" />);
      expect(toggle()!.getAttribute('aria-label')).toBe(`editor.storage.openLabel.${noun}`);
      await act(async () => root.unmount());
      container.remove();
    }
    await mount(<StorageOpenButton itemId="n2" />);
  });
});
