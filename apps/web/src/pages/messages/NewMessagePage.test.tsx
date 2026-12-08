// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../auth/auth.store';
import { testI18n } from '../../test-i18n';
import { NewMessagePage } from './NewMessagePage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({
  product: { data: undefined as unknown, isError: false },
  open: vi.fn().mockResolvedValue({ thread: { id: 'thread' } }),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: undefined }) }));
vi.mock('../../catalog/catalog.api', () => ({ useProduct: () => mocks.product }));
vi.mock('../../messaging/messaging.api', () => ({
  useOpenThread: () => ({ mutateAsync: mocks.open, isPending: false }),
}));
const productId = '019a1122-1234-7123-8123-123456789abc';
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  mocks.open.mockClear();
  mocks.product = {
    data: {
      id: productId,
      slug: 'chair',
      name: 'Chair',
      images: [],
      vendor: { companyName: 'Shop' },
    },
    isError: false,
  };
  useAuthStore.setState({
    accessToken: 'token',
    principal: { id: 'u', email: 'u@example.test', role: 'END_USER' },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useAuthStore.setState({ principal: null, accessToken: null });
});
function NextDraft() {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      data-next-draft
      onClick={() =>
        navigate('/messages/new?product=chair', {
          state: { chatInquiry: { userId: 'u', productId, body: 'Second draft' } },
        })
      }
    >
      Next draft
    </button>
  );
}
function Probe() {
  const location = useLocation();
  return <output>{JSON.stringify(location.state)}</output>;
}
async function mount(state: unknown) {
  const i18n = await testI18n('en');
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter
          initialEntries={[{ pathname: '/messages/new', search: '?product=chair', state }]}
        >
          <NewMessagePage />
          <NextDraft />
          <Probe />
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
}
it('consumes the matching draft once, leaves it editable and sends only after explicit form submission', async () => {
  await mount({ chatInquiry: { userId: 'u', productId, body: 'Delivery question' } });
  const textarea = container.querySelector('textarea')!;
  expect(textarea.value).toBe('Delivery question');
  expect(container.querySelector('output')?.textContent).toBe('null');
  expect(mocks.open).not.toHaveBeenCalled();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(textarea, 'Edited question');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(mocks.open).toHaveBeenCalledWith({
    productId,
    body: 'Edited question',
    designId: undefined,
  });
});
it.each([
  { userId: 'other', productId, body: 'Private draft' },
  { userId: 'u', productId: '019a1122-1234-7123-8123-123456789abd', body: 'Wrong product' },
  { userId: 'u', productId, body: 'x'.repeat(2001) },
])('discards invalid or wrong-owner/product drafts', async (chatInquiry) => {
  await mount({ chatInquiry });
  expect(container.querySelector('textarea')?.value).toBe('');
  expect(container.querySelector('output')?.textContent).toBe('null');
  expect(mocks.open).not.toHaveBeenCalled();
});
it('resets private text on an account change', async () => {
  await mount({ chatInquiry: { userId: 'u', productId, body: 'Private draft' } });
  expect(container.querySelector('textarea')?.value).toBe('Private draft');
  await act(async () =>
    useAuthStore.setState({
      principal: { id: 'other', email: 'other@example.test', role: 'END_USER' },
    }),
  );
  expect(container.querySelector('textarea')?.value).toBe('');
  expect(mocks.open).not.toHaveBeenCalled();
});

it('consumes two sequential draft navigations to the same product independently without sending', async () => {
  await mount({ chatInquiry: { userId: 'u', productId, body: 'First draft' } });
  expect(container.querySelector('textarea')?.value).toBe('First draft');
  expect(container.querySelector('output')?.textContent).toBe('null');
  const textarea = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      'Edited first draft',
    );
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-next-draft]')!.click());
  expect(container.querySelector('textarea')?.value).toBe('Second draft');
  expect(container.querySelector('output')?.textContent).toBe('null');
  expect(mocks.open).not.toHaveBeenCalled();
});

it('S5: a display product (deep link) shows the not-for-sale notice and keeps Send disabled', async () => {
  mocks.product = {
    data: {
      id: productId,
      slug: 'chair',
      name: 'Chair',
      images: [],
      displayOnly: true,
      vendor: { companyName: 'Renoda Açık Katalog' },
    },
    isError: false,
  };
  await mount(null);
  expect(container.textContent).toContain('This is a display product and not for sale');
  expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
});

it('S5: a 409 PRODUCT_DISPLAY_ONLY reads as readable text, not a generic error', async () => {
  mocks.open.mockRejectedValueOnce(
    new ApiError({ statusCode: 409, code: 'PRODUCT_DISPLAY_ONLY', message: 'x' }),
  );
  await mount({ chatInquiry: { userId: 'u', productId, body: 'Is it in stock?' } });
  await act(async () =>
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(container.textContent).toContain('This is a display product and not for sale');
});
