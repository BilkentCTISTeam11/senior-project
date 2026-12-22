// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../../api/client';
import type * as ClientModule from '../../api/client';
import type * as EditorApiModule from '../editor.api';
import type * as I18n from 'react-i18next';
import { meQueryKey, type Me } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { resetAiStoreForTests, useAiStore } from '../ai/ai.store';
import type * as BriefPhotos from '../ai/briefPhotos';
import { prepareBriefPhoto } from '../ai/briefPhotos';
import { classifyAiError } from '../ai/aiErrors';
import { chosenProductOf, fixture, itemIdOf, loadFixture, otherProductOf, proposalOf, slotIdOf, unitPriceOf, USER_ITEM_ID } from '../ai/aiTestKit';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { AiPreviewBanner, AiSheet } from './AiSheet';
import { AiError } from './AiError';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';

vi.mock('../ai/briefPhotos', async (original) => ({ ...(await original<typeof BriefPhotos>()), prepareBriefPhoto: vi.fn() }));
vi.mock('../../api/client', async (importOriginal) => ({ ...(await importOriginal<typeof ClientModule>()), api: vi.fn() }));
vi.mock('../editor.api', async (importOriginal) => ({ ...(await importOriginal<typeof EditorApiModule>()), fetchProductsBatch: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  // `returnObjects` (the AI-12 F2 example sets) resolves from tr.json; every other key renders as itself.
  const locale = (await import('../../i18n/locales/tr.json')).default as unknown;
  const lookup = (key: string) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
  return {
    ...(await importOriginal<typeof I18n>()),
    useTranslation: () => ({
      t: (key: string, options?: Record<string, unknown>) =>
        options?.returnObjects ? (lookup(key) ?? key) : options ? `${key} ${JSON.stringify(options)}` : key,
      i18n: { resolvedLanguage: 'tr' },
    }),
  };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMock = vi.mocked(api);
const ai = () => useAiStore.getState();
const editor = () => useEditorStore.getState();
const err = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: 'x', details });
const PRODUCT = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
interface RawProposal {
  mode: string;
  band: { max: number };
  slots: { slotId: string; status: string; itemIds: string[]; rationale: { note: string | null } | null }[];
  aiItemIds: string[];
  scene: { items: { id: string }[] };
}
const proposal = (mutate?: (p: RawProposal) => void) => {
  const p = structuredClone(fixture.response) as unknown as RawProposal;
  mutate?.(p);
  return p;
};

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const me = (remaining: number, aiEnabled = true, limit: number | null = null): Me =>
  ({ id: 'u1', entitlements: { aiEnabled, credits: { total: remaining }, plan: { code: 'FREE' }, placementsPerDesign: { used: 0, limit } } }) as unknown as Me;

function render(onClose = vi.fn()) {
  act(() => root.render(<QueryClientProvider client={client}><MemoryRouter><AiSheet onClose={onClose} /><AiPreviewBanner /></MemoryRouter></QueryClientProvider>));
  return onClose;
}
const q = (selector: string) => host.querySelector<HTMLElement>(selector);
const text = () => host.textContent ?? '';
const byText = (value: string) => [...host.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent?.trim() === value);
const click = (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  act(() => (el as HTMLElement).click());
};
const typeInto = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};
function fill(brief = 'Sade bir oda', max = '60000') {
  typeInto(host.querySelector('textarea')!, brief);
  typeInto(host.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]')[0]!, max);
}
async function toReview(mutate?: (p: RawProposal) => void) {
  apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposal(mutate)));
  ai().setForm({ brief: 'Sade bir oda', max: 60_000 });
  act(() => {
    ai().submit();
  });
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  localStorage.clear();
  apiMock.mockReset();
  vi.mocked(fetchProductsBatch).mockResolvedValue(structuredClone(fixture.products));
  useAuthStore.setState({ principal: { id: 'u1', email: 'u@x.test', role: 'END_USER' }, accessToken: 't' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(meQueryKey, me(3));
  client.setQueryData(['plans', 'END_USER'], {
    jobModes: { room_design: ['auto'], product_suggestion: ['auto'] },
    creditCosts: { room_design: { auto: 2 }, product_suggestion: { auto: 1 } },
    plans: [
    { code: 'FREE', price: 0, monthlyCredits: 3 },
    { code: 'PREMIUM', price: 99, monthlyCredits: 50 },
  ] });
  // The editor page has already loaded the room (AiForm reads its name for the examples, AI-12 F2): no fetch here.
  client.setQueryData(['room', 'room-1'], { id: 'room-1', name: '' });
  resetAiStoreForTests();
  loadFixture();
  ai().reset();
  useEditorStore.setState({ sheet: 'ai', readOnly: false });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  resetAiStoreForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('form', () => {
  it('lets the brief take 2000 characters (AI-12 F6)', () => {
    render();
    expect(host.querySelector('textarea')!.maxLength).toBe(2000);
  });

  describe('room-aware examples (AI-12 F2)', () => {
    const chips = () => [...host.querySelectorAll<HTMLButtonElement>('form button')].map((b) => b.textContent?.trim() ?? '').filter((label) => (tr.editor.ai.examples as string[]).concat(...Object.values(tr.editor.ai.examplesByRoom)).includes(label));

    it('a room named "Küçük Yatak Odası" shows the bedroom examples', () => {
      client.setQueryData(['room', 'room-1'], { id: 'room-1', name: 'Küçük Yatak Odası' });
      render();
      expect(chips()).toEqual(tr.editor.ai.examplesByRoom.BEDROOM);
    });

    it('a kitchen shows the kitchen examples', () => {
      client.setQueryData(['room', 'room-1'], { id: 'room-1', name: 'Mutfak' });
      render();
      expect(chips()).toEqual(tr.editor.ai.examplesByRoom.KITCHEN);
    });

    it('an empty, unnamed room shows the generic examples', () => {
      act(() => useEditorStore.setState({ name: '', scene: { ...editor().scene!, items: [] } }));
      render();
      expect(chips()).toEqual(tr.editor.ai.examples);
    });

    it('tapping a chip fills the brief', () => {
      client.setQueryData(['room', 'room-1'], { id: 'room-1', name: 'Küçük Yatak Odası' });
      render();
      click(byText(tr.editor.ai.examplesByRoom.BEDROOM[1]!));
      expect(ai().form.brief).toBe(tr.editor.ai.examplesByRoom.BEDROOM[1]);
      expect(host.querySelector('textarea')!.value).toBe(tr.editor.ai.examplesByRoom.BEDROOM[1]);
    });
  });

  it('lists the modes as Design the room, Suggest products, Arrange only (AI-12 F3)', () => {
    render();
    const radios = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"][name="ai-mode"]')];
    expect(radios.map((r) => r.value)).toEqual(['FULL_ROOM', 'PICK_ONLY', 'PLACE_ONLY']);
    expect(radios.map((r) => r.closest('label')!.textContent)).toEqual([
      'editor.ai.mode.fullRoomeditor.ai.mode.fullRoomHint',
      'editor.ai.mode.pickOnlyeditor.ai.mode.pickOnlyHint',
      'editor.ai.mode.placeOnlyeditor.ai.mode.placeOnlyHint',
    ]);
    expect(radios[0]!.checked).toBe(true);
  });

  it('the mode copy says what each mode does (AI-12 F3)', () => {
    expect(tr.editor.ai.mode).toEqual({
      title: 'Yapay zekâ ne yapsın?',
      fullRoom: 'Odayı tasarla',
      fullRoomHint: 'Yeni mobilya, aydınlatma ve dekor ekler, sığanları yerleştirir; zemin, duvar, tavan ve perdeyi değiştirebilir (kapı ve pencereyi yalnızca istersen). Senin ürünlerin yerinde kalır.',
      pickOnly: 'Ürün öner',
      pickOnlyHint: 'Zemin, duvar ve tavan kaplamalarını ve perdeleri uygular (kapı ve pencereyi yalnızca istersen); mobilyayı yerleştirmeden listeler (sonra yerleştirebilirsin). Senin ürünlerin yerinde kalır.',
      placeOnly: 'Yalnızca yerleştir',
      placeOnlyHint: 'Yeni ürün seçmez. Öneride seçilen ürünleri yerleştirir ya da izin verirsen kendi ürünlerinin yerini değiştirir.',
    });
    expect(en.editor.ai.mode).toEqual({
      title: 'What should the AI do?',
      fullRoom: 'Design the room',
      fullRoomHint: 'Adds new furniture, lights and decor and places what fits; may change floor, walls, ceiling and curtains (doors and windows only if you ask). Your items stay put.',
      pickOnly: 'Suggest products',
      pickOnlyHint: 'Applies floor, wall and ceiling finishes and curtains (doors and windows only if you ask); lists furniture without placing it (you can place it later). Your items stay put.',
      placeOnly: 'Arrange only',
      placeOnlyHint: 'Picks no new products. Places products picked in a suggestion, or rearranges your items if you allow it.',
    });
  });

  it('shows the allowance and validates the brief and the budget', () => {
    render();
    expect(q('[data-testid="ai-allowance"]')!.textContent).toContain('editor.ai.allowance');
    click(q('[data-testid="ai-submit"]'));
    expect(text()).toContain('editor.ai.form.briefRequired');
    // AI-14 F8 (D1): the budget is optional: no "required" message for an empty range.
    expect(text()).not.toContain('editor.ai.form.bandRequired');
    expect(apiMock).not.toHaveBeenCalled();
    fill('Sade bir oda', '0');
    click(q('[data-testid="ai-submit"]'));
    expect(text()).toContain('editor.ai.form.bandRequired');
    typeInto(host.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]')[0]!, '5000');
    typeInto(host.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]')[1]!, '9000');
    click(q('[data-testid="ai-submit"]'));
    expect(text()).toContain('editor.ai.form.bandOrder');
    // A lower bound alone asks for the maximum.
    typeInto(host.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]')[0]!, '');
    click(q('[data-testid="ai-submit"]'));
    expect(text()).toContain('editor.ai.form.bandMaxMissing');
    expect(text()).not.toContain('editor.ai.form.bandRequired');
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('AI-14 F7: "Öner" sits in a sticky sheet footer inside the form, and the close button is 44 px', () => {
    render();
    const submit = q('[data-testid="ai-submit"]')!;
    const footer = submit.closest<HTMLElement>('[data-sheet-footer]');
    expect(footer).toBeTruthy();
    expect(footer!.dataset.testid).toBe('ai-form-footer');
    expect(footer!.className).toContain('sticky');
    expect(footer!.className).toContain('pb-[max(1.25rem,env(safe-area-inset-bottom))]');
    expect(submit.closest('form')).toBeTruthy();
    expect(footer!.closest('form')).toBe(submit.closest('form'));
    expect(q('[data-testid="editor-sheet-panel"] button[class*="size-11"]')).toBeTruthy();
  });

  it('AI-14 F8: submits without a price range and the request carries no priceBand', async () => {
    apiMock.mockReturnValue(new Promise(() => {}));
    render();
    typeInto(host.querySelector('textarea')!, 'Sade bir oda');
    click(q('[data-testid="ai-submit"]'));
    await flush();
    expect(text()).not.toContain('editor.ai.form.bandRequired');
    expect(apiMock).toHaveBeenCalledTimes(1);
    const body = (apiMock.mock.calls[0]![1] as { body?: Record<string, unknown> } | undefined)?.body;
    expect(body).toBeTruthy();
    expect('priceBand' in body!).toBe(false);
  });

  it('PLACE_ONLY: disabled without a confirmed consent; the consent sets the flag only after "Evet"; no pin picker', () => {
    render();
    click(q('input[type="radio"][value="PLACE_ONLY"]'));
    expect(q('[data-testid="ai-submit"]')).toHaveProperty('disabled', true);
    click(q('[data-testid="ai-consent-switch"]'));
    expect(text()).toContain('editor.ai.consent.text');
    expect(ai().form.moveConsent).toBe(false);
    click(byText('editor.ai.consent.yes'));
    expect(ai().form.moveConsent).toBe(true);
    expect(q('[data-testid="ai-submit"]')).toHaveProperty('disabled', false);
    expect(text()).not.toContain('editor.catalog');
    // a mode change resets the consent
    click(q('input[type="radio"][value="FULL_ROOM"]'));
    expect(ai().form.moveConsent).toBe(false);
  });

  it('PLACE_ONLY shows the inline text for 0 items and for more than 64', () => {
    render();
    click(q('input[type="radio"][value="PLACE_ONLY"]'));
    const scene = editor().scene!;
    act(() => useEditorStore.setState({ scene: { ...scene, items: [] } }));
    expect(text()).toContain('editor.ai.consent.none');
    act(() => useEditorStore.setState({ scene: { ...scene, items: Array.from({ length: 65 }, (_, i) => ({ ...scene.items[0]!, id: `i${i}` })) } }));
    expect(text()).toContain('editor.ai.consent.tooMany');
  });

  it('"Hepsini yerleştirt" pins enable "Öner" without the consent and travel as pinnedProductIds (max 12)', async () => {
    const pins = Array.from({ length: 14 }, (_, i) => PRODUCT(100 + i));
    act(() => ai().setForm({ brief: 'Yerleştir', max: 10_000, mode: 'PLACE_ONLY', pins: pins.slice(0, 12) }));
    render();
    expect(q('[data-testid="ai-pins"]')).toBeTruthy();
    expect(q('[data-testid="ai-submit"]')).toHaveProperty('disabled', false);
    apiMock.mockReturnValue(new Promise(() => {}));
    click(q('[data-testid="ai-submit"]'));
    await flush();
    const body = (apiMock.mock.calls[0]![1] as { body: Record<string, unknown> }).body;
    expect(body.pinnedProductIds).toHaveLength(12);
    expect('allowMoveManual' in body).toBe(false);
  });

  it('"Öner" is disabled while structure drafts exist', () => {
    render();
    act(() => useEditorStore.setState({ structureDrafts: [] }));
    expect(q('[data-testid="ai-submit"]')).toHaveProperty('disabled', true);
    expect(text()).toContain('editor.ai.drafts');
  });

  it('allowance 0 shows the upsell instead of the button; no plan shows the plan text', () => {
    client.setQueryData(meQueryKey, me(0));
    render();
    expect(q('[data-testid="ai-upsell"]')).toBeTruthy();
    expect(q('[data-testid="ai-submit"]')).toBeNull();
    client.setQueryData(meQueryKey, me(0, false));
    render();
    expect(text()).toContain('editor.ai.upsell.noPlan');
  });

  it('the resume banner shows only for the entry of the signed-in user', () => {
    const body = structuredClone(fixture.request);
    localStorage.setItem('keyif.ai.pending.v1.u1.design-1', JSON.stringify({ userId: 'u1', requestKey: 'k', body, sentAt: Date.now() }));
    localStorage.setItem('keyif.ai.pending.v1.u2.design-1', JSON.stringify({ userId: 'u2', requestKey: 'k2', body, sentAt: Date.now() }));
    render();
    act(() => ai().refreshResume());
    expect(q('[data-testid="ai-resume"]')).toBeTruthy();
    useAuthStore.setState({ principal: { id: 'u3', email: 'x', role: 'END_USER' } });
    act(() => ai().refreshResume());
    expect(q('[data-testid="ai-resume"]')).toBeNull();
  });
});

describe('pending', () => {
  it('shows progress text; "Paneli kapat" closes the panel only; "Sonra getir" is there from the first send (S8)', async () => {
    apiMock.mockRejectedValue(new TypeError('offline'));
    ai().setForm({ brief: 'x', max: 1000 });
    const onClose = render();
    act(() => {
      ai().submit();
    });
    await flush();
    expect(q('[data-testid="ai-pending"]')!.textContent).toContain('editor.ai.progress.retry');
    expect(q('[data-testid="ai-later"]')).toBeTruthy();
    click(byText('editor.ai.progress.closePanel'));
    expect(onClose).toHaveBeenCalled();
    expect(ai().phase).toBe('pending');
    expect(editor().aiPhase).toBe('pending');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(q('[data-testid="ai-later"]')).toBeTruthy();
    expect(q('[data-testid="editor-sheet-panel"]')!.querySelector('.sticky')).toBeNull();
  });

  it('"Sonra getir" on the first send unlocks the editor and the form offers the stored request', async () => {
    apiMock.mockReturnValue(new Promise(() => {}));
    ai().setForm({ brief: 'x', max: 1000 });
    render();
    act(() => {
      ai().submit();
    });
    await flush();
    click(q('[data-testid="ai-later"]'));
    expect(editor().aiPhase).toBe('idle');
    expect(q('[data-testid="ai-resume"]')).toBeTruthy();
  });
});

describe('resume at allowance 0 (M2) and the unresolved-request guard (S1)', () => {
  const store = () => localStorage.setItem('keyif.ai.pending.v1.u1.design-1', JSON.stringify({ userId: 'u1', requestKey: 'old-key', body: { ...structuredClone(fixture.request), requestKey: 'old-key' }, sentAt: Date.now() }));

  it('shows "Getir" next to the upsell, and fetching works without any allowance', async () => {
    client.setQueryData(meQueryKey, me(0));
    store();
    render();
    act(() => ai().refreshResume());
    expect(q('[data-testid="ai-upsell"]')).toBeTruthy();
    expect(q('[data-testid="ai-resume"]')).toBeTruthy();
    expect(q('[data-testid="ai-submit"]')).toBeNull();
    apiMock.mockResolvedValue(proposal());
    click(q('[data-testid="ai-resume"]'));
    await flush();
    expect(ai().phase).toBe('review');
    expect((apiMock.mock.calls[0]![1] as { body: { requestKey: string } }).body.requestKey).toBe('old-key');
  });

  it('a plan without AI shows the upsell alone', () => {
    client.setQueryData(meQueryKey, me(0, false));
    store();
    render();
    act(() => ai().refreshResume());
    expect(q('[data-testid="ai-resume"]')).toBeNull();
    expect(text()).toContain('editor.ai.upsell.noPlan');
  });

  it('"Öner" with a changed body says to fetch or dismiss first, and "Yoksay" lifts the block', async () => {
    store();
    render();
    act(() => ai().refreshResume());
    fill('Hiç başka bir tarif', '60000');
    click(q('[data-testid="ai-submit"]'));
    expect(q('[data-testid="ai-resume-blocked"]')).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
    click(q('[data-testid="ai-resume-discard"]'));
    expect(q('[data-testid="ai-resume"]')).toBeNull();
    apiMock.mockReturnValue(new Promise(() => {}));
    click(q('[data-testid="ai-submit"]'));
    await flush();
    expect(apiMock).toHaveBeenCalledTimes(1);
  });
});

describe('review', () => {
  it('lists the groups, updates the total per toggle and shows the preview banner with text only', async () => {
    render();
    await toReview();
    expect(q('[data-testid="ai-review"]')).toBeTruthy();
    for (const slot of ['s1', 's7', 's11', 'baseboard']) expect(q(`[data-testid="ai-review-row-${slot}"]`), slot).toBeTruthy();
    const before = q('[data-testid="ai-total"]')!.textContent;
    click(q('[data-testid="ai-switch-s7"]'));
    expect(q('[data-testid="ai-total"]')!.textContent).not.toBe(before);
    expect(ai().selection.removedSlots.has('s7')).toBe(true);
    const banner = q('[data-testid="ai-preview-banner"]')!;
    expect(banner.textContent).toBe('editor.ai.preview.banner');
    expect(banner.querySelector('button, a')).toBeNull();
    expect(q('[data-testid="ai-footer"]')!.className).toContain('sticky');
    expect(q('[data-testid="editor-sheet-panel"] button.absolute.inset-0')).toBeNull(); // no dim layer
  });

  it('AI-14 F11: a floor finish row shows its area total and rate; the layer header equals that total; off gives 0', async () => {
    render();
    await toReview();
    const floor = slotIdOf('parke');
    const rowTotal = q(`[data-testid="ai-row-total-${floor}"]`)!.textContent;
    expect(q(`[data-testid="ai-row-rate-${floor}"]`)!.textContent).toMatch(/\/m² × [\d.,]+ m²$/);
    expect(q('[data-testid="ai-group-total-floor"]')!.textContent).toBe(rowTotal);
    click(q(`[data-testid="ai-switch-${floor}"]`));
    expect(q('[data-testid="ai-group-total-floor"]')).toBeNull();
  });

  it('a "Başka öner" swap on a sofa moves the layer header to the swapped price', async () => {
    render();
    await toReview();
    const sofa = slotIdOf('kanepe');
    const dearer = fixture.products.find((p) => p.id === otherProductOf('kanepe'))!;
    const header = () => q('[data-testid="ai-group-total-furniture"]')!.textContent;
    const before = header();
    act(() => {
      ai().setSelection({ ...ai().selection, swaps: { ...ai().selection.swaps, [sofa]: { productId: dearer.id } } });
    });
    expect(header()).not.toBe(before);
    const parse = (text: string | null) => Number((text ?? '').replace(/[^\d,]/g, '').replace(',', '.'));
    expect(Math.round(parse(header()) - parse(before))).toBe(Math.round(dearer.price - unitPriceOf('kanepe')));
  });

  it('AI-14 F8: a proposal without a band shows the total only (no budget bar, no over-budget line)', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { band: null }).band = null;
    });
    expect(q('[data-testid="ai-review"]')).toBeTruthy();
    expect(q('[data-testid="ai-budget-bar"]')).toBeNull();
    expect(q('[data-testid="ai-over-budget"]')).toBeNull();
    expect(q('[data-testid="ai-budget"]')).toBeNull();
    expect(q('[data-testid="ai-summary-purchases"]')).toBeTruthy();
    expect(q('[data-testid="ai-total"]')!.textContent).toContain('editor.ai.totals.credit');
  });

  it('with a band the budget bar shows', async () => {
    render();
    await toReview();
    expect(q('[data-testid="ai-budget-bar"]')).toBeTruthy();
    expect(q('[data-testid="ai-budget"]')!.textContent).toContain('editor.ai.concept.budget');
    expect(q('[data-testid="ai-footer"]')!.textContent).not.toContain('editor.ai.totals');
  });

  it('lists an unplaced slot with its old reason and the new cause, and without a cause when the proposal has none', async () => {
    render();
    await toReview();
    const row = q('[data-testid="ai-group-unplaced"]')!;
    expect(row.textContent).toContain('berjer');
    expect(row.textContent).toContain('editor.ai.unplaced.NO_MATCH');
    expect(row.textContent).toContain('editor.ai.unplacedCause.CATEGORY_EMPTY');
  });

  it('AI-19 E: category slugs show their display name in the interface language (slug when unknown); NO_MATCH is neutral', async () => {
    client.setQueryData(['categories'], [
      { id: 'c1', slug: 'berjer', name: 'Berjer koltuk', nameEn: 'Wing chair', depth: 0, productCount: 1, children: [] },
    ]);
    render();
    await toReview();
    const row = q('[data-testid="ai-group-unplaced"]')!;
    expect(row.textContent).toContain('Berjer koltuk · editor.ai.unplaced.NO_MATCH');
    expect(row.textContent).not.toMatch(/(^|[^ ])berjer ·/);
    expect(tr.editor.ai.unplaced.NO_MATCH).toBe('Uygun ürün bulunamadı');
    expect(en.editor.ai.unplaced.NO_MATCH).toBe('No suitable product found');
    // Budget wording only through the PRICE_WINDOW cause.
    expect(tr.editor.ai.unplacedCause.PRICE_WINDOW).toContain('fiyat aralığında');
    expect(tr.editor.ai.unplaced.HOST_MISSING).toBe('Bar taburesi için tezgâh, ada ya da bar masası yok: eklenmedi');
    expect(en.editor.ai.unplaced.HOST_MISSING).toBe('No counter, island or bar table for the bar stools: not added');
  });

  it('an unplaced slot from before the cause existed shows the reason alone', async () => {
    render();
    await toReview((p) => {
      delete (p as unknown as { unplaced: { category: string; cause?: string }[] }).unplaced.find((u) => u.category === 'berjer')!.cause;
    });
    const row = q('[data-testid="ai-group-unplaced"]')!;
    expect(row.textContent).toContain('editor.ai.unplaced.NO_MATCH');
    expect(row.textContent).not.toContain('unplacedCause');
  });

  it('AI-07 E9e: a ROOM_FULL instance shows its own reason; both locales carry the text', async () => {
    render();
    await toReview((p) => {
      const row = (p as unknown as { unplaced: { category: string; reason: string; cause?: string }[] }).unplaced.find((u) => u.category === 'berjer')!;
      row.reason = 'ROOM_FULL';
      delete row.cause;
    });
    const row = q('[data-testid="ai-group-unplaced"]')!;
    expect(row.textContent).toContain('editor.ai.unplaced.ROOM_FULL');
    expect(row.textContent).not.toContain('unplacedCause');
    expect(tr.editor.ai.unplaced.ROOM_FULL).toBe('Oda dolu: bu ürün için yeterli boş alan kalmadı');
    expect(en.editor.ai.unplaced.ROOM_FULL).toBe('Room is full: not enough free floor left for this item');
  });

  it('AI-07 E10e-b: ROOM_OVER_CAPACITY shows one neutral line in both locales; an unknown warning code is ignored', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { warnings: { code: string; itemIds: string[] }[] }).warnings = [
        { code: 'ROOM_OVER_CAPACITY', itemIds: [] }, { code: 'SOME_FUTURE_CODE', itemIds: [] },
      ];
    });
    expect(q('[data-testid="ai-over-capacity"]')!.textContent).toBe('editor.ai.warnings.ROOM_OVER_CAPACITY');
    expect(text()).not.toContain('SOME_FUTURE_CODE');
    expect(tr.editor.ai.warnings.ROOM_OVER_CAPACITY).toBe('Oda bu kadar eşya için küçük; yerleşim kalabalık görünebilir.');
    expect(en.editor.ai.warnings.ROOM_OVER_CAPACITY).toBe('This room is small for this many items; the layout may feel crowded.');
  });

  it('AI-07 E10e-b: without the warning no capacity line renders', async () => {
    render();
    await toReview();
    expect(q('[data-testid="ai-over-capacity"]')).toBeNull();
  });

  it('AI-16 A: TV_RETARGETED shows one neutral line in both locales; without it none renders', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { warnings: { code: string; itemIds: string[] }[] }).warnings = [{ code: 'TV_RETARGETED', itemIds: ['a', 'b'] }];
    });
    expect(q('[data-testid="ai-tv-retargeted"]')!.textContent).toBe('editor.ai.warnings.TV_RETARGETED');
    expect(q('[data-testid="ai-tv-retargeted"]')!.getAttribute('role')).toBe('note');
    expect(tr.editor.ai.warnings.TV_RETARGETED).toBe('TV ile koltuk karşılıklı yerleştirildi.');
    expect(en.editor.ai.warnings.TV_RETARGETED).toBe('The TV unit and the sofa were placed facing each other.');
  });

  it('AI-32: LAYOUT_QUALITY_FLOOR shows one neutral note in both locales; without it none renders', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { warnings: { code: string; itemIds: string[] }[] }).warnings = [{ code: 'LAYOUT_QUALITY_FLOOR', itemIds: ['a'] }];
    });
    expect(q('[data-testid="ai-quality-floor"]')!.textContent).toBe('editor.ai.warnings.LAYOUT_QUALITY_FLOOR');
    expect(q('[data-testid="ai-quality-floor"]')!.getAttribute('role')).toBe('note');
    expect(en.editor.ai.warnings.LAYOUT_QUALITY_FLOOR).toMatch(/comfort standards/);
    expect(tr.editor.ai.warnings.LAYOUT_QUALITY_FLOOR).toMatch(/konfor/);
    expect(en.assistant.design.placedWithQualityNote).toMatch(/^Placed in the room\./);
    expect(tr.assistant.design.placedWithQualityNote).toMatch(/^Odaya yerleştirildi\./);
  });

  it('AI-16 A: without the warning no TV line renders', async () => {
    render();
    await toReview();
    expect(q('[data-testid="ai-tv-retargeted"]')).toBeNull();
    expect(q('[data-testid="ai-quality-floor"]')).toBeNull();
  });

  it('AI-07 E9g: a BED_HAS_HEADBOARD instance shows its own reason; both locales carry the text', async () => {
    render();
    await toReview((p) => {
      const row = (p as unknown as { unplaced: { category: string; reason: string; cause?: string }[] }).unplaced.find((u) => u.category === 'berjer')!;
      row.reason = 'BED_HAS_HEADBOARD';
      delete row.cause;
    });
    const row = q('[data-testid="ai-group-unplaced"]')!;
    expect(row.textContent).toContain('editor.ai.unplaced.BED_HAS_HEADBOARD');
    expect(row.textContent).not.toContain('unplacedCause');
    expect(tr.editor.ai.unplaced.BED_HAS_HEADBOARD).toBe('Yatağın kendi başlığı var: ayrı başlık eklenmedi');
    expect(en.editor.ai.unplaced.BED_HAS_HEADBOARD).toBe('The bed has its own headboard: no separate one added');
  });

  it('AI-07 E6d: shows the ROOM_TYPE cause', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { unplaced: { category: string; cause?: string }[] }).unplaced.find((u) => u.category === 'berjer')!.cause = 'ROOM_TYPE';
    });
    expect(q('[data-testid="ai-group-unplaced"]')!.textContent).toContain('editor.ai.unplacedCause.ROOM_TYPE');
  });

  it('AI-07 E6d: a met colour wish is a chip', async () => {
    render();
    await toReview();
    expect(q('[data-testid="ai-wish-s3"]')!.textContent).toBe('editor.ai.wish.matched {"colours":"gri"}');
    expect(q('[data-testid="ai-wish-s2"]')).toBeNull();
  });

  it('AI-07 E6d: an unmet colour wish is a warning line, hidden after a "başka öner" swap', async () => {
    render();
    await toReview((p) => {
      (p.slots.find((s) => s.slotId === 's3') as unknown as { wish: { matched: boolean } }).wish.matched = false;
    });
    const line = q('[data-testid="ai-wish-s3"]')!;
    expect(line.tagName).toBe('P');
    expect(line.textContent).toBe('editor.ai.wish.unmatched {"colours":"gri"}');
    const other = fixture.products.find((x) => x.categorySlug === 'boya' && x.id !== fixture.response.slots.find((s) => s.slotId === 's3')!.productId)!;
    act(() => ai().setSelection({ ...ai().selection, swaps: { s3: { productId: other.id } } }));
    expect(q('[data-testid="ai-wish-s3"]')).toBeNull();
  });

  it('AI-07 E6e: lists unmet wishes above the unplaced group as plain text, and shows nothing without them', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { unmet: string[] }).unmet = ['piyano', '<b>x</b>'];
    });
    const section = q('[data-testid="ai-group-unmet"]')!;
    expect(section.textContent).toContain('editor.ai.unmet.title');
    expect(section.textContent).toContain('editor.ai.unmet.hint');
    expect([...section.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['piyano', '<b>x</b>']);
    expect(section.querySelector('b')).toBeNull();
    expect(section.compareDocumentPosition(q('[data-testid="ai-group-unplaced"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('AI-07 E6e: a receipt without unmet shows no unmet section', async () => {
    render();
    await toReview((p) => {
      delete (p as unknown as { unmet?: string[] }).unmet;
    });
    expect(q('[data-testid="ai-review"]')).toBeTruthy();
    expect(q('[data-testid="ai-group-unmet"]')).toBeNull();
  });

  it('AI-15/16: "Tasarımcı notları" sits under the title after the alerts, open, with kind labels and plain-text bullets; it collapses', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { notes: { kind: string; text: string }[] }).notes[2]!.text = '<b>Bir lambader</b> eklenebilir.';
    });
    const block = q('[data-testid="ai-designer-notes"]')!;
    expect(block).toBeTruthy();
    const header = q('[data-testid="ai-review"] header')!;
    expect(header.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // AI-16 F6: the downgrade alert (the fixture has downgrades) comes before the notes.
    const downgradeAlert = [...host.querySelectorAll('div')].find((el) => (el.textContent ?? '').startsWith('editor.ai.downgrades'))!;
    expect(downgradeAlert).toBeTruthy();
    expect(downgradeAlert.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.compareDocumentPosition(q('[data-testid="ai-group-furniture"]') ?? q('[data-testid^="ai-group-"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const toggle = block.querySelector('button')!;
    expect(toggle.textContent).toContain('editor.ai.notes.title');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const list = block.querySelector('ul')!;
    expect(list.id).not.toBe('');
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
    const items = [...block.querySelectorAll('[data-testid="ai-designer-note"]')].map((li) => li.textContent);
    expect(items).toEqual([
      `editor.ai.notes.kind.COLOR_LIGHT: ${proposalOf().notes![0]!.text}`,
      `editor.ai.notes.kind.LAYOUT: ${proposalOf().notes![1]!.text}`,
      'editor.ai.notes.kind.IDEA: <b>Bir lambader</b> eklenebilir.',
    ]);
    expect(block.querySelector('b')).toBeNull();
    click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(list.hidden).toBe(true);
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
  });

  it('AI-15: no notes, no block', async () => {
    render();
    await toReview((p) => {
      delete (p as unknown as { notes?: unknown }).notes;
    });
    expect(q('[data-testid="ai-review"]')).toBeTruthy();
    expect(q('[data-testid="ai-designer-notes"]')).toBeNull();
  });

  it('AI-15: a "Başka öner" swap keeps the notes and hides the downgrade of the swapped slot', async () => {
    render();
    await toReview();
    const downgrades = proposalOf().band!.downgrades;
    const alertText = () => [...host.querySelectorAll('[role="alert"], [role="status"], div')].map((el) => el.textContent ?? '').find((t) => t.startsWith('editor.ai.downgrades')) ?? null;
    expect(alertText()).toContain(`"count":${downgrades.length}`);
    const swapped = downgrades[0]!;
    const other = fixture.products.find((x) => x.id !== swapped.toProductId && x.id !== swapped.fromProductId && x.categorySlug === fixture.response.slots.find((s) => s.slotId === swapped.slotId)!.category);
    act(() => ai().setSelection({ ...ai().selection, swaps: { [swapped.slotId]: { productId: (other ?? fixture.products[0]!).id } } }));
    expect(alertText()).toContain(`"count":${downgrades.length - 1}`);
    expect(q('[data-testid="ai-designer-notes"]')).toBeTruthy();
    expect(host.querySelectorAll('[data-testid="ai-designer-note"]')).toHaveLength(3);
  });

  it('AI-15: the request carries the UI language as locale; both locales carry the block texts', async () => {
    apiMock.mockReturnValue(new Promise(() => {}));
    render();
    typeInto(host.querySelector('textarea')!, 'Sade bir oda');
    click(q('[data-testid="ai-submit"]'));
    await flush();
    const body = (apiMock.mock.calls[0]![1] as { body?: Record<string, unknown> } | undefined)?.body;
    expect(['tr', 'en']).toContain(body?.locale);
    for (const locale of [tr, en] as unknown as { editor: { ai: { notes: { title: string; kind: Record<string, string> } } } }[]) {
      expect(locale.editor.ai.notes.title).toBeTruthy();
      expect(Object.keys(locale.editor.ai.notes.kind).sort()).toEqual(['COLOR_LIGHT', 'IDEA', 'LAYOUT']);
    }
  });

  it('renders a rationale note as plain text', async () => {
    render();
    await toReview((p) => {
      p.slots.find((s) => s.slotId === 's7')!.rationale!.note = '<img src=x onerror=alert(1)>';
    });
    expect(q('[data-testid="ai-review-row-s7"]')!.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(host.querySelector('img[onerror]')).toBeNull();
  });

  it('PICKED rows have no "Ekle" during review, but in the applied state "Ekle" adds a MANUAL item', async () => {
    render();
    await toReview((p) => {
      p.mode = 'PICK_ONLY';
      p.slots = p.slots.map((s) => (s.slotId === slotIdOf('sehpa') ? { ...s, status: 'PICKED', itemIds: [] } : s));
      p.aiItemIds = p.aiItemIds.filter((id) => id !== itemIdOf('sehpa'));
      p.scene.items = p.scene.items.filter((i) => i.id !== itemIdOf('sehpa'));
    });
    expect(q('[data-testid="ai-group-picked"]')).toBeTruthy();
    expect(byText('editor.ai.add')).toBeUndefined();
    click(q('[data-testid="ai-apply"]'));
    expect(ai().phase).toBe('applied');
    const add = q(`[data-testid="ai-add-${slotIdOf('sehpa')}"]`);
    click(add);
    const added = editor().scene!.items.find((i) => i.productId === chosenProductOf('sehpa') && i.id !== USER_ITEM_ID);
    expect(added?.origin).toBe('MANUAL');
    expect(q('[data-testid="ai-place-all"]')).toBeTruthy();
    click(q('[data-testid="ai-place-all"]'));
    expect(text()).toContain('editor.ai.confirm.placeAll');
    click(q('[data-testid="ai-place-all-confirm"]'));
    expect(ai().form).toMatchObject({ mode: 'PLACE_ONLY', pins: [chosenProductOf('sehpa')], moveConsent: false });
  });

  it('"Yeniden öner" asks for confirmation and then sends a NEW key with the unchanged form (M3)', async () => {
    render();
    await toReview();
    const first = (apiMock.mock.calls[0]![1] as { body: { requestKey: string } }).body.requestKey;
    click(byText('editor.ai.again'));
    expect(text()).toContain('editor.ai.confirm.again');
    click(q('[data-testid="ai-again-confirm"]'));
    expect(ai().phase).toBe('idle');
    expect(editor().aiPhase).toBe('idle');
    click(q('[data-testid="ai-submit"]'));
    await flush();
    const keys = apiMock.mock.calls
      .filter(([path]) => String(path).endsWith('/ai/propose'))
      .map(([, options]) => (options as { body: { requestKey: string } }).body.requestKey);
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(first);
  });

  it('while the products load or failed there is always "Vazgeç" and "Sonra getir" (M1)', async () => {
    vi.mocked(fetchProductsBatch).mockReturnValue(new Promise(() => {}));
    render();
    await toReview();
    expect(ai().productsStatus).toBe('loading');
    expect(q('[data-testid="ai-review-exit"]')).toBeTruthy();
    expect(editor().aiPhase).toBe('review');
    vi.mocked(fetchProductsBatch).mockRejectedValue(new Error('404'));
    click(q('[data-testid="ai-discard"]'));
    expect(editor().aiPhase).toBe('idle');
    expect(ai().phase).toBe('idle');
    // the failed batch: retry fails again, "Sonra getir" still unlocks and keeps the request
    act(() => ai().refreshResume());
    apiMock.mockImplementation(async () => proposal());
    click(q('[data-testid="ai-submit"]'));
    await flush();
    expect(ai().productsStatus).toBe('error');
    expect(q('[data-testid="ai-products-retry"]')).toBeTruthy();
    click(q('[data-testid="ai-products-retry"]'));
    await flush();
    expect(ai().productsStatus).toBe('error');
    click(q('[data-testid="ai-later"]'));
    expect(editor().aiPhase).toBe('idle');
    expect(q('[data-testid="ai-resume"]')).toBeTruthy();
  });

  it('Uygula applies once and calls accept only after the save, with the saved version and no client counts (S3.1)', async () => {
    render();
    await toReview();
    const apply = vi.spyOn(editor(), 'applyAiProposal');
    expect(q('[data-testid="ai-apply"]')).toHaveProperty('disabled', false);
    click(q('[data-testid="ai-apply"]'));
    await flush();
    expect(editor().past).toHaveLength(1);
    expect(apply).not.toHaveBeenCalledTimes(2);
    const accepts = () => apiMock.mock.calls.filter(([path]) => String(path).endsWith('/accept'));
    expect(accepts()).toHaveLength(0);
    const savedVersion = editor().version + 1;
    act(() => editor().markSaved(savedVersion, editor().scene!));
    await flush();
    expect(accepts()).toHaveLength(1);
    const body = (accepts()[0]![1] as { body: Record<string, unknown> }).body;
    expect(body.savedVersion).toBe(savedVersion);
    expect(body).not.toHaveProperty('applied');
    expect(q('[data-testid="ai-applied"]')).toBeTruthy();
    click(q('[data-testid="ai-undo"]'));
    expect(editor().scene).toEqual(fixture.request.scene);
  });

  it('Uygula is disabled on a BLOCK and on the item quota, and a saved design (version bump) does not block it', async () => {
    client.setQueryData(meQueryKey, me(3, true, 3));
    render();
    await toReview();
    expect(text()).toContain('editor.ai.quotaItems');
    expect(q('[data-testid="ai-apply"]')).toHaveProperty('disabled', true);
    client.setQueryData(meQueryKey, me(3, true, null));
    act(() => editor().markSaved(4, editor().scene!));
    expect(editor().version).toBe(4);
    expect(q('[data-testid="ai-apply"]')).toHaveProperty('disabled', false);
    // a BLOCK in the merged preview
    act(() => {
      const sofa = ai().previewScene!.items.find((i) => i.id === 'item-ai-sofa')!;
      const clash = { ...ai().previewScene!, items: ai().previewScene!.items.map((i) => (i.id === 'item-ai-table' ? { ...i, position: { ...sofa.position } } : i)) };
      useAiStore.setState({ previewScene: clash, previewValidation: { issues: [{ severity: 'BLOCK', code: 'ITEM_OVERLAP', itemIds: ['a', 'b'], message: 'overlap' }], clearances: [] } as never });
    });
    expect(q('[data-testid="ai-apply"]')).toHaveProperty('disabled', true);
  });

  it('"Başka öner" shows trial-swapped cards, a non-fitting card is disabled, choosing one changes the total', async () => {
    render();
    // a table alternative that fits, and a curtain (wall-anchored) that cannot take the table's place
    const fits = otherProductOf('sehpa');
    const wallProduct = chosenProductOf('perde');
    apiMock.mockImplementation(async (path, options) => {
      if (String(path).endsWith('/alternatives')) {
        const slotId = (options as { body: { slotId: string } }).body.slotId;
        return slotId === slotIdOf('sehpa')
          ? { alternatives: [{ productId: fits, unitPrice: 8000 }, { productId: wallProduct, unitPrice: 2800 }], more: false }
          : { alternatives: [{ productId: otherProductOf('parke', 'SURFACE'), unitPrice: 650 }], more: false };
      }
      return proposal();
    });
    ai().setForm({ brief: 'x', max: 60_000 });
    act(() => {
      ai().submit();
    });
    await flush();
    const before = q('[data-testid="ai-total"]')!.textContent;
    click(q(`[data-testid="ai-alt-btn-${slotIdOf('sehpa')}"]`));
    await flush();
    expect(q(`[data-testid="ai-alt-${fits}"]`)).toHaveProperty('disabled', false);
    expect(q(`[data-testid="ai-alt-${wallProduct}"]`)).toHaveProperty('disabled', true);
    expect(text()).toContain('editor.ai.alternatives.noFit');
    click(q(`[data-testid="ai-alt-${fits}"]`));
    expect(q('[data-testid="ai-total"]')!.textContent).not.toBe(before);
    expect(text()).toContain('editor.ai.alternatives.swapped');
    click(q(`[data-testid="ai-alt-btn-${slotIdOf('parke')}"]`));
    await flush();
    const surface = apiMock.mock.calls.filter(([path]) => String(path).endsWith('/alternatives')).at(-1)!;
    expect('maxUnitPrice' in (surface[1] as { body: object }).body).toBe(false);
  });

  it('"Bütçeyi X TL aşıyor" shows whenever the added total is above the band', async () => {
    render();
    await toReview((p) => {
      p.band.max = 1000;
    });
    expect(q('[data-testid="ai-over-budget"]')).toBeTruthy();
    expect(q('[data-testid="ai-apply"]')).toHaveProperty('disabled', false);
  });
});

describe('AI-20b existing-item suggestions', () => {
  const from = { productId: '00000000-0000-4000-8000-000000000073', position: { x: 4.6, y: 0, z: 3.4 }, rotationY: 0 };
  const remove = { id: 'x1', itemId: 'item-user-1', action: 'REMOVE', reason: 'FLOW', note: 'Geçişi daraltıyor.', from, priceDeltaTry: -17_500 };
  // Onto the new sofa's spot: an overlap (a WARNING the solver treats as unsafe).
  const clash = { id: 'x2', itemId: 'item-user-1', action: 'MOVE', reason: 'FLOW', note: null, from, to: { position: { x: 3.62, y: 0, z: 1.7 }, rotationY: 0 }, priceDeltaTry: 0 };
  const withSuggestions = (p: RawProposal) => { (p as unknown as Record<string, unknown>).existingSuggestions = [remove, clash]; };

  it('rows render off with the note as plain text; turning one on adds the signed "existing items" line to the footer', async () => {
    render();
    await toReview(withSuggestions);
    expect(q('[data-testid="ai-group-suggestions"]')).toBeTruthy();
    expect(q('[data-testid="ai-switch-x1"]')!.getAttribute('aria-checked')).toBe('false');
    expect(q('[data-testid="ai-review-row-x1"]')!.textContent).toContain('Geçişi daraltıyor.');
    expect(q('[data-testid="ai-suggestions-total"]')).toBeNull();
    const before = q('[data-testid="ai-total"]')!.textContent;
    click(q('[data-testid="ai-switch-x1"]'));
    await flush();
    expect(q('[data-testid="ai-switch-x1"]')!.getAttribute('aria-checked')).toBe('true');
    expect(q('[data-testid="ai-suggestions-total"]')).toBeTruthy();
    expect(q('[data-testid="ai-total"]')!.textContent).not.toBe(before);
    expect(q('[data-testid="ai-row-total-x1"]')!.textContent).toContain('−');
  });

  it('architect review 4: a suggestion that makes an unsafe overlap disables "Uygula"', async () => {
    render();
    await toReview(withSuggestions);
    click(q('[data-testid="ai-switch-x2"]'));
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(q('[data-testid="ai-suggestion-unsafe"]')).toBeTruthy();
    expect(ai().suggestionUnsafe).toBe(true);
    expect((q('[data-testid="ai-apply"]') as HTMLButtonElement).disabled).toBe(true);
    click(q('[data-testid="ai-switch-x2"]'));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(q('[data-testid="ai-suggestion-unsafe"]')).toBeNull();
  });
});

describe('whole-room rearrange review (PLACE_ONLY with consent)', () => {
  type Raw = { mode: string; slots: unknown[]; aiItemIds: string[]; scene: { items: { id: string; position: { x: number } }[] }; band: unknown; warnings: unknown[]; unplaced: unknown[]; cost: unknown };
  const moveOnly = (shift: number) => (p: RawProposal) => {
    const raw = p as unknown as Raw;
    raw.mode = 'PLACE_ONLY'; raw.slots = []; raw.warnings = []; raw.unplaced = []; raw.band = null;
    raw.scene = structuredClone(fixture.request.scene) as unknown as Raw['scene'];
    raw.aiItemIds = raw.scene.items.map((i) => i.id);
    raw.scene.items[0]!.position.x += shift;
  };
  const run = async (shift: number) => {
    render();
    apiMock.mockImplementation(async (path) => (String(path).endsWith('/accept') ? { ok: true } : proposal(moveOnly(shift))));
    ai().setForm({ mode: 'PLACE_ONLY', moveConsent: true, brief: 'Düzenle', min: null, max: null });
    act(() => { ai().submit(); });
    await flush();
  };
  it('a proposal that moves items shows a preview, an enabled Uygula and a move-only subtitle', async () => {
    await run(-0.3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(editor().aiPreview).not.toBeNull();
    expect(q('[data-testid="ai-review-subtitle"]')!.textContent).toContain('editor.ai.concept.moves {"count":1}');
    expect((q('[data-testid="ai-apply"]') as HTMLButtonElement).disabled).toBe(false);
    expect(q('[data-testid="ai-review-nochange"]')).toBeNull();
  });
  it('a proposal that changes nothing says so (no moved rows, no preview, Uygula disabled)', async () => {
    await run(0);
    expect(editor().aiPreview).toBeNull();
    expect(q('[data-testid="ai-review-nochange"]')).toBeTruthy();
    expect(q('[data-testid^="ai-review-row-moved"]')).toBeNull();
    expect((q('[data-testid="ai-apply"]') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('AI-07 E6f opening suggestion', () => {
  const resize = () => (fixture.response as unknown as { openingResizes: { slotId: string; openingId: string; productId: string }[] }).openingResizes[0]!;
  const roomView = (over: Record<string, unknown> = {}) => ({
    id: 'room-1', name: 'Salon', source: 'TEMPLATE', originClass: 'A', isTemplate: false, templateKey: null, area: 22.68, ceilingHeight: 2.85,
    document: structuredClone(fixture.room), designCount: 1, createdAt: 'x', updatedAt: '2026-10-30T10:00:00.000Z', ...over,
  });
  // These cases drive the room query themselves (pending, 404, loaded later).
  beforeEach(() => client.removeQueries({ queryKey: ['room', 'room-1'] }));
  /** Review, then "Uygula"; the GET of the room answers with `room` (or never, while `room` is null). */
  async function toApplied(room: Record<string, unknown> | null) {
    render();
    await toReview();
    apiMock.mockImplementation(async (path) => {
      if (String(path) === '/rooms/room-1') return room ?? new Promise(() => undefined);
      return String(path).endsWith('/accept') ? { ok: true } : proposal();
    });
    click(q('[data-testid="ai-apply"]'));
    expect(ai().phase).toBe('applied');
    await flush();
  }

  it('the review shows the suggestion in the NO_FIT row, joined by slotId: name, price, the change and the after-apply hint', async () => {
    render();
    await toReview();
    const row = q(`[data-testid="ai-resize-row-${resize().slotId}"]`)!;
    expect(row.textContent).toContain('PVC Pencere 200');
    expect(row.textContent).toContain('editor.ai.resize.change');
    expect(row.textContent).toContain('"from":"1,80 × 1,20 m","to":"2,00 × 1,30 m"');
    expect(row.textContent).toContain('editor.ai.resize.afterApply');
    expect(row.querySelector('[role="switch"]')).toBeNull();
    expect(q('[data-testid="ai-group-unplaced"]')!.textContent).not.toContain('editor.ai.unplaced.NO_FIT');
    // Not in the totals: the suggested product is not part of the merged preview.
    expect(ai().previewScene!.openings.some((o) => o.productId === resize().productId)).toBe(false);
  });

  it('a malformed list is dropped, the NO_FIT row stays a plain line', async () => {
    render();
    await toReview((p) => {
      (p as unknown as { openingResizes: unknown }).openingResizes = [{ slotId: 1 }];
    });
    expect(q(`[data-testid="ai-resize-row-${resize().slotId}"]`)).toBeNull();
    expect(q('[data-testid="ai-group-unplaced"]')!.textContent).toContain('editor.ai.unplaced.NO_FIT');
  });

  it('the applied card waits for the room query, then states the room-plan change; one design: no other-designs line', async () => {
    await toApplied(null);
    expect(q('[data-testid="ai-resize-cards"]')).toBeNull();
    act(() => client.setQueryData(['room', 'room-1'], roomView()));
    await flush();
    const card = q(`[data-testid="ai-resize-card-${resize().slotId}"]`)!;
    expect(card.textContent).toContain('editor.ai.resize.roomPlan');
    expect(card.textContent).toContain('editor.ai.resize.currentOnly');
    expect(q(`[data-testid="ai-resize-others-${resize().slotId}"]`)).toBeNull();
    expect(q(`[data-testid="ai-resize-scanned-${resize().slotId}"]`)).toBeNull();
    expect(q(`[data-testid="ai-resize-approve-${resize().slotId}"]`)!.textContent).toBe('editor.ai.resize.approve.WINDOW');
  });

  it('a room in several designs warns that the others are not checked and asks again; a scanned room shows the re-check note', async () => {
    await toApplied(roomView({ designCount: 3, source: 'CAPTURE' }));
    const id = resize().slotId;
    expect(q(`[data-testid="ai-resize-others-${id}"]`)!.textContent).toBe('editor.ai.resize.otherDesigns.WINDOW {"count":3}');
    expect(q(`[data-testid="ai-resize-scanned-${id}"]`)!.textContent).toBe('editor.ai.resize.scanned');
    click(q(`[data-testid="ai-resize-approve-${id}"]`));
    expect(text()).toContain('editor.ai.resize.confirmOthers {"count":3}');
    expect(apiMock.mock.calls.some(([, init]) => (init as { method?: string } | undefined)?.method === 'PATCH')).toBe(false);
    expect(q(`[data-testid="ai-resize-approve-${id}"]`)!.textContent).toBe('editor.ai.resize.confirm');
  });

  it('a non-owner (room query 404) sees no card', async () => {
    render();
    await toReview();
    apiMock.mockImplementation(async (path) => {
      if (String(path) === '/rooms/room-1') throw err(404, 'NOT_FOUND');
      return String(path).endsWith('/accept') ? { ok: true } : proposal();
    });
    click(q('[data-testid="ai-apply"]'));
    await flush();
    await flush();
    expect(q('[data-testid="ai-resize-cards"]')).toBeNull();
  });

  it('"Pencereyi değiştir ve tak" resizes through the room PATCH and fits the product; "Geri al" of the apply is gone, the card says it stays', async () => {
    const r = (fixture.response as unknown as { openingResizes: { slotId: string; openingId: string; productId: string; to: { width: number; height: number; offset: number } }[] }).openingResizes[0]!;
    const resized = { ...structuredClone(fixture.room), openings: fixture.room.openings.map((o) => (o.id === r.openingId ? { ...o, ...r.to } : o)) };
    await toApplied(roomView());
    expect(q('[data-testid="ai-undo"]')).toBeTruthy();
    apiMock.mockImplementation(async (path, init) => {
      if ((init as { method?: string } | undefined)?.method === 'PATCH') return roomView({ document: resized, updatedAt: '2026-10-30T10:05:00.000Z' });
      if (String(path) === '/rooms/room-1') return roomView();
      return { ok: true };
    });
    click(q(`[data-testid="ai-resize-approve-${r.slotId}"]`));
    await flush();
    expect(apiMock.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PATCH')).toHaveLength(1);
    expect(editor().room!.openings.find((o) => o.id === r.openingId)).toMatchObject(r.to);
    expect(editor().scene!.openings.find((o) => o.openingId === r.openingId)?.productId).toBe(r.productId);
    expect(q(`[data-testid="ai-resize-card-${r.slotId}"]`)!.textContent).toContain('editor.ai.resize.done.WINDOW');
    expect(q('[data-testid="ai-undo"]')).toBeNull();
    // The editor's undo takes the product (and rail) back; the card offers "tak" again, the room stays changed.
    act(() => editor().undo());
    expect(q(`[data-testid="ai-resize-card-${r.slotId}"]`)!.textContent).not.toContain('editor.ai.resize.done.WINDOW');
    expect(q(`[data-testid="ai-resize-approve-${r.slotId}"]`)).toBeTruthy();
    expect(editor().room!.openings.find((o) => o.id === r.openingId)).toMatchObject(r.to);
  });

  it('security L2: the card shows the current product price, not the receipt price', async () => {
    const r = resize();
    vi.mocked(fetchProductsBatch).mockResolvedValue(structuredClone(fixture.products).map((p) => (p.id === r.productId ? { ...p, price: 3_100 } : p)));
    await toApplied(roomView());
    const card = q(`[data-testid="ai-resize-card-${r.slotId}"]`)!;
    expect(card.textContent).toContain('3.100');
    expect(card.textContent).not.toContain('2.400');
  });

  it('"Şimdi değil" hides the card and leaves the room untouched', async () => {
    await toApplied(roomView());
    const room = editor().room;
    click(q(`[data-testid="ai-resize-dismiss-${resize().slotId}"]`));
    expect(q(`[data-testid="ai-resize-card-${resize().slotId}"]`)).toBeNull();
    expect(editor().room).toBe(room);
  });
});

describe('error view', () => {
  const show = (error: unknown, version = 3) => {
    const klass = classifyAiError(error, version);
    act(() => {
      useAiStore.setState({ phase: 'error', error: { klass, error } });
    });
    render();
    return klass;
  };
  it.each([
    [new TypeError('offline'), 'editor.ai.errors.NETWORK', 'ai-retry'],
    [err(400, 'VALIDATION_FAILED'), 'editor.ai.errors.VALIDATION_FAILED', 'ai-back'],
    [err(409, 'VERSION_CONFLICT', { currentVersion: 3 }), 'editor.ai.errors.VERSION_CONFLICT_REFRESH', 'ai-renew'],
    [err(502, 'AI_OUTPUT_FAILED'), 'editor.ai.errors.AI_OUTPUT_FAILED', 'ai-retry'],
    [err(429, 'AI_DAILY_LIMIT', { limit: 10 }), 'editor.ai.errors.AI_DAILY_LIMIT', 'ai-back'],
    [err(403, 'QUOTA_EXCEEDED', { action: 'ai.propose' }), 'editor.ai.quota.ai_propose', 'ai-upsell'],
    [err(422, 'AI_PROPOSAL_FAILED', { reason: 'BUDGET_TOO_LOW', minimumTotal: 9000 }), 'editor.ai.proposalFailed.BUDGET_TOO_LOW', 'ai-back'],
  ])('renders the copy and the action for %#', (error, copy, hook) => {
    show(error);
    expect(text()).toContain(copy);
    expect(q(`[data-testid="${hook}"]`)).toBeTruthy();
  });

  it.each([
    [err(403, 'QUOTA_EXCEEDED', { action: 'design.place' })],
    [err(403, 'FEATURE_NOT_IN_PLAN')],
    [err(409, 'VERSION_CONFLICT', { currentVersion: 3 })],
    [new TypeError('offline')],
  ])('always has a way back to the form (S2) for %#', (error) => {
    show(error);
    click(q('[data-testid="ai-back"]'));
    expect(ai().phase).toBe('idle');
  });

  it('the reload error offers to close the panel', () => {
    const onClose = vi.fn();
    const klass = classifyAiError(err(409, 'VERSION_CONFLICT', { currentVersion: 9 }), 3);
    act(() => useAiStore.setState({ phase: 'error', error: { klass, error: err(409, 'VERSION_CONFLICT', { currentVersion: 9 }) } }));
    render(onClose);
    expect(q('[data-testid="ai-back"]')).toBeNull();
    click(q('[data-testid="ai-close"]'));
    expect(onClose).toHaveBeenCalled();
  });

  it('an unknown outcome offers "Sonra getir" and the editor is unlocked', () => {
    show(new TypeError('offline'));
    expect(q('[data-testid="ai-later"]')).toBeTruthy();
    expect(editor().aiPhase).toBe('idle');
  });
});

describe('phone sheet height follows the phase (AI-12 F1, shared Sheet snaps)', () => {
  const snap = () => editor().sheetSnap;

  it('opens the form at full and pending at small', async () => {
    render();
    expect(snap()).toBe('full');
    apiMock.mockReturnValue(new Promise(() => {}));
    act(() => ai().setForm({ brief: 'Sade bir oda', max: 60_000 }));
    act(() => {
      ai().submit();
    });
    await flush();
    expect(ai().phase).toBe('pending');
    expect(snap()).toBe('small');
  });

  it('review opens at half', async () => {
    render();
    await toReview();
    expect(ai().phase).toBe('review');
    expect(snap()).toBe('half');
  });

  it('review and pending leave the editor canvas live: the shared sheet has no dim layer', async () => {
    render();
    await toReview();
    expect(q('[data-testid="editor-sheet-panel"] button.absolute.inset-0')).toBeNull();
  });

  it('the review footer measures peek and clears the home indicator', async () => {
    render();
    await toReview();
    const footer = q('[data-testid="ai-footer"]')!;
    expect(footer.hasAttribute('data-sheet-footer')).toBe(true);
    expect(footer.className).toContain('pb-[max(0.75rem,env(safe-area-inset-bottom))]');
  });
});

describe('AiError', () => {
  it('renders nothing without a failure', () => {
    act(() => root.render(<QueryClientProvider client={client}><MemoryRouter><AiError /></MemoryRouter></QueryClientProvider>));
    expect(q('[data-testid="ai-error"]')).toBeNull();
  });
});


describe('AI-24 brief photos', () => {
  const choose = async (count: number) => {
    const picker = q('[data-testid="ai-photo-picker"]') as HTMLInputElement;
    Object.defineProperty(picker, 'files', { configurable: true, value: Array.from({ length: count }, (_, i) => new File(['x'], `photo${i}.jpg`, { type: 'image/jpeg' })) });
    await act(async () => { picker.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  beforeEach(() => vi.mocked(prepareBriefPhoto).mockReset().mockImplementation(async () => ({ mediaType: 'image/jpeg', data: 'form-only-photo' })));

  it('requires explicit consent before picking and links to the privacy page', async () => {
    render();
    expect((q('[data-testid="ai-photo-picker"]') as HTMLInputElement).disabled).toBe(true);
    expect(host.querySelector('a[href="/privacy"]')).not.toBeNull();
    click(q('[data-testid="ai-photo-consent"]'));
    expect((q('[data-testid="ai-photo-picker"]') as HTMLInputElement).disabled).toBe(false);
    await choose(1);
    expect(host.querySelectorAll('img[src^="data:image/jpeg"]')).toHaveLength(1);
    expect(JSON.stringify(ai())).not.toContain('form-only-photo');
    expect(JSON.stringify(localStorage)).not.toContain('form-only-photo');
    click(q('[data-testid="ai-photo-consent"]'));
    expect(host.querySelectorAll('img[src^="data:image/jpeg"]')).toHaveLength(0);
    expect((q('[data-testid="ai-photo-picker"]') as HTMLInputElement).disabled).toBe(true);
  });

  it('caps selection at ten and permits removal', async () => {
    render(); click(q('[data-testid="ai-photo-consent"]'));
    await choose(11);
    expect(prepareBriefPhoto).toHaveBeenCalledTimes(10);
    expect(host.querySelectorAll('img[src^="data:image/jpeg"]')).toHaveLength(10);
    expect((q('[data-testid="ai-photo-picker"]') as HTMLInputElement).disabled).toBe(true);
    expect(text()).toContain('editor.ai.photos.errors.limit');
    click(host.querySelector('button[aria-label^="editor.ai.photos.remove"]'));
    expect(host.querySelectorAll('img[src^="data:image/jpeg"]')).toHaveLength(9);
    expect((q('[data-testid="ai-photo-picker"]') as HTMLInputElement).disabled).toBe(false);
  });

  it('submits the photo request shape without putting photos in the form or resumable job state', async () => {
    apiMock.mockResolvedValue(proposal());
    render(); fill(); click(q('[data-testid="ai-photo-consent"]')); await choose(1);
    act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    const body = (apiMock.mock.calls.find(([path]) => String(path).endsWith('/ai/propose'))![1] as { body: Record<string, unknown> }).body;
    expect(body).toMatchObject({ images: [{ mediaType: 'image/jpeg', data: 'form-only-photo' }], imageConsent: true });
    expect(JSON.stringify(ai())).not.toContain('form-only-photo');
    expect(JSON.stringify(localStorage)).not.toContain('form-only-photo');
  });

  it.each(['PICK_ONLY', 'PLACE_ONLY'])('does not restore a pending conversion after switching to %s', async (mode) => {
    let finish!: (photo: Awaited<ReturnType<typeof prepareBriefPhoto>>) => void;
    vi.mocked(prepareBriefPhoto).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(); click(q('[data-testid="ai-photo-consent"]')); await choose(1);
    expect(text()).toContain('editor.ai.photos.preparing');
    click(host.querySelector(`input[value="${mode}"]`));
    await act(async () => { finish({ mediaType: 'image/jpeg', data: 'cancelled-photo' }); });
    if (mode === 'PLACE_ONLY') click(host.querySelector('input[value="FULL_ROOM"]'));
    expect(host.querySelectorAll('img[src^="data:image/jpeg"]')).toHaveLength(0);
    expect((q('[data-testid="ai-photo-consent"]') as HTMLInputElement).checked).toBe(false);
    expect((q('[data-testid="ai-photo-picker"]') as HTMLInputElement).disabled).toBe(true);
    expect(text()).not.toContain('editor.ai.photos.preparing');
    expect(JSON.stringify(ai())).not.toContain('cancelled-photo');
  });

  it('does not restore a pending conversion after consent is revoked', async () => {
    let finish!: (photo: Awaited<ReturnType<typeof prepareBriefPhoto>>) => void;
    vi.mocked(prepareBriefPhoto).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(); click(q('[data-testid="ai-photo-consent"]')); await choose(1);
    click(q('[data-testid="ai-photo-consent"]'));
    await act(async () => { finish({ mediaType: 'image/jpeg', data: 'revoked-photo' }); });
    expect(host.querySelectorAll('img[src^="data:image/jpeg"]')).toHaveLength(0);
    expect((q('[data-testid="ai-photo-picker"]') as HTMLInputElement).disabled).toBe(true);
    expect(text()).not.toContain('editor.ai.photos.preparing');
    expect(JSON.stringify(ai())).not.toContain('revoked-photo');
  });

  it('discards selected photos when switching to placement-only mode', async () => {
    render(); click(q('[data-testid="ai-photo-consent"]')); await choose(1);
    click(host.querySelector('input[value="PLACE_ONLY"]'));
    expect(q('[data-testid="ai-photo-picker"]')).toBeNull();
    click(host.querySelector('input[value="FULL_ROOM"]'));
    expect(host.querySelectorAll('img[src^="data:image/jpeg"]')).toHaveLength(0);
    expect((q('[data-testid="ai-photo-consent"]') as HTMLInputElement).checked).toBe(false);
  });
});
