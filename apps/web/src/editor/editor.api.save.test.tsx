// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { useSaveDesign } from './editor.api';

/** CV3-01a-2 review C-F4: a save keeps `features` in the design cache, and declares the scene capabilities. */
const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<object>()), api: mocks.api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('merges the save response into the cached design and sends X-Scene-Capabilities', async () => {
  const qc = new QueryClient();
  const scene = emptyScene('r');
  qc.setQueryData(['design', 'd'], { id: 'd', version: 1, scene, features: { customFurniture: true } });
  // An older API's save response carries no `features`.
  mocks.api.mockResolvedValue({ id: 'd', version: 2, scene });
  let mutate: ReturnType<typeof useSaveDesign>['mutateAsync'] | undefined;
  const Probe = () => {
    mutate = useSaveDesign('d').mutateAsync;
    return null;
  };
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<QueryClientProvider client={qc}><Probe /></QueryClientProvider>));
  await act(async () => void (await mutate!({ scene, baseVersion: 1 })));
  expect(qc.getQueryData(['design', 'd'])).toMatchObject({ version: 2, features: { customFurniture: true } });
  expect(mocks.api).toHaveBeenCalledWith('/designs/d', expect.objectContaining({ method: 'PUT', headers: { 'X-Scene-Capabilities': 'custom-furniture-v1,custom-furniture-v2,custom-furniture-v3,modular-v1,modular-v2,recess-ceiling-v1,curtain-layers-v1,skirting-v1,material-color-v1,design-zones-v1,design-walls-v1,design-wall-openings-v1,match-origin-v1,storage-shelf-v1,wall-treatments-v1,saved-cameras-v1,saved-cameras-v2,light-profiles-v1,light-lines-v1,external-products-v1,electrical-points-v1' } }));
  act(() => root.unmount());
  qc.clear();
});
