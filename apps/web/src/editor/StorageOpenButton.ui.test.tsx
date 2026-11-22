// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

beforeEach(() => useStorageView.setState({ open: {}, order: [], motion: {}, announcement: null }));
afterEach(cleanup);

describe('StorageOpenButton', () => {
  it('is absent for an item without motion groups', () => {
    render(<StorageOpenButton itemId="w1" />);
    expect(screen.queryByTestId('storage-open-toggle')).toBeNull();
  });

  it('toggles the item with aria-pressed and the announcer speaks it', async () => {
    useStorageView.getState().register('w1', groups);
    render(
      <>
        <StorageOpenButton itemId="w1" />
        <StorageAnnouncer />
      </>,
    );
    const button = screen.getByTestId('storage-open-toggle');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    await act(async () => void (await new Promise((r) => setTimeout(r, 120))));
    expect(screen.getByTestId('storage-notice').textContent).toBe('editor.storage.announce.doorsOpened');
    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });
});
