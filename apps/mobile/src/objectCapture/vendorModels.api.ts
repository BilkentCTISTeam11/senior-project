import { unwrap } from '@keyif/api-client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { useMessagingVisible } from '../messaging/messaging.api';
import { failureOf, getPhotoModelRun, isPollingStatus, PHOTO_MODEL_STEPS, photoModelRenderUrl, type PhotoModelState, type PhotoModelStep } from './photoModel.api';

/**
 * OC-37 §3, §4: a vendor's models across all products (`GET vendor/photo-models`), one product's run for its own screen, and
 * the one-sentence correction of a detailed model. Only what the phone shows is read from the wire.
 */
export const VENDOR_MODEL_STATES = ['WORKING', 'PAUSED', 'QUESTION', 'READY', 'IN_REVIEW', 'APPROVED', 'FAILED', 'ENDED'] as const;
export type VendorModelState = (typeof VENDOR_MODEL_STATES)[number];
export type VendorModel = {
  productId: string; productName: string; state: VendorModelState; step: PhotoModelStep | null;
  roundStartedAt: string | null; renderUrl: string | null;
};
export type VendorModelPage = { items: VendorModel[]; total: number; page: number; pageSize: number };

/** While something is being made, and the screen is looked at. */
export const VENDOR_MODELS_POLL_MS = 15_000;
export const VENDOR_MODELS_CARD_ROWS = 5;
const PAGE_SIZE = 20;

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null);
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const whole = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0);

/** A row as it came over the wire; null for one this build cannot read (a state it does not know). */
export function vendorModelOf(value: unknown): VendorModel | null {
  const row = record(value);
  const productId = text(row?.productId);
  const state = VENDOR_MODEL_STATES.find((known) => known === row?.state);
  if (!row || !productId || !state) return null;
  const started = text(row.roundStartedAt);
  return {
    productId, productName: text(row.productName) ?? '', state, step: PHOTO_MODEL_STEPS.find((known) => known === row.step) ?? null,
    roundStartedAt: started && Number.isFinite(Date.parse(started)) ? started : null, renderUrl: photoModelRenderUrl(row.renderPath),
  };
}

async function readPage(page: number, pageSize: number): Promise<VendorModelPage> {
  const data = record(await unwrap<unknown>(client.GET('/api/v1/vendor/photo-models', { params: { query: { page, pageSize } } })));
  return { items: (Array.isArray(data?.items) ? data.items : []).flatMap((row) => vendorModelOf(row) ?? []), total: whole(data?.total), page, pageSize };
}

export const vendorModelsKey = ['vendor', 'photo-models'] as const;
const works = (items: readonly VendorModel[] | undefined): boolean => !!items?.some((item) => item.state === 'WORKING' || item.state === 'PAUSED');
/** The gate's refusals and every other 4xx are answers, not faults to try again. */
const retry = (count: number, error: unknown) => { const { status } = failureOf(error); return (status === 0 || status >= 500) && status !== 503 && count < 1; };

function useVisibleVendor(): boolean {
  const vendor = useSession((state) => state.status === 'authenticated' && state.principal?.role === 'VENDOR_USER');
  return useMessagingVisible() && vendor;
}

/** The home card's rows: read when the screen is looked at, then every 15 s while one is being made. */
export function useVendorModelsCard(enabled: boolean) {
  const visible = useVisibleVendor();
  return useQuery({
    queryKey: [...vendorModelsKey, 'card'], queryFn: () => readPage(1, VENDOR_MODELS_CARD_ROWS), enabled: enabled && visible, staleTime: 0, retry,
    refetchInterval: (query) => (works(query.state.data?.items) ? VENDOR_MODELS_POLL_MS : false),
  });
}

export function useVendorModels(enabled: boolean) {
  const visible = useVisibleVendor();
  return useInfiniteQuery({
    queryKey: [...vendorModelsKey, 'list'], queryFn: ({ pageParam }) => readPage(pageParam, PAGE_SIZE), initialPageParam: 1, enabled: enabled && visible, staleTime: 0, retry,
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
    refetchInterval: (query) => (works(query.state.data?.pages.flatMap((page) => page.items)) ? VENDOR_MODELS_POLL_MS : false),
  });
}

/** One product's model: its row (the name, the state the list shows) and its run (versions, limits, price). */
export type VendorModelView = { kind: 'ok'; item: VendorModel | null; model: PhotoModelState } | { kind: 'closed' };

async function readOne(productId: string): Promise<VendorModelView | { kind: 'failed' }> {
  const [run, row] = await Promise.all([
    getPhotoModelRun(productId),
    unwrap<unknown>(client.GET('/api/v1/vendor/photo-models', { params: { query: { productIds: productId } } })).then(
      (data) => ({ items: record(data)?.items }), () => null),
  ]);
  if (run.kind === 'closed') return { kind: 'closed' };
  if (run.kind === 'failed' || !row) return { kind: 'failed' };
  const item = (Array.isArray(row.items) ? row.items : []).flatMap((value) => vendorModelOf(value) ?? [])[0] ?? null;
  return { kind: 'ok', item, model: run.value };
}

export function useVendorModel(productId: string, enabled: boolean) {
  const visible = useVisibleVendor();
  return useQuery({
    queryKey: [...vendorModelsKey, 'one', productId],
    // A failed poll keeps what is on screen: thrown, so the last answer stays in `data`.
    queryFn: async () => {
      const view = await readOne(productId);
      if (view.kind === 'failed') throw new Error('VENDOR_MODEL_READ_FAILED');
      return view;
    },
    enabled: enabled && visible && productId !== '', staleTime: 0, retry: 1,
    refetchInterval: (query) => {
      // Two reads: either may still show the round under way that the other has seen end.
      const view = query.state.data;
      return view?.kind === 'ok' && ((view.item && works([view.item])) || isPollingStatus(view.model)) ? VENDOR_MODELS_POLL_MS : false;
    },
  });
}

/** The API's `CORRECTION_TEXT_MAX`, counted in code points as it counts. */
export const CORRECTION_TEXT_MAX = 300;
export function correctionTextOf(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export type CorrectionResult = { kind: 'sent' } | { kind: 'credits' } | { kind: 'consent' } | { kind: 'moved' } | { kind: 'failed'; code: string };

/**
 * A detailed model's correction: exactly one sentence of layer PARTS on the version shown, with no mark and no count (the
 * route's own rule, 400 CORRECTION_DETAILED_TEXT_ONLY), as the web's `revisionInput`. A 409 means the run moved on.
 */
export async function sendModelCorrection(productId: string, versionId: string, value: string): Promise<CorrectionResult> {
  try {
    const body = { layer: 'PARTS' as const, baseVersionId: versionId, points: [{ text: correctionTextOf(value), photo: null, render: null, counts: null }] };
    const init = { params: { path: { productId } }, body };
    await unwrap<unknown>(client.POST('/api/v1/vendor/products/{productId}/photo-model/corrections', init as never));
    return { kind: 'sent' };
  } catch (error) {
    const failure = failureOf(error);
    if (failure.code === 'VENDOR_SCAN_CREDITS_EXHAUSTED') return { kind: 'credits' };
    // The sender's own photo consent (another member, or a newer text): only the web page has the step for it.
    if (failure.code === 'OBJECT_CAPTURE_CONSENT_REQUIRED' || failure.code === 'OBJECT_CAPTURE_CONSENT_OUTDATED') return { kind: 'consent' };
    if (failure.status === 409) return { kind: 'moved' };
    return { kind: 'failed', code: failure.code };
  }
}

/** How long a round has run, in whole minutes, then in hours: a key under `objectCapture.models.elapsed` and its number. */
export function elapsedOf(startedAt: string | null, now: number): { key: 'now' | 'minutes' | 'hours'; n: number } | null {
  const minutes = startedAt === null ? NaN : Math.floor((now - Date.parse(startedAt)) / 60_000);
  // A phone clock behind the server's reads as just started.
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 1) return { key: 'now', n: 0 };
  return minutes < 60 ? { key: 'minutes', n: minutes } : { key: 'hours', n: Math.floor(minutes / 60) };
}
