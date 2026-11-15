// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../../api/client';
import { ApiError } from '../../../api/client';
import { testI18n } from '../../../test-i18n';
import { RejudgeButton } from './RejudgeButton';

const mocks = vi.hoisted(() => ({ api: vi.fn(), readOnly: false }));
vi.mock('../../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api }));
vi.mock('../../../admin/access.api', () => ({ useAdminMe: () => ({ data: { readOnly: mocks.readOnly } }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let i18n: I18n;
let client: QueryClient;
let root: Root;
let host: HTMLDivElement;
const requested = vi.fn();
const mount = (status = 'ADMIN_REVIEW') =>
  act(async () => root.render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><RejudgeButton assetId="a1" status={status} onRequested={requested} /></QueryClientProvider></I18nextProvider>));
const button = () => host.querySelector('button');
const press = async () => {
  await act(async () => button()!.click());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

beforeAll(async () => {
  i18n = await testI18n('en');
});
beforeEach(() => {
  mocks.api.mockReset();
  mocks.readOnly = false;
  requested.mockClear();
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('RejudgeButton', () => {
  it.each(['VALIDATED', 'REJECTED', 'FAILED', 'PENDING', 'CONVERTING', 'VALIDATING'])('exists only for a version under review: nothing for %s', async (status) => {
    await mount(status);
    expect(host.innerHTML).toBe('');
  });

  it('says what it does and that it decides nothing, and sends nothing until pressed', async () => {
    await mount();
    expect(button()!.textContent).toBe('Judge again');
    expect(document.getElementById(button()!.getAttribute('aria-describedby')!)!.textContent).toBe(
      'Asks the AI for a new note on this version (at most 3 a day per version; written to the audit log). It decides nothing.',
    );
    expect(mocks.api).not.toHaveBeenCalled();
  });

  it('posts to the judge route of this version and then tells the page', async () => {
    mocks.api.mockResolvedValue({ aiReview: { status: 'PENDING' } });
    await mount();
    await press();
    expect(mocks.api.mock.calls).toEqual([['/admin/assets/a1/judge', { method: 'POST', body: {} }]]);
    expect(requested).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="status"]')!.textContent).toBe('A new judgement was requested.');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    [503, 'CAPTURE_JUDGE_OFF', undefined, 'The AI judge is not available now (switched off or not set up).'],
    [409, 'JUDGEMENT_PENDING', undefined, 'A judgement of this version is already waiting.'],
    [429, 'JUDGE_LIMIT', undefined, "Today's limit of new judgements for this version is reached. Try again tomorrow."],
    [409, 'JUDGE_NOT_ELIGIBLE', { reason: 'EVIDENCE_GONE' }, 'This version cannot be judged now. Reason code: EVIDENCE_GONE'],
    [409, 'JUDGE_NOT_ELIGIBLE', undefined, 'This version cannot be judged now.'],
    [500, 'ERROR', undefined, 'The request could not be sent.'],
    [409, 'SOMETHING_NEW', { reason: 'X' }, 'The request could not be sent.'],
  ])('a refusal %i %s has its own sentence', async (statusCode, code, details, sentence) => {
    mocks.api.mockRejectedValue(new ApiError({ statusCode, code, message: code, details }));
    await mount();
    await press();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(sentence);
    expect(requested).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(button()!.disabled).toBe(false);
  });

  it('cannot be pressed twice while the request is under way', async () => {
    let release!: (value: unknown) => void;
    mocks.api.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    await mount();
    await act(async () => button()!.click());
    // The mutation reports "pending" on its next tick.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(button()!.disabled).toBe(true);
    await act(async () => button()!.click());
    expect(mocks.api).toHaveBeenCalledTimes(1);
    await act(async () => release({ aiReview: {} }));
  });

  it('a read-only role cannot press it', async () => {
    mocks.readOnly = true;
    await mount();
    expect(button()!.matches(':disabled')).toBe(true);
  });
});
