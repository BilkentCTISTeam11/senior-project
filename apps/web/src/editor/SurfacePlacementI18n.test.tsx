// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import tr from '../i18n/locales/tr.json';
import en from '../i18n/locales/en.json';
import { useEditorStore } from './editor.store';
import { SurfacePlacementUI } from './SurfacePlacementUI';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.unstubAllGlobals());
it.each(['tr', 'en'])('renders real %s delete copy and singular/plural guest text', async (lng) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const i18n = createInstance();
  await i18n
    .use(initReactI18next)
    .init({
      lng,
      resources: { tr: { translation: tr }, en: { translation: en } },
      interpolation: { escapeValue: false },
    });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    for (const count of [1, 2]) {
      const scene = emptyScene('r');
      scene.items = Array.from({ length: count }, (_, i) => ({
        id: 'guest' + i,
        productId: 'lamp',
        anchor: 'SURFACE',
        parentItemId: 'host',
        position: { x: 2, y: 1, z: 2 },
        rotationY: 0,
        assetVersion: 1,
        variantId: null,
        origin: 'MANUAL',
      }));
      act(() => {
        useEditorStore.setState({ scene, surfacePick: null, deleteTarget: 'host' });
        root.render(
          <I18nextProvider i18n={i18n}>
            <SurfacePlacementUI />
          </I18nextProvider>,
        );
      });
      expect(host.querySelectorAll('button')[1]!.textContent).toBe(lng === 'tr' ? 'Sil' : 'Delete');
      const copy =
        lng === 'tr'
          ? `Üzerindeki ${count} eşya da silinecek`
          : count === 1
            ? 'The item on it will also be deleted'
            : 'The 2 items on it will also be deleted';
      expect(host.textContent).toContain(copy);
      expect(host.textContent).not.toContain('common.delete');
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
