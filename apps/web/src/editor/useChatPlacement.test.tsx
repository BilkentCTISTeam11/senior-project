// @vitest-environment jsdom
import { act } from 'react';
import type * as ReactI18next from 'react-i18next';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatPlacement } from './useChatPlacement';
import { useAuthStore } from '../auth/auth.store';
import { useEditorStore } from './editor.store';
import { useAiStore } from './ai/ai.store';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof ReactI18next>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const designId = '019a1122-1234-7123-8123-123456789abc';
const productId = '019a1122-1234-7123-8123-123456789abd';
let root: Root;
let host: HTMLDivElement;
let submit: ReturnType<typeof vi.fn<() => boolean>>;
let form: ReturnType<typeof useAiStore.getState>['form'];
function Harness({ editable = true }: { editable?: boolean }) {
  const notice = useChatPlacement(designId, editable);
  const location = useLocation();
  return <p data-state={JSON.stringify(location.state)}>{notice}</p>;
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useAuthStore.setState({ principal: { id: 'u1', role: 'END_USER', email: 'u@test' } });
  useEditorStore.setState({
    designId,
    readOnly: false,
    scene: { items: [] } as unknown as NonNullable<
      ReturnType<typeof useEditorStore.getState>['scene']
    >,
    aiPhase: 'idle',
  });
  submit = vi.fn<() => boolean>().mockReturnValue(true);
  form = useAiStore.getState().form;
  vi.spyOn(useAiStore.getState(), 'submit').mockImplementation(submit);
  useAiStore.setState({ phase: 'idle' });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  useAiStore.setState({ form });
});
async function mount(state: unknown, editable = true) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[{ pathname: `/editor/${designId}`, state }]}>
        <Harness editable={editable} />
      </MemoryRouter>,
    ),
  );
}
it('consumes a confirmed placement once, pins products in PLACE_ONLY and opens the existing review flow', async () => {
  await mount({ chatPlacement: { designId, productIds: [productId], userId: 'u1' } });
  expect(submit).toHaveBeenCalledOnce();
  expect(useAiStore.getState().form).toMatchObject({
    mode: 'PLACE_ONLY',
    pins: [productId],
    moveConsent: false,
    min: null,
    max: null,
  });
  expect(useEditorStore.getState().sheet).toBe('ai');
  expect(host.querySelector('p')?.dataset.state).toBe('null');
});
it.each(['wrong-owner', 'wrong-design', 'invalid', 'not-loaded'])(
  'does not submit a %s intent',
  async (kind) => {
    await mount(
      {
        chatPlacement: {
          designId: kind === 'wrong-design' ? productId : designId,
          productIds: kind === 'invalid' ? ['bad'] : [productId],
          userId: kind === 'wrong-owner' ? 'other' : 'u1',
        },
      },
      kind !== 'not-loaded',
    );
    expect(submit).not.toHaveBeenCalled();
  },
);
it('preserves an existing pending proposal and never silently supersedes it', async () => {
  useAiStore.setState({ phase: 'pending' });
  await mount({ chatPlacement: { designId, productIds: [productId], userId: 'u1' } });
  expect(submit).not.toHaveBeenCalled();
  expect(useAiStore.getState().form).toBe(form);
  expect(host.textContent).toBe('assistant.design.blocked');
});
