// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { ExternalProductsCard } from './ExternalProductsCard';
import type { ExternalProduct } from './externalProducts.api';
import type { ProjectDetail } from './projects.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body?: unknown }[],
  handler: (_path: string, _method: string, _body: unknown): unknown => undefined,
}));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
    const method = options.method ?? 'GET';
    state.calls.push({ path, method, body: options.body });
    const result = state.handler(path, method, options.body);
    if (result instanceof Error) throw result;
    return result;
  },
}));
// useMe reads /users/me only for a signed-in principal.
vi.mock('../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }),
}));
const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const apiError = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });

const base = '/projects/p1/external-products';
const sofa: ExternalProduct = {
  id: 'e1', name: 'Kadife koltuk', kind: 'GENERAL', anchor: 'FLOOR', width: 2.1, depth: 0.955, height: 0.8, price: 45999,
  supplierName: 'Örnek Mobilya', link: 'https://www.ornek.example/koltuk', linkHost: 'ornek.example', photoUrl: 'https://cdn.example/p.webp',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
};
let rows: ExternalProduct[];
let photoAnswer: () => unknown;
let proTools: boolean;
const calls = (method: string) => state.calls.filter((c) => c.method === method);

beforeEach(() => {
  state.calls.length = 0;
  rows = [];
  proTools = true;
  photoAnswer = () => ({ ...sofa, photoUrl: 'https://cdn.example/new.webp' });
  state.handler = (path, method, body) => {
    if (path === '/users/me') return { id: 'u1', entitlements: { proTools } };
    if (path === base && method === 'GET') return rows;
    if (path === base && method === 'POST') {
      const made = { ...sofa, ...(body as object), id: 'e2', photoUrl: null };
      rows = [made, ...rows];
      return made;
    }
    if (method === 'PATCH') {
      rows = rows.map((r) => (path.endsWith(r.id) ? { ...r, ...(body as object) } : r));
      return rows[0];
    }
    if (path.endsWith('/photo')) {
      const answer = photoAnswer();
      if (method === 'DELETE' && !(answer instanceof Error)) rows = rows.map((r) => (path.includes(r.id) ? { ...r, photoUrl: null } : r));
      return answer;
    }
    if (method === 'DELETE') rows = rows.filter((r) => !path.endsWith(r.id));
    return undefined;
  };
});

async function card(features?: { externalProducts: boolean }, entry = '/') {
  const project = { id: 'p1', name: 'P', homes: [], ...(features ? { features } : {}) } as unknown as ProjectDetail;
  const view = await mount([{ path: '/', Component: () => <ExternalProductsCard project={project} /> }], entry);
  await flush();
  await flush();
  return view;
}
const on = { externalProducts: true };
const off = { externalProducts: false };
const pickFile = async (element: Element, file: File) => {
  const input = element.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
};
const fill = async (element: Element) => {
  await type(byLabel(element, 'Product name'), 'Rug');
  await type(byLabel(element, 'Width (cm)'), '200');
  await type(byLabel(element, 'Depth (cm)'), '300');
  await type(byLabel(element, 'Height (cm)'), '1');
};
const png = (size = 10, contentType = 'image/png') => new File([new Uint8Array(size)], 'p.png', { type: contentType });

describe('external products card (PRO-V1-8)', () => {
  it('takes the focus when the moodboard links to it', async () => {
    const group = (element: Element) => element.querySelector('[role="group"]');
    const plain = await card(on);
    expect(document.activeElement).not.toBe(group(plain.element));
    plain.done();
    const linked = await card(on, '/#platform-disi');
    expect(document.activeElement).toBe(group(linked.element));
    linked.done();
  });

  it('lists products with photo, size, price, supplier and a safe link', async () => {
    rows = [sofa, { ...sofa, id: 'e3', name: 'Halı', price: null, supplierName: null, link: 'javascript:alert(1)', linkHost: 'x', photoUrl: null }];
    const { element, done } = await card(on);
    const first = element.querySelector('[data-testid="external-product-e1"]')!;
    expect(first.textContent).toContain('Kadife koltuk');
    expect(first.textContent).toContain('210 × 95.5 × 80 cm');
    expect(first.textContent).toContain('45.999');
    expect(first.textContent).toContain('Örnek Mobilya');
    expect(first.querySelector('img')!.getAttribute('src')).toBe('https://cdn.example/p.webp');
    const link = first.querySelector('a')!;
    expect([link.getAttribute('href'), link.rel, link.target, link.textContent]).toEqual([sofa.link, 'noopener noreferrer nofollow', '_blank', 'ornek.example']);
    const second = element.querySelector('[data-testid="external-product-e3"]')!;
    expect(second.textContent).toContain('No price');
    expect(second.querySelector('a, img')).toBeNull();
    done();
  });

  it('explains itself when empty, and offers a retry when loading fails', async () => {
    const empty = await card(on);
    expect(empty.element.textContent).toContain('No products yet');
    empty.done();
    let fail = true;
    state.handler = (path) => (path === '/users/me' ? { id: 'u1', entitlements: { proTools } } : fail ? apiError(500, 'INTERNAL') : [sofa]);
    const { element, done } = await card(on);
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    expect(element.textContent).not.toContain('No products yet');
    fail = false;
    await click(buttonByText(element, 'Try again'));
    await flush();
    expect(element.textContent).toContain('Kadife koltuk');
    done();
  });

  it('adds a product in metres with its photo; the form says what administrators can see', async () => {
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    expect(element.textContent).toContain('not a person’s');
    expect(element.textContent).toContain('visible to Renoda administrators');
    await fill(element);
    await type(byLabel(element, 'Type'), 'RUG');
    expect((byLabel(element, 'Placement') as HTMLSelectElement).disabled).toBe(true);
    await type(byLabel(element, 'Link'), 'ornek.example/hali');
    await pickFile(element, png());
    await click(buttonByText(element, 'Save'));
    await flush();
    expect(calls('POST')).toEqual([{
      path: base, method: 'POST',
      body: { name: 'Rug', kind: 'RUG', anchor: 'FLOOR', width: 2, depth: 3, height: 0.01, price: null, supplierName: null, link: 'https://ornek.example/hali' },
    }]);
    const put = calls('PUT')[0]!;
    expect(put.path).toBe(`${base}/e2/photo`);
    expect((put.body as FormData).get('photo')).toBeInstanceOf(File);
    expect(element.querySelector('form')).toBeNull();
    expect(element.querySelector('[data-testid="external-product-e2"]')).not.toBeNull();
    done();
  });

  it('marks wrong fields and sends nothing', async () => {
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    await click(buttonByText(element, 'Save'));
    expect(byLabel(element, 'Product name')!.getAttribute('aria-invalid')).toBe('true');
    expect(byLabel(element, 'Width (cm)')!.getAttribute('aria-invalid')).toBe('true');
    expect(byLabel(element, 'Price (TRY)')!.getAttribute('aria-invalid')).toBeNull();
    expect(calls('POST')).toEqual([]);
    await pickFile(element, png(10, 'image/svg+xml'));
    expect(element.textContent).toContain('JPEG, PNG or WebP');
    done();
  });

  it('shows the server’s refusal in the form and keeps what was typed', async () => {
    const answer = state.handler;
    state.handler = (path, method, body) => (method === 'POST' ? apiError(400, 'SUPPLIER_NAME_PERSONAL') : answer(path, method, body));
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    await fill(element);
    await type(byLabel(element, 'Supplier (company name)'), '0555 000 00 01');
    await click(buttonByText(element, 'Save'));
    await flush();
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('company name');
    expect(byLabel(element, 'Product name')!.value).toBe('Rug');
    done();
  });

  it('a failed photo keeps the saved product and offers a retry that does not create it again', async () => {
    photoAnswer = () => apiError(500, 'INTERNAL');
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    await fill(element);
    await pickFile(element, png());
    await click(buttonByText(element, 'Save'));
    await flush();
    const row = element.querySelector('[data-testid="external-product-e2"]')!;
    expect(row.textContent).toContain('The product is saved, but its photo could not be uploaded');
    expect(buttonByText(row, 'Choose another photo')).toBeNull();
    photoAnswer = () => ({ ...sofa, id: 'e2' });
    await click(buttonByText(row, 'Try again'));
    await flush();
    expect(calls('POST')).toHaveLength(1);
    expect(calls('PUT')).toHaveLength(2);
    expect(element.textContent).not.toContain('could not be uploaded');
    done();
  });

  it('warns that a larger size grows the placed boxes, not when it gets smaller', async () => {
    rows = [sofa];
    const { element, done } = await card(on);
    await click(element.querySelector('[aria-label="Edit Kadife koltuk"]'));
    await type(byLabel(element, 'Width (cm)'), '200');
    expect(element.textContent).not.toContain('its box grows too');
    await type(byLabel(element, 'Width (cm)'), '220');
    expect(element.textContent).toContain('its box grows too');
    done();
  });

  it('edits a product and removes its photo', async () => {
    rows = [sofa];
    const { element, done } = await card(on);
    await click(element.querySelector('[aria-label="Edit Kadife koltuk"]'));
    expect(byLabel(element, 'Depth (cm)')!.value).toBe('95,5');
    await type(byLabel(element, 'Price (TRY)'), '');
    // Nothing is removed before Save; until then it can be taken back.
    await click(buttonByText(element, 'Remove photo'));
    expect(element.textContent).toContain('will be removed when you save');
    await click(buttonByText(element, 'Undo'));
    await click(buttonByText(element, 'Remove photo'));
    expect(calls('DELETE')).toEqual([]);
    await click(buttonByText(element, 'Save'));
    await flush();
    expect(calls('DELETE').map((c) => c.path)).toEqual([`${base}/e1/photo`]);
    expect(element.querySelector('[data-testid="external-product-e1"] img')).toBeNull();
    expect(calls('PATCH')).toMatchObject([{ path: `${base}/e1`, body: { name: 'Kadife koltuk', width: 2.1, depth: 0.955, price: null } }]);
    expect(element.querySelector('form')).toBeNull();
    done();
  });

  it('delete asks first and says what goes and what stays in the designs', async () => {
    rows = [sofa];
    const { element, done } = await card(on);
    await click(element.querySelector('[aria-label="Delete Kadife koltuk"]'));
    expect(calls('DELETE')).toEqual([]);
    const text = element.querySelector('[role="alert"]')!.textContent!;
    expect(text).toContain('The product and its photo will be deleted');
    expect(text).toContain('Boxes you placed in designs stay');
    await click(buttonByText(element, 'Delete'));
    await flush();
    expect(calls('DELETE').map((c) => c.path)).toEqual([`${base}/e1`]);
    expect(element.querySelector('[data-testid="external-product-e1"]')).toBeNull();
    done();
  });

  it('flag off: only stored products and only deleting; nothing without rows; no request to an older API', async () => {
    rows = [sofa];
    const stored = await card(off);
    expect(stored.element.textContent).toContain('Kadife koltuk');
    expect(buttonByText(stored.element, 'Add product')).toBeNull();
    expect(stored.element.querySelector('[aria-label="Edit Kadife koltuk"]')).toBeNull();
    expect(stored.element.querySelector('[aria-label="Delete Kadife koltuk"]')).not.toBeNull();
    stored.done();
    rows = [];
    const none = await card(off);
    expect(none.element.querySelector('[data-testid="project-external-products"]')).toBeNull();
    none.done();
    state.calls.length = 0;
    const old = await card();
    expect(old.element.querySelector('[data-testid="project-external-products"]')).toBeNull();
    expect(state.calls.filter((c) => c.path !== '/users/me')).toEqual([]);
    old.done();
  });

  it('a refused photo says why and offers another photo or closing the notice, not a retry that cannot succeed', async () => {
    photoAnswer = () => apiError(400, 'INVALID_IMAGE');
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    await fill(element);
    await pickFile(element, png());
    await click(buttonByText(element, 'Save'));
    await flush();
    const row = () => element.querySelector('[data-testid="external-product-e2"]')!;
    expect(row().textContent).toContain('40 megapixels');
    expect(buttonByText(row(), 'Try again')).toBeNull();
    expect(buttonByText(row(), 'Choose another photo')).not.toBeNull();
    await pickFile(row(), png(10, 'image/gif')); // refused here already: nothing is sent
    expect(calls('PUT')).toHaveLength(1);
    expect(row().textContent).toContain('JPEG, PNG or WebP');
    photoAnswer = () => ({ ...sofa, id: 'e2' });
    await pickFile(row(), png(20));
    await flush();
    expect(calls('PUT')).toHaveLength(2);
    expect(row().textContent).not.toContain('could not be uploaded');
    done();

    photoAnswer = () => apiError(413, 'PAYLOAD_TOO_LARGE');
    const second = await card(on);
    await click(buttonByText(second.element, 'Add product'));
    await fill(second.element);
    await pickFile(second.element, png());
    await click(buttonByText(second.element, 'Save'));
    await flush();
    expect(second.element.textContent).toContain('at most 10 MB');
    await click(buttonByText(second.element, 'Close'));
    expect(second.element.textContent).not.toContain('could not be uploaded');
    second.done();
  });

  it('shows that the photo is being uploaded', async () => {
    let answer!: (v: unknown) => void;
    photoAnswer = () => new Promise((resolve) => { answer = resolve; });
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    await fill(element);
    await pickFile(element, png());
    await click(buttonByText(element, 'Save'));
    await flush();
    const status = () => element.querySelector('[data-testid="external-product-e2"] [role="status"]');
    expect(status()!.textContent).toContain('Uploading the photo');
    await act(async () => { answer({ ...sofa, id: 'e2' }); });
    await flush();
    expect(status()).toBeNull();
    done();
  });

  it('keeps the keyboard in place: into the form, to the first wrong field, back to the button that opened it', async () => {
    rows = [sofa];
    const { element, done } = await card(on);
    const focused = () => document.activeElement;
    await click(buttonByText(element, 'Add product'));
    expect(focused()).toBe(byLabel(element, 'Product name'));
    await type(byLabel(element, 'Product name'), 'Rug');
    await click(buttonByText(element, 'Save'));
    expect(focused()).toBe(byLabel(element, 'Width (cm)'));
    await click(buttonByText(element, 'Cancel'));
    expect(focused()).toBe(buttonByText(element, 'Add product'));
    const edit = () => element.querySelector('[aria-label="Edit Kadife koltuk"]');
    await click(edit());
    await click(buttonByText(element, 'Save'));
    await flush();
    expect(focused()).toBe(edit());
    await click(buttonByText(element, 'Add product'));
    await fill(element);
    await pickFile(element, png(10, 'image/gif'));
    expect([...element.querySelectorAll('form [role="alert"]')].map((a) => a.textContent).join()).toContain('JPEG, PNG or WebP');
    await click(buttonByText(element, 'Save'));
    expect(focused()).toBe(element.querySelector('input[type="file"]'));
    expect(calls('POST')).toEqual([]);
    await pickFile(element, png());
    await click(buttonByText(element, 'Save'));
    await flush();
    expect(focused()).toBe(element.querySelector('[aria-label="Edit Rug"]'));
    done();
  });

  it('without the Pro plan: the plans link instead of the form; stored products can still be edited and deleted', async () => {
    proTools = false;
    rows = [sofa];
    const { element, done } = await card(on);
    expect(buttonByText(element, 'Add product')).toBeNull();
    expect(element.querySelector('a[href="/plans"]')!.textContent).toBe('See plans');
    expect(element.querySelector('[aria-label="Edit Kadife koltuk"]')).not.toBeNull();
    expect(element.querySelector('[aria-label="Delete Kadife koltuk"]')).not.toBeNull();
    done();
  });

  it('flag off and the list fails: stored products may exist, so the error and a retry are shown', async () => {
    let fail = true;
    state.handler = (path) => (path === '/users/me' ? { id: 'u1', entitlements: { proTools } } : fail ? apiError(500, 'INTERNAL') : [sofa]);
    const { element, done } = await card(off);
    expect(element.querySelector('[role="alert"]')!.textContent).toContain('could not be loaded');
    expect(buttonByText(element, 'Add product')).toBeNull();
    fail = false;
    await click(buttonByText(element, 'Try again'));
    await flush();
    expect(element.textContent).toContain('Kadife koltuk');
    done();
  });

  it('a value the server refuses reads in the interface language', async () => {
    const answer = state.handler;
    state.handler = (path, method, body) =>
      method === 'POST' ? new ApiError({ statusCode: 400, code: 'VALIDATION_FAILED', message: 'x', details: ['name: control characters are not allowed'] }) : answer(path, method, body);
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    await fill(element);
    await click(buttonByText(element, 'Save'));
    await flush();
    const text = element.querySelector('[role="alert"]')!.textContent!;
    expect(text).toContain('Some fields could not be accepted');
    expect(text).not.toContain('control characters are not allowed');
    done();
  });

  it('the plan could not be read: adding stays possible (the server decides), and the plans link is not shown', async () => {
    const answer = state.handler;
    state.handler = (path, method, body) => (path === '/users/me' ? apiError(500, 'INTERNAL') : answer(path, method, body));
    const { element, done } = await card(on);
    expect(buttonByText(element, 'Add product')).not.toBeNull();
    expect(element.querySelector('a[href="/plans"]')).toBeNull();
    done();
  });

  it('after a delete the keyboard is on the list, after a cancelled one back on the delete button', async () => {
    rows = [sofa, { ...sofa, id: 'e9', name: 'Lamba' }];
    const { element, done } = await card(on);
    const bin = () => element.querySelector<HTMLElement>('[aria-label="Delete Kadife koltuk"]')!;
    await click(bin());
    await click(buttonByText(element, 'Cancel'));
    expect(document.activeElement).toBe(bin());
    await click(bin());
    await click(buttonByText(element, 'Delete'));
    await flush();
    expect(element.textContent).not.toContain('Kadife koltuk');
    expect(document.activeElement).toBe(element.querySelector('[role="group"][aria-label="Off-platform products"]'));
    done();
  });

  it('a heavy PNG is refused with its own reason', async () => {
    photoAnswer = () => apiError(400, 'PHOTO_TOO_COMPLEX');
    const { element, done } = await card(on);
    await click(buttonByText(element, 'Add product'));
    await fill(element);
    await pickFile(element, png());
    await click(buttonByText(element, 'Save'));
    await flush();
    const text = element.querySelector('[data-testid="external-product-e2"]')!.textContent!;
    expect(text).toContain('10 megapixels');
    expect(text).toContain('interlaced');
    done();
  });
});
