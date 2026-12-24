// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { useAuthStore } from '../auth/auth.store';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { SampleButton } from './SampleButton';
import {
  addToSampleList,
  readSampleList,
  resetSampleListForTests,
  SAMPLE_LIST_MAX,
} from './sampleList.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  pro: true,
  projects: [] as { id: string; name: string }[] | Error,
}));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string) => {
    if (path === '/users/me') return { id: 'u1', entitlements: { proTools: state.pro } };
    if (path === '/projects') {
      if (state.projects instanceof Error) throw state.projects;
      return state.projects;
    }
    throw new Error(`unexpected ${path}`);
  },
}));

const a = { id: 'a', name: 'Çankaya daire' };
const b = { id: 'b', name: 'Kafe' };
let props = {
  product: { id: 'p1', name: 'Keten kumaş' },
  variant: null as { id: string; name: string } | null,
  disabled: false,
};

async function shown() {
  const mounted = await mount(
    [{ path: '/', Component: () => <SampleButton {...props} /> }],
    '/',
    'tr',
  );
  await flush();
  await flush();
  return mounted;
}
const ask = (root: Element) => root.querySelector<HTMLButtonElement>('[data-testid="sample-ask"]');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSampleListForTests();
  state.pro = true;
  state.projects = [a];
  props = { product: { id: 'p1', name: 'Keten kumaş' }, variant: null, disabled: false };
  useAuthStore.setState({ principal: { id: 'u1', email: 'a@example.test', role: 'END_USER' } });
});
afterEach(() => useAuthStore.setState({ principal: null }));

describe('PRO-V1-25 "Numune iste"', () => {
  it('is not there for a guest or a user without Pro tools', async () => {
    state.pro = false;
    const free = await shown();
    expect(free.element.textContent).toBe('');
    free.done();
    useAuthStore.setState({ principal: null });
    const guest = await shown();
    expect(guest.element.textContent).toBe('');
    guest.done();
  });

  it('with one project: one click puts the product and the chosen variant on its list', async () => {
    props.variant = { id: 'v1', name: 'Gri' };
    const { element, done } = await shown();
    await click(ask(element));
    expect(readSampleList('u1', 'a')).toEqual([
      { productId: 'p1', variantId: 'v1', productName: 'Keten kumaş', variantName: 'Gri' },
    ]);
    expect(ask(element)!.textContent).toBe('Numune listesinde');
    expect(element.querySelector('a[href="/projects/a#numune"]')!.textContent).toBe('Listeyi aç');
    done();
  });

  it('says so when the product is already on the list and adds it only once', async () => {
    addToSampleList('u1', 'a', [
      { productId: 'p1', variantId: null, productName: 'Keten kumaş', variantName: null },
    ]);
    const { element, done } = await shown();
    expect(ask(element)!.textContent).toBe('Numune listesinde');
    expect(ask(element)!.getAttribute('aria-disabled')).toBe('true');
    await click(ask(element));
    expect(readSampleList('u1', 'a')).toHaveLength(1);
    done();
  });

  it('with a full list adds nothing and links to the list', async () => {
    addToSampleList(
      'u1',
      'a',
      Array.from({ length: SAMPLE_LIST_MAX }, (_, i) => ({
        productId: `x${i}`,
        variantId: null,
        productName: `Ürün ${i}`,
        variantName: null,
      })),
    );
    const { element, done } = await shown();
    await click(ask(element));
    expect(element.querySelector('[role="status"]')!.textContent).toContain('dolu (20)');
    expect(element.querySelector('a[href="/projects/a#numune"]')).not.toBeNull();
    expect(readSampleList('u1', 'a')).toHaveLength(SAMPLE_LIST_MAX);
    done();
  });

  it('without a project links to "Projelerim"', async () => {
    state.projects = [];
    const { element, done } = await shown();
    await click(ask(element));
    expect(element.querySelector('a[href="/projects"]')!.textContent).toBe('Projelerim');
    done();
  });

  it('with several projects asks once and remembers the answer for the session', async () => {
    state.projects = [a, b];
    const first = await shown();
    await click(ask(first.element));
    const select = byLabel(first.element, 'Hangi proje için?')!;
    expect(document.activeElement).toBe(select);
    await type(select, 'b');
    await click(buttonByText(first.element, 'Listeye ekle'));
    expect(readSampleList('u1', 'b')).toHaveLength(1);
    expect(document.activeElement).toBe(ask(first.element)); // the picker is gone, the focus is not lost
    first.done();

    props.product = { id: 'p2', name: 'Meşe parke' };
    const second = await shown();
    expect(second.element.textContent).toContain('Proje: Kafe');
    await click(ask(second.element));
    expect(readSampleList('u1', 'b')).toHaveLength(2);
    second.done();
  });

  it('the remembered project can be changed; Escape closes the picker', async () => {
    state.projects = [a, b];
    sessionStorage.setItem(
      'keyif.samples.project.v1',
      JSON.stringify({ userId: 'u1', projectId: 'b' }),
    );
    const { element, done } = await shown();
    await click(buttonByText(element, 'Değiştir'));
    const select = byLabel(element, 'Hangi proje için?')!;
    expect(select.value).toBe('b');
    await act(
      async () =>
        void select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(byLabel(element, 'Hangi proje için?')).toBeNull();
    expect(document.activeElement).toBe(ask(element));
    done();
  });

  it('leaving the picker adds nothing', async () => {
    state.projects = [a, b];
    const { element, done } = await shown();
    await click(ask(element));
    await click(buttonByText(element, 'Vazgeç'));
    expect(byLabel(element, 'Hangi proje için?')).toBeNull();
    expect([...readSampleList('u1', 'a'), ...readSampleList('u1', 'b')]).toEqual([]);
    done();
  });

  it('asks again when the remembered project no longer exists', async () => {
    state.projects = [a, b];
    sessionStorage.setItem(
      'keyif.samples.project.v1',
      JSON.stringify({ userId: 'u1', projectId: 'gone' }),
    );
    const { element, done } = await shown();
    await click(ask(element));
    expect(byLabel(element, 'Hangi proje için?')).not.toBeNull();
    expect(readSampleList('u1', 'gone')).toEqual([]);
    done();
  });

  it('when the projects cannot be loaded says so and offers to try again', async () => {
    state.projects = new Error('network');
    const { element, done } = await shown();
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    state.projects = [a];
    await click(buttonByText(element, 'Tekrar dene'));
    await flush();
    expect(ask(element)!.disabled).toBe(false);
    done();
  });

  it('waits while another option of the product loads', async () => {
    props.disabled = true;
    const { element, done } = await shown();
    expect(ask(element)!.disabled).toBe(true);
    done();
  });
});
