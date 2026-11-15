// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeExteriorSchema, type HomeExterior } from '@keyif/scene-schema';
import type * as Client from '../api/client';
import { ApiError } from '../api/client';
import tr from '../i18n/locales/tr.json';
import evimFixture from '../../../../packages/scene-engine/src/__fixtures__/evimStairHome.json';
import { ExteriorCard, useExteriorDraft } from './ExteriorCard';
import { homeKey, type HomeDetail } from './homes.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof Client>()), api: (...a: unknown[]) => apiMock(...a) }));

const DOORS = ['4d7b2406-19e4-460d-983b-0e296f5d4634', '37db96db-a1e6-4565-ac87-5edcca275292', '4334d2f6-a8ad-44e1-b42a-05ec1c6aad14'];
const evim = (extra: Record<string, unknown> = {}): HomeDetail => ({ ...(evimFixture as unknown as HomeDetail), id: 'h-evim', name: 'Evim', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z', exterior: null, ...extra }) as HomeDetail;
const triangle = (extra: Record<string, unknown> = {}): HomeDetail => ({
  id: 'h-tri', name: 'Tri', customName: null, createdAt: '', updatedAt: '2026-11-15T00:00:00Z', exterior: null,
  levels: [{ id: 'l1', name: 'Ground', elevation: 0, sortOrder: 0 }],
  spaces: [{ id: 's1', levelId: 'l1', kind: 'ROOM', roomType: 'LIVING', x: 0, z: 0, rotationY: 0, elevation: 0, placed: true, room: { id: 'r1', name: 'Tri', ceilingHeight: 2.6, floorPolygon: [[0, 0], [5, 0], [0, 4]], invalid: false, openings: [], structureOpenings: [], structures: [] } }],
  connections: [], ...extra,
}) as unknown as HomeDetail;

let i18n: ReturnType<typeof i18next.createInstance>;
let root: ReturnType<typeof createRoot> | undefined;
let element: HTMLElement;
let client: QueryClient;
let current: HomeDetail;

function Host({ home }: { home: HomeDetail }) {
  const ext = useExteriorDraft(home);
  return (
    <>
      <ExteriorCard home={home} ext={ext} />
      <output data-testid="preview">{JSON.stringify(ext.value === undefined ? 'unsupported' : ext.value)}</output>
      <output data-testid="dirty">{String(ext.dirty)}</output>
    </>
  );
}
const ui = () => <I18nextProvider i18n={i18n}><QueryClientProvider client={client}><Host home={current} /></QueryClientProvider></I18nextProvider>;
async function render(home: HomeDetail) {
  current = home;
  element = document.createElement('div');
  document.body.appendChild(element);
  root = createRoot(element);
  await act(async () => { root!.render(ui()); });
}
const rerender = async (home: HomeDetail) => { current = home; await act(async () => { root!.render(ui()); }); };

const preview = (): HomeExterior | null | 'unsupported' => JSON.parse(element.querySelector('[data-testid="preview"]')!.textContent!);
/** Every produced preview is a valid object, whatever the control did. */
const validPreview = (): HomeExterior => {
  const p = preview();
  expect(p).not.toBeNull();
  const parsed = HomeExteriorSchema.safeParse(p);
  expect(parsed.success, JSON.stringify(parsed.success ? '' : parsed.error.issues)).toBe(true);
  return p as HomeExterior;
};
const button = (text: string) => [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const radio = (group: string, text: string) => [...(element.querySelector(`[role="radiogroup"][aria-label="${group}"]`)?.querySelectorAll('[role="radio"]') ?? [])].find((r) => r.textContent?.trim() === text) as HTMLElement | undefined;
const input = (label: string) => {
  const l = [...element.querySelectorAll('label')].find((x) => x.textContent?.startsWith(label));
  return (l ? document.getElementById(l.getAttribute('for')!) : null) as HTMLInputElement | null;
};
const click = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }); };
const type = async (el: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const doorGroups = () => [...element.querySelectorAll('[data-testid^="exterior-door-"]')].filter((e) => e.getAttribute('data-testid') !== 'exterior-door-label');

beforeEach(async () => {
  i18n = i18next.createInstance();
  await i18n.use(initReactI18next).init({ lng: 'tr', fallbackLng: 'tr', resources: { tr: { translation: tr } }, interpolation: { escapeValue: false } });
  client = new QueryClient();
  apiMock.mockReset();
});
afterEach(() => { act(() => root?.unmount()); root = undefined; element?.remove(); vi.restoreAllMocks(); });

describe('visibility', () => {
  it('is hidden when the API sends no `exterior` key (an API without home-exterior@1) and shown for null', async () => {
    const old = evim();
    delete (old as { exterior?: unknown }).exterior;
    await render(old);
    expect(element.querySelector('[data-testid="exterior-card"]')).toBeNull();
    expect(preview()).toBe('unsupported');
    act(() => root!.unmount());
    element.remove();
    await render(evim());
    expect(element.querySelector('[data-testid="exterior-card"]')).not.toBeNull();
    expect(element.querySelector('h2')?.textContent).toBe('Dış görünüm');
  });

  it('a 400 VALIDATION_FAILED that names `exterior` on save means an old API: the card goes away and the draft with it', async () => {
    await render(evim());
    await click(radio('Çatı tipi', 'Düz')!);
    apiMock.mockRejectedValue(new ApiError({ statusCode: 400, code: 'VALIDATION_FAILED', message: 'Some fields are invalid.', details: ['property exterior should not exist'] }));
    await click(button('Kaydet')!);
    expect(element.querySelector('[data-testid="exterior-card"]')).toBeNull();
    expect(preview()).toBe('unsupported');
  });
});

describe('the controls write the right HomeExterior', () => {
  it('shows the derived defaults of a home with nothing chosen: a gable, 30 degrees, a 0.5 m eave, height 0', async () => {
    await render(evim());
    expect(radio('Çatı tipi', 'Beşik')!.getAttribute('aria-checked')).toBe('true');
    for (const other of ['Kırma', 'Tek eğim', 'Düz']) expect(radio('Çatı tipi', other)!.getAttribute('aria-checked')).toBe('false');
    expect(input('Çatı eğimi')!.placeholder).toBe('30');
    expect(input('Saçak çıkıntısı')!.placeholder).toBe('0,5');
    expect(input('Zeminden yükseklik (m)')!.value).toBe('');
    expect(element.querySelector('[data-testid="exterior-wall"]')?.textContent).toBe('Dış duvar kalınlığı: 0,30 m (tahmini)');
    expect(preview()).toBeNull(); // nothing is written by looking
    expect(button('Kaydet')!.disabled).toBe(true);
  });

  it('roof type: each of the four writes its type with the default scope', async () => {
    await render(evim());
    const labels: [string, string][] = [['Kırma', 'HIP'], ['Tek eğim', 'SHED'], ['Düz', 'FLAT'], ['Beşik', 'GABLE']];
    for (const [label, type] of labels) {
      await click(radio('Çatı tipi', label));
      expect(validPreview()).toEqual({ v: 1, roof: { type, scope: 'TOP' } });
      expect(radio('Çatı tipi', label)!.getAttribute('aria-checked')).toBe('true');
    }
  });

  it('the pitch and the eave are offered only where they apply, accept a comma, and an emptied field leaves no key', async () => {
    await render(evim());
    await type(input('Çatı eğimi')!, '35');
    await type(input('Saçak çıkıntısı')!, '0,8');
    expect(validPreview()).toEqual({ v: 1, roof: { type: 'GABLE', scope: 'TOP', pitchDeg: 35, overhang: 0.8 } });
    await type(input('Çatı eğimi')!, '');
    expect(validPreview()).toEqual({ v: 1, roof: { type: 'GABLE', scope: 'TOP', overhang: 0.8 } });
    await click(radio('Çatı tipi', 'Düz'));
    expect(input('Çatı eğimi')).toBeNull();
    expect(input('Saçak çıkıntısı')).toBeNull();
    expect(validPreview()).toEqual({ v: 1, roof: { type: 'FLAT', scope: 'TOP' } });
    await click(radio('Çatı tipi', 'Tek eğim'));
    expect(input('Çatı eğimi')!.placeholder).toBe('12'); // a shed's own default
  });

  it('a value outside the schema range is refused on the spot, writes nothing and blocks the save', async () => {
    await render(evim());
    await type(input('Çatı eğimi')!, '60');
    expect(preview()).toBeNull();
    expect(element.querySelector('[data-testid="exterior-card"]')!.textContent).toContain('5 ile 50 arasında');
    expect(input('Çatı eğimi')!.getAttribute('aria-invalid')).toBe('true');
    await type(input('Saçak çıkıntısı')!, 'abc');
    expect(element.querySelector('[data-testid="exterior-card"]')!.textContent).toContain('0 ile 1 arasında');
    await click(radio('Çatı tipi', 'Kırma')); // a valid change elsewhere
    expect(button('Kaydet')!.disabled).toBe(true); // the field still has a bad value
    await type(input('Çatı eğimi')!, '45');
    await type(input('Saçak çıkıntısı')!, '1');
    expect(button('Kaydet')!.disabled).toBe(false);
    expect(validPreview()).toEqual({ v: 1, roof: { type: 'HIP', scope: 'TOP', pitchDeg: 45, overhang: 1 } });
  });

  it('height above the ground writes ground.floorAboveGround (0..60 m); 0 or empty leaves no key', async () => {
    await render(evim());
    await type(input('Zeminden yükseklik (m)')!, '6,5');
    expect(validPreview()).toEqual({ v: 1, ground: { floorAboveGround: 6.5 } });
    await type(input('Zeminden yükseklik (m)')!, '61');
    expect(input('Zeminden yükseklik (m)')!.getAttribute('aria-invalid')).toBe('true');
    expect(validPreview()).toEqual({ v: 1, ground: { floorAboveGround: 6.5 } }); // the last valid value stays
    await type(input('Zeminden yükseklik (m)')!, '0');
    expect(validPreview()).toEqual({ v: 1 });
  });

  it('keeps what it does not edit: a saved plot, finish, ridge and scope survive a roof change', async () => {
    const saved: HomeExterior = { v: 1, roof: { type: 'GABLE', scope: 'ALL', ridge: 'SHORT' }, plot: { style: 'CITY', seed: 11 }, facade: { frames: '#112233' } };
    await render(evim({ exterior: saved }));
    expect(radio('Çatı tipi', 'Beşik')!.getAttribute('aria-checked')).toBe('true');
    await click(radio('Çatı tipi', 'Kırma'));
    expect(validPreview()).toEqual({ ...saved, roof: { type: 'HIP', scope: 'ALL', ridge: 'SHORT' } });
  });
});

describe('the engine refuses the chosen roof', () => {
  it('says in Turkish why and that a flat roof is shown; says nothing for a roof that fits', async () => {
    await render(triangle());
    const text = () => element.querySelector('[data-testid="exterior-roof-refused"]')?.textContent;
    expect(text()).toBe('Seçtiğin çatı bu plana oturmadı: planda dik açılı olmayan (eğik) bir duvar var. Düz çatı gösteriliyor.');
    await click(radio('Çatı tipi', 'Düz'));
    expect(text()).toBeUndefined();
    await click(radio('Çatı tipi', 'Beşik'));
    expect(text()).toContain('Düz çatı gösteriliyor');
  });

  it('a notched plan that the winged gable can build is not refused (Evim)', async () => {
    await render(evim());
    expect(element.querySelector('[data-testid="exterior-roof-refused"]')).toBeNull();
  });
});

describe('doors that open to an unscanned side', () => {
  it('one row per undecided door of the Evim fixture, with the room, the width and the three choices', async () => {
    await render(evim());
    const rows = doorGroups();
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(DOORS.map((id) => `exterior-door-${id}`));
    expect(rows.map((r) => r.querySelector('[data-testid="exterior-door-label"]')!.textContent)).toEqual([
      'Other, kapı 0,84 m: nereye açılıyor?', 'Other, kapı 0,71 m: nereye açılıyor?', 'Other, kapı 0,76 m: nereye açılıyor?',
    ]);
    for (const row of rows) {
      const choices = [...row.querySelectorAll('[role="radio"]')];
      expect(choices.map((c) => c.textContent)).toEqual(['Balkon', 'Taranmamış oda', 'Dış kapı']);
      expect(choices.every((c) => c.getAttribute('aria-checked') === 'false')).toBe(true);
    }
    expect(element.querySelector('[data-testid="exterior-doors"]')!.textContent).toContain('düz duvar');
  });

  it('an answer writes doors[openingId]; an answered door stays in the list and can be changed; the others stay undecided', async () => {
    await render(evim());
    const group = (i: number) => doorGroups()[i]!;
    const choice = (i: number, label: string) => [...group(i).querySelectorAll('[role="radio"]')].find((c) => c.textContent === label)!;
    await click(choice(0, 'Balkon'));
    expect(validPreview()).toEqual({ v: 1, doors: { [DOORS[0]!]: 'BALCONY' } });
    await click(choice(1, 'Taranmamış oda'));
    await click(choice(2, 'Dış kapı'));
    await click(choice(0, 'Dış kapı')); // changed
    expect(validPreview().doors).toEqual({ [DOORS[0]!]: 'EXTERIOR_DOOR', [DOORS[1]!]: 'UNSCANNED_ROOM', [DOORS[2]!]: 'EXTERIOR_DOOR' });
    expect(doorGroups()).toHaveLength(3);
    expect(choice(0, 'Dış kapı').getAttribute('aria-checked')).toBe('true');
    expect(choice(0, 'Balkon').getAttribute('aria-checked')).toBe('false');
    expect(choice(1, 'Taranmamış oda').getAttribute('aria-checked')).toBe('true');
  });

  it('shows saved answers, hides answers that no longer apply and prunes them from what is saved', async () => {
    const saved = { v: 1, roof: { type: 'GABLE', scope: 'TOP' }, doors: { [DOORS[0]!]: 'BALCONY', gone: 'EXTERIOR_DOOR' } } as HomeExterior;
    await render(evim({ exterior: saved }));
    expect(doorGroups()).toHaveLength(3); // `gone` is not a row
    expect([...doorGroups()[0]!.querySelectorAll('[role="radio"]')].map((c) => c.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    // saving any change sends the pruned map
    apiMock.mockResolvedValue(evim({ updatedAt: '2026-11-16T00:00:00Z', exterior: saved }));
    await click(radio('Çatı tipi', 'Kırma'));
    await click(button('Kaydet')!);
    const body = apiMock.mock.calls[0]![1].body as { exterior: HomeExterior };
    expect(body.exterior.doors).toEqual({ [DOORS[0]!]: 'BALCONY' });
    expect(HomeExteriorSchema.safeParse(body.exterior).success).toBe(true);
  });
});

describe('save, errors and reset', () => {
  it('Save sends ONE PATCH with the whole object and baseUpdatedAt, updates the query cache and clears the draft', async () => {
    const saved: HomeExterior = { v: 1, plot: { style: 'SUBURB', seed: 5 } };
    const home = evim({ exterior: saved });
    client.setQueryData(homeKey('h-evim'), home);
    await render(home);
    await click(radio('Çatı tipi', 'Düz'));
    await type(input('Zeminden yükseklik (m)')!, '3');
    expect(button('Kaydet')!.disabled).toBe(false);
    expect(element.querySelector('[data-testid="dirty"]')!.textContent).toBe('true');
    const after = evim({ updatedAt: '2026-11-16T10:00:00Z', exterior: { v: 1, plot: { style: 'SUBURB', seed: 5 }, roof: { type: 'FLAT', scope: 'TOP' }, ground: { floorAboveGround: 3 } } });
    apiMock.mockResolvedValue(after);
    await click(button('Kaydet')!);
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock).toHaveBeenCalledWith('/homes/h-evim', {
      method: 'PATCH',
      body: { exterior: { v: 1, plot: { style: 'SUBURB', seed: 5 }, roof: { type: 'FLAT', scope: 'TOP' }, ground: { floorAboveGround: 3 } }, baseUpdatedAt: '2026-11-15T00:00:00Z' },
    });
    expect(client.getQueryData(homeKey('h-evim'))).toEqual(after); // the answered home is in the cache
    await rerender(after); // the page re-renders with the saved version
    expect(element.querySelector('[data-testid="dirty"]')!.textContent).toBe('false');
    expect(button('Kaydet')!.disabled).toBe(true);
    expect(element.querySelector('[data-testid="exterior-saved"]')?.textContent).toBe('Dış görünüm kaydedildi.');
  });

  it('a 400 EXTERIOR_INVALID shows the field the API named; the draft stays', async () => {
    await render(evim());
    await click(radio('Çatı tipi', 'Kırma'));
    apiMock.mockRejectedValue(new ApiError({ statusCode: 400, code: 'EXTERIOR_INVALID', message: 'bad', details: { path: 'roof.pitchDeg', reason: 'too_big' } }));
    await click(button('Kaydet')!);
    expect(element.querySelector('[role="alert"]')!.textContent).toBe('Kaydedilemedi: Çatı eğimi geçersiz.');
    expect(validPreview().roof!.type).toBe('HIP');
    apiMock.mockRejectedValue(new ApiError({ statusCode: 400, code: 'EXTERIOR_INVALID', message: 'bad', details: { path: 'plot.seed', reason: 'x' } }));
    await click(button('Kaydet')!);
    expect(element.querySelector('[role="alert"]')!.textContent).toBe('Kaydedilemedi: plot.seed geçersiz.');
    apiMock.mockRejectedValue(new ApiError({ statusCode: 400, code: 'EXTERIOR_INVALID', message: 'bad', details: { path: '', reason: 'EXTERIOR_TOO_LARGE' } }));
    await click(button('Kaydet')!);
    expect(element.querySelector('[role="alert"]')!.textContent).toBe('Dış görünüm ayarları çok büyük.');
  });

  it('a 409 HOME_CHANGED reloads the home like the other home edits and keeps the draft', async () => {
    await render(evim());
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await click(radio('Çatı tipi', 'Kırma'));
    apiMock.mockRejectedValue(new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'changed' }));
    await click(button('Kaydet')!);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: homeKey('h-evim') });
    expect(element.querySelector('[role="alert"]')!.textContent).toBe('Ev başka bir yerde değişti ve yeniden yüklendi. Taslağınız duruyor; kontrol edip tekrar kaydedin.');
    expect(validPreview().roof!.type).toBe('HIP');
    expect(button('Kaydet')!.disabled).toBe(false); // can save again against the reloaded home
  });

  it('any other failure shows the generic error text and keeps the draft', async () => {
    await render(evim());
    await click(radio('Çatı tipi', 'Kırma'));
    apiMock.mockRejectedValue(new ApiError({ statusCode: 500, code: 'INTERNAL', message: 'x' }));
    await click(button('Kaydet')!);
    expect(element.querySelector('[role="alert"]')!.textContent).toBe('Bir şeyler ters gitti.');
    expect(validPreview().roof!.type).toBe('HIP');
  });

  it('"Geri al" drops the unsaved changes', async () => {
    await render(evim({ exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } }));
    expect(button('Geri al')!.disabled).toBe(true);
    await click(radio('Çatı tipi', 'Düz'));
    expect(button('Geri al')!.disabled).toBe(false);
    await click(button('Geri al')!);
    expect(preview()).toEqual({ v: 1, roof: { type: 'SHED', scope: 'TOP' } });
    expect(radio('Çatı tipi', 'Tek eğim')!.getAttribute('aria-checked')).toBe('true');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('"Varsayılana dön" asks in the page first, then sends exterior: null with baseUpdatedAt', async () => {
    const home = evim({ exterior: { v: 1, roof: { type: 'FLAT', scope: 'TOP' } } });
    client.setQueryData(homeKey('h-evim'), home);
    await render(home);
    await click(button('Varsayılana dön')!);
    const dialog = element.ownerDocument.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Dış görünüm varsayılana dönsün mü?');
    await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Vazgeç')!);
    expect(apiMock).not.toHaveBeenCalled();
    expect(element.ownerDocument.querySelector('[role="dialog"]')).toBeNull();
    await click(button('Varsayılana dön')!);
    const after = evim({ updatedAt: '2026-11-16T10:00:00Z', exterior: null });
    apiMock.mockResolvedValue(after);
    await click([...element.ownerDocument.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Evet, varsayılana dön')!);
    expect(apiMock).toHaveBeenCalledExactlyOnceWith('/homes/h-evim', { method: 'PATCH', body: { exterior: null, baseUpdatedAt: '2026-11-15T00:00:00Z' } });
    expect(client.getQueryData(homeKey('h-evim'))).toEqual(after); // the answered home is in the cache
  });

  it('has nothing to reset on a home with no saved settings', async () => {
    await render(evim());
    expect(button('Varsayılana dön')!.disabled).toBe(true);
  });
});

describe('the draft follows the saved home only while there is no edit', () => {
  it('a reload with a new saved version replaces the shown values; an edit in progress is kept', async () => {
    await render(evim());
    expect(radio('Çatı tipi', 'Beşik')!.getAttribute('aria-checked')).toBe('true');
    await rerender(evim({ updatedAt: '2026-11-16T00:00:00Z', exterior: { v: 1, roof: { type: 'HIP', scope: 'TOP' } } }));
    expect(radio('Çatı tipi', 'Kırma')!.getAttribute('aria-checked')).toBe('true');
    await click(radio('Çatı tipi', 'Düz'));
    await rerender(evim({ updatedAt: '2026-11-17T00:00:00Z', exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } }));
    expect(radio('Çatı tipi', 'Düz')!.getAttribute('aria-checked')).toBe('true');
    expect(element.querySelector('[data-testid="dirty"]')!.textContent).toBe('true');
  });
});

describe('W3: a dirty draft never overwrites what was saved elsewhere meanwhile', () => {
  const T0 = '2026-11-15T00:00:00Z';
  const T1 = '2026-11-16T00:00:00Z';
  const startPitch = async () => {
    await render(evim());
    await type(input('Çatı eğimi')!, '35'); // a draft built on the saved nothing
    expect(element.querySelector('[data-testid="dirty"]')!.textContent).toBe('true');
  };

  it('a refetch that brings a door answer (another field) is merged: Save stores the pitch AND the door, with the new version', async () => {
    await startPitch();
    await rerender(evim({ updatedAt: T1, exterior: { v: 1, doors: { [DOORS[0]!]: 'BALCONY' } } }));
    expect(radio('Çatı tipi', 'Beşik')!.getAttribute('aria-checked')).toBe('true');
    expect(element.querySelector('[data-testid="dirty"]')!.textContent).toBe('true');
    expect(validPreview().doors).toEqual({ [DOORS[0]!]: 'BALCONY' }); // the other device's answer shows up in the preview
    apiMock.mockResolvedValue(evim({ updatedAt: '2026-11-17T00:00:00Z' }));
    await click(button('Kaydet')!);
    const [path, init] = apiMock.mock.calls[0]! as [string, { body: { exterior: HomeExterior; baseUpdatedAt: string } }];
    expect(path).toBe('/homes/h-evim');
    expect(init.body.exterior.roof?.pitchDeg).toBe(35);
    expect(init.body.exterior.doors).toEqual({ [DOORS[0]!]: 'BALCONY' });
    expect(init.body.baseUpdatedAt).toBe(T1);
    expect(HomeExteriorSchema.safeParse(init.body.exterior).success).toBe(true);
  });

  it('a refetch that changes the SAME field is not merged: Save sends the ORIGINAL base, the API answers 409, the home reloads and the message is shown; the next Save is against the new version', async () => {
    await render(evim());
    await click(radio('Çatı tipi', 'Kırma'));
    await rerender(evim({ updatedAt: T1, exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } })); // somebody else chose another roof
    expect(radio('Çatı tipi', 'Kırma')!.getAttribute('aria-checked')).toBe('true'); // the user's own edit stays on screen
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const reloaded = evim({ updatedAt: T1, exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' } } });
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (init?.method === 'PATCH') {
        if (apiMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').length === 1) throw new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'changed' });
        return evim({ updatedAt: '2026-11-17T00:00:00Z' });
      }
      return reloaded; // GET /homes/:id
    });
    await click(button('Kaydet')!);
    const patches = () => apiMock.mock.calls.filter((c) => c[1]?.method === 'PATCH');
    expect(patches()[0]![1].body.baseUpdatedAt).toBe(T0); // not the fresh T1: the API can refuse it
    expect(invalidate).toHaveBeenCalledWith({ queryKey: homeKey('h-evim') });
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('Ev başka bir yerde değişti');
    await rerender(reloaded);
    await click(button('Kaydet')!); // the user was told and saves again: now against the reloaded version
    expect(patches()).toHaveLength(2);
    expect(patches()[1]![1].body.baseUpdatedAt).toBe(T1);
    expect(patches()[1]![1].body.exterior.roof.type).toBe('HIP');
  });

  it('the 409 is how this tab FIRST learns of the change (no refetch before Save): the reload is awaited, the user\'s clashing edit wins and the other device\'s non-clashing door answer is kept; one more Save is enough', async () => {
    await render(evim());
    await click(radio('Çatı tipi', 'Kırma')); // the draft is built on T0, nothing saved
    const reloaded = evim({ updatedAt: T1, exterior: { v: 1, roof: { type: 'SHED', scope: 'TOP' }, doors: { [DOORS[0]!]: 'BALCONY' } } });
    let patches = 0;
    apiMock.mockImplementation(async (_path: string, init?: { method?: string }) => {
      if (init?.method === 'PATCH') {
        patches += 1;
        if (patches === 1) throw new ApiError({ statusCode: 409, code: 'HOME_CHANGED', message: 'changed' });
        return evim({ updatedAt: '2026-11-17T00:00:00Z' });
      }
      return reloaded;
    });
    await click(button('Kaydet')!); // 409; NO rerender happened before it
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('Ev başka bir yerde değişti');
    await rerender(reloaded); // the page's query now holds the reloaded home
    await click(button('Kaydet')!);
    expect(patches).toBe(2); // one more request: not a second 409
    const last = apiMock.mock.calls.filter((c) => c[1]?.method === 'PATCH')[1]![1].body as { exterior: HomeExterior; baseUpdatedAt: string };
    expect(last.baseUpdatedAt).toBe(T1);
    expect(last.exterior.roof?.type).toBe('HIP'); // the user's own edit
    expect(last.exterior.doors).toEqual({ [DOORS[0]!]: 'BALCONY' }); // the other device's answer survived
  });

  it('a refetch that only moves updatedAt (a rename elsewhere) sends the draft with the new version: no needless conflict', async () => {
    await startPitch();
    await rerender(evim({ updatedAt: T1, exterior: null }));
    apiMock.mockResolvedValue(evim({ updatedAt: '2026-11-17T00:00:00Z' }));
    await click(button('Kaydet')!);
    expect(apiMock.mock.calls[0]![1].body.baseUpdatedAt).toBe(T1);
    expect(apiMock.mock.calls[0]![1].body.exterior.roof.pitchDeg).toBe(35);
  });

  it('the other device clearing the settings while an edit of another field is open: the edit lands on the cleared home', async () => {
    const saved: HomeExterior = { v: 1, roof: { type: 'GABLE', scope: 'TOP' }, doors: { [DOORS[0]!]: 'BALCONY' } };
    await render(evim({ exterior: saved }));
    await type(input('Zeminden yükseklik (m)')!, '2');
    await rerender(evim({ updatedAt: T1, exterior: { v: 1, roof: { type: 'GABLE', scope: 'TOP' }, doors: { [DOORS[0]!]: 'BALCONY', [DOORS[1]!]: 'EXTERIOR_DOOR' } } }));
    apiMock.mockResolvedValue(evim({ updatedAt: '2026-11-17T00:00:00Z' }));
    await click(button('Kaydet')!);
    const body = apiMock.mock.calls[0]![1].body as { exterior: HomeExterior; baseUpdatedAt: string };
    expect(body.exterior.ground).toEqual({ floorAboveGround: 2 });
    expect(body.exterior.doors).toEqual({ [DOORS[0]!]: 'BALCONY', [DOORS[1]!]: 'EXTERIOR_DOOR' });
    expect(body.baseUpdatedAt).toBe(T1);
  });
});
