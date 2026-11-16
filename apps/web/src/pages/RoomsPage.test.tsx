// @vitest-environment jsdom
import type * as ReactI18next from 'react-i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { COMPOSE_PARAM_MAX, encodeComposeDraft } from '@keyif/scene-schema';
import { RoomsPage } from './RoomsPage';
vi.mock('../rooms/FloorPlanSvg', () => ({ FloorPlanSvg: () => null }));
const data = vi.hoisted(() => ({ rooms: [] as unknown[], designs: [] as unknown[] }));
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { onboardingSeen: true, entitlements: {} } }) }));
vi.mock('../editor/editor.api', () => ({ fetchProductsBatch: async () => [{ name: 'Chair' }] }));
// MOD-9d: the public system read behind a hand-off that arrives without navigation state (sign-in redirect, embed, shared link).
const modularById = vi.hoisted(() => ({ calls: [] as string[], view: null as { system: { name: string; kind: string } } | null }));
vi.mock('../configurator/modular.api', () => ({
  fetchModularById: async (id: string) => { modularById.calls.push(id); if (!modularById.view) throw new Error('404'); return modularById.view; },
}));
vi.mock('react-i18next', async (importOriginal) => ({ ...await importOriginal<typeof ReactI18next>(), useTranslation: () => ({ t: (key: string, vars?: { name?: string; count?: number; system?: string }) =>
  key === 'placement.choose' ? `Choose where to place ${vars?.name}`
    : key === 'placement.chooseComposition' ? `Choose a room for the ${vars?.name} (${vars?.count} modules)`
      : key === 'placement.systemSofa' ? `${vars?.system} sofa`
        : key === 'placement.sofa' ? 'modular sofa'
          : key === 'modularStorage.placement.systemSofa' ? `${vars?.system} shelf system`
            : key === 'modularStorage.placement.sofa' ? 'modular shelf system' : key, i18n: {} }) }));
vi.mock('../rooms/homes.api', () => ({ useHomes: () => ({ data: undefined, isError: true }), useHome: () => ({ data: undefined }) }));
vi.mock('../rooms/rooms.api', () => ({
  useRooms: () => ({ data: data.rooms }), useDesigns: () => ({ data: data.designs }),
  useCreateDesign: () => ({}), useUpdateRoom: () => ({}), useRenameDesign: () => ({}),
  useDuplicateDesign: () => ({}), useDeleteRoom: () => ({}), useDeleteDesign: () => ({}),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it.each(['query', 'state'])('shows the product banner and preserves intent in the create-room link (%s)', async (source) => {
  const id = '0192f0a1-7c3e-7000-8000-000000000000';
  const router = createMemoryRouter([{ path: '/rooms', element: <RoomsPage /> }], { initialEntries: [{ pathname: '/rooms', search: source === 'query' ? `?place=${id}` : '', state: source === 'state' ? { placeProductId: id } : null }] });
  const element = document.createElement('div'); document.body.appendChild(element); const root = createRoot(element);
  await act(async () => { root.render(<RouterProvider router={router} />); });
  expect(element.textContent).toContain('Choose where to place Chair');
  expect([...element.querySelectorAll('a')].every((link) => link.getAttribute('href') === `/rooms/new?place=${id}`)).toBe(true);
  await act(async () => { element.querySelector('button')!.click(); });
  expect(element.textContent).not.toContain('Choose where to place');
  expect(router.state.location.state).toBeNull();
  act(() => root.unmount()); element.remove();
});

it.each([
  ['a compose draft', 'abc_DEF-123', '&compose=abc_DEF-123'],
  ['an over-long compose draft', 'x'.repeat(COMPOSE_PARAM_MAX + 1), ''],
])('carries %s into the editor link of a design next to place', async (_name, compose, suffix) => {
  const id = '0192f0a1-7c3e-7000-8000-000000000000';
  data.rooms = [{ id: 'r1', name: 'Salon', area: 20, ceilingHeight: 2.6, document: {}, designCount: 1 }];
  data.designs = [{ id: 'd1', roomId: 'r1', name: 'Tasarım', itemCount: 0, thumbnailUrl: null, updatedAt: '2026-01-01T00:00:00Z' }];
  const router = createMemoryRouter([{ path: '/rooms', element: <RoomsPage /> }], { initialEntries: [`/rooms?place=${id}&compose=${compose}`] });
  const element = document.createElement('div'); document.body.appendChild(element); const root = createRoot(element);
  await act(async () => { root.render(<RouterProvider router={router} />); });
  const hrefs = [...element.querySelectorAll('a')].map((link) => link.getAttribute('href')).filter((href) => href?.startsWith('/editor/'));
  expect(hrefs).toEqual([`/editor/d1?place=${id}${suffix}`]);
  // MOD-9d: the room-creation links keep the draft too (a user without a room still gets the whole group), under the same cap
  const creation = [...element.querySelectorAll('a')].map((link) => link.getAttribute('href')).filter((href) => href?.startsWith('/rooms/new'));
  expect(creation.length).toBeGreaterThan(0);
  expect(creation.every((href) => href === `/rooms/new?place=${id}${suffix}`)).toBe(true);
  act(() => root.unmount()); element.remove();
  data.rooms = []; data.designs = [];
});

describe('MOD-FIX-01 E: the banner of a configurator hand-off names the sofa', () => {
  const id = '0192f0a1-7c3e-7000-8000-000000000000';
  const compose = encodeComposeDraft({ s: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', r: 1, f: 'dove', m: [['laf-loveseat'], ['armless-loveseat'], ['raf-loveseat']] });
  const banner = async (search: string, state: unknown) => {
    const router = createMemoryRouter([{ path: '/rooms', element: <RoomsPage /> }], { initialEntries: [{ pathname: '/rooms', search, state }] });
    const element = document.createElement('div'); document.body.appendChild(element); const root = createRoot(element);
    await act(async () => { root.render(<RouterProvider router={router} />); });
    const text = element.textContent ?? '';
    act(() => root.unmount()); element.remove();
    return text;
  };

  it('uses the system name the configurator passes in the navigation state', async () => {
    expect(await banner(`?place=${id}&compose=${compose}`, { composeName: 'Bagley' })).toContain('Choose a room for the Bagley sofa (3 modules)');
  });

  it('MOD-9d: without navigation state the system the draft names is read: its name and kind fill the banner; a failed read keeps the generic wording', async () => {
    modularById.calls.length = 0;
    modularById.view = { system: { name: 'Iris CX', kind: 'STORAGE' } };
    expect(await banner(`?place=${id}&compose=${compose}`, null)).toContain('Choose a room for the Iris CX shelf system (3 modules)');
    expect(modularById.calls).toEqual(['0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d']);
    modularById.view = { system: { name: 'Bagley', kind: 'SOFA' } };
    expect(await banner(`?place=${id}&compose=${compose}`, null)).toContain('Choose a room for the Bagley sofa (3 modules)');
    // the configurator's own state needs no read
    modularById.calls.length = 0;
    expect(await banner(`?place=${id}&compose=${compose}`, { composeName: 'Bagley' })).toContain('Choose a room for the Bagley sofa (3 modules)');
    expect(modularById.calls).toEqual([]);
    modularById.view = null;
    expect(await banner(`?place=${id}&compose=${compose}`, null)).toContain('Choose a room for the modular sofa (3 modules)');
  });

  it('MOD-9c: a storage hand-off names the shelf system; an unknown kind keeps the sofa wording', async () => {
    expect(await banner(`?place=${id}&compose=${compose}`, { composeName: 'Iris CX', composeKind: 'STORAGE' })).toContain('Choose a room for the Iris CX shelf system (3 modules)');
    expect(await banner(`?place=${id}&compose=${compose}`, { composeKind: 'STORAGE' })).toContain('Choose a room for the modular shelf system (3 modules)');
    expect(await banner(`?place=${id}&compose=${compose}`, { composeName: 'Bagley', composeKind: 'SOFA' })).toContain('Choose a room for the Bagley sofa (3 modules)');
    expect(await banner(`?place=${id}&compose=${compose}`, { composeName: 'Bagley', composeKind: 'OTHER' })).toContain('Choose a room for the Bagley sofa (3 modules)');
  });

  it('falls back to a generic sofa name without state (a shared link)', async () => {
    expect(await banner(`?place=${id}&compose=${compose}`, null)).toContain('Choose a room for the modular sofa (3 modules)');
  });

  it('MOD-7 7b: counts the free members (o) as modules of the group', async () => {
    const withOttoman = encodeComposeDraft({ s: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', r: 1, f: 'dove', m: [['laf-loveseat'], ['raf-loveseat']], o: [['footrest', 0.69, 1.2]] });
    expect(await banner(`?place=${id}&compose=${withOttoman}`, { composeName: 'Bagley' })).toContain('Choose a room for the Bagley sofa (3 modules)');
  });

  it('keeps the product banner for an invalid draft or none', async () => {
    expect(await banner(`?place=${id}&compose=abc_DEF-123`, { composeName: 'Bagley' })).toContain('Choose where to place Chair');
    expect(await banner(`?place=${id}`, { composeName: 'Bagley' })).toContain('Choose where to place Chair');
    expect(await banner(`?place=${id}&compose=${'x'.repeat(COMPOSE_PARAM_MAX + 1)}`, { composeName: 'Bagley' })).toContain('Choose where to place Chair');
  });

  it('has the banner strings in both locales (EN with its singular)', async () => {
    const tr = (await import('../i18n/locales/tr.json')).default.placement as Record<string, string>;
    const en = (await import('../i18n/locales/en.json')).default.placement as Record<string, string>;
    expect(tr.chooseComposition).toContain('{{count}}');
    expect([tr.systemSofa, tr.sofa].every(Boolean)).toBe(true);
    expect(en.chooseComposition_one).toContain('module)');
    expect(en.chooseComposition_other).toContain('modules)');
    expect([en.systemSofa, en.sofa].every(Boolean)).toBe(true);
  });
});
