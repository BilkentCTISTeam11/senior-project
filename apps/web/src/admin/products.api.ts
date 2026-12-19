import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiUpload, isApiError } from '../api/client';
import { type ReasonCode } from './api';
import { type AdminFamily, type FamilyMemberPatch } from './family';

export type ProductCheck = 'images' | 'description' | 'dimensions' | 'materials' | 'category' | 'placement';
export const PRODUCT_CHECKS: ProductCheck[] = ['images', 'description', 'dimensions', 'materials', 'category', 'placement'];
export type Risk = 'LOW' | 'MEDIUM' | 'HIGH';
export type ProductKind = 'OBJECT' | 'SURFACE';

/**
 * The checks a moderator sees for a product (CV2-03r). A surface finish has placeholder dimensions and no materials,
 * placement rule or 3D model, so those checks are hidden for it and `dimensions` is shown as the tile size and price.
 */
export const checksFor = (kind: ProductKind | undefined): ProductCheck[] =>
  kind === 'SURFACE' ? PRODUCT_CHECKS.filter((check) => check !== 'materials' && check !== 'placement') : PRODUCT_CHECKS;
/** i18n key of a check's label, which differs for a surface (size, image count). */
export const checkLabelKey = (check: ProductCheck, kind: ProductKind | undefined): string =>
  kind === 'SURFACE' && (check === 'dimensions' || check === 'images') ? `admin.products.checks.surface.${check}` : `admin.products.checks.${check}`;
export type Anchor = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
export const ANCHORS: Anchor[] = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'];
export type Fixture = 'NONE' | 'CHANDELIER' | 'PENDANT' | 'SPOT' | 'LED_STRIP' | 'FLOOR_LAMP' | 'TABLE_LAMP' | 'SCONCE' | 'PANEL' | 'LINEAR';
export const FIXTURES: Fixture[] = ['NONE', 'CHANDELIER', 'PENDANT', 'SPOT', 'LED_STRIP', 'FLOOR_LAMP', 'TABLE_LAMP', 'SCONCE', 'PANEL', 'LINEAR'];

export interface ProductQueueRow {
  id: string;
  name: string;
  slug: string;
  vendor: { id: string; companyName: string };
  category: { id: string; name: string };
  kind: 'NEW' | 'UPDATE';
  productKind?: ProductKind;
  risk: Risk;
  failedChecks: ProductCheck[];
  hasModel: boolean;
  contentUpdatedAt: string;
  takenDownAt: string | null;
  takedownReason: string | null;
}

export interface ProductDetail {
  kind?: ProductKind;
  surface?: { targets: ('FLOOR' | 'WALL' | 'CEILING')[]; priceUnit: 'M2' | 'LITRE'; repeatWidth: number; repeatHeight: number; wastePct?: number | null; packM2?: number | null } | null;
  id: string;
  name: string;
  slug: string;
  description: string;
  price: number;
  currency: string;
  width: number;
  depth: number;
  height: number;
  materials: string[];
  colours: string[];
  sku: string | null;
  brand: string | null;
  status: 'DRAFT' | 'ACTIVE' | 'INACTIVE';
  anchorType: Anchor;
  fixtureType: Fixture;
  takenDownAt: string | null;
  takedownReason: string | null;
  contentUpdatedAt: string;
  category: { id: string; slug?: string; name: string; depth: number; placementRule: { allowedAnchors: Anchor[]; defaultAnchor: Anchor } | null };
  images: { id: string; url: string }[];
  vendor: { id: string; companyName: string; slug: string; status: string };
  /** `previewUrl` is a signed link valid for 300 s; the route never returns the public `glbUrl` (not yet approved). */
  model: { id: string; status: string; tier: string; previewUrl: string | null; version: number } | null;
  checks: { failed: ProductCheck[]; risk: Risk; kind: 'NEW' | 'UPDATE'; productKind?: ProductKind; hasModel: boolean } | null;
  inQueue: boolean;
  /** CV2-21: `{ curtainType }` only while the leaf is perde and a type is set; null otherwise (R8). */
  curtain?: { curtainType: 'SHEER' | 'DRAPE' | 'BLACKOUT' } | null;
  vendorSummary: { activeProducts: number; previousTakedowns: number; rejectedAssets: number };
  /** CV2-05v-3c: the product family (hidden members included) or null. */
  family: AdminFamily | null;
}

export interface AssetRow {
  id: string;
  version: number;
  tier: 'TIER1_TEAM' | 'TIER2_PARAMETRIC' | 'TIER3_VENDOR_SCAN' | 'TIER3_PHOTO_MODEL';
  status: string;
  fileSize: number | null;
  triangleCount: number | null;
  createdAt: string;
  product: { id: string; name: string; slug: string; width: number; depth: number; height: number; vendor: { id: string; companyName: string } };
  /** OC-08: the AI note of this version. Absent when the API runs without the judge module; null without a judgement row. */
  aiReview?: AdminAiReview | null;
}

/**
 * OC-09: the newest DONE judgement of a scan as `GET admin/assets/:id` sends it (`judge-projection.ts`
 * `AdminJudgementResult`). Admins only. It is a note: nothing in the web reads it to decide, sort, filter or colour
 * anything (OC-00 rules 11 and 21).
 */
export interface AdminJudgementResult {
  judgementId: string;
  /** CONFIRM (OC-11 A): the score gate's one confirming judgement near its line. */
  trigger: 'AUTO' | 'ADMIN' | 'CONFIRM';
  score: number | null;
  layout: number | null;
  detail: number | null;
  materials: number | null;
  /** The band the vendor is shown now; null whenever the vendor's own review carries none. */
  band: string | null;
  flaws: { code: string; view: string; severity: string }[];
  advice: { code: string; params: { part?: string } }[];
  noteTr: string;
  model: string | null;
  promptVersion: string;
  finishedAt: string | null;
}

/** OC-09: the admin's `aiReview` (`judge-projection.ts` `AdminAiReview`): the newest row's state plus the newest DONE result. */
export interface AdminAiReview {
  judgementId: string;
  status: 'PENDING' | 'DONE' | 'SKIPPED' | 'FAILED';
  trigger: 'AUTO' | 'ADMIN' | 'CONFIRM';
  skipReason: string | null;
  failureCode: string | null;
  attempts: number;
  waiting: 'BUDGET' | 'OFF' | null;
  nextAttemptAt: string | null;
  requestedAt: string;
  finishedAt: string | null;
  /** May be older than the row above (a re-judge that waits, failed or was skipped). */
  result: AdminJudgementResult | null;
}

/**
 * OC-09 A1: why a version has no finished judgement to show (`judge-review-info.ts` `AdminAiReviewInfo`), on the admin
 * detail only; the list does not carry it. `EXPECTED`: one will come without anyone acting; `NONE`: none will come as
 * things stand. A PENDING row together with `NONE` is a valid pair (the row waits but will not run).
 *
 * EXPECTED reasons: ENROLMENT, DAILY_CAP, VENDOR_BUDGET, REPAIR_CHILD, QUEUED, RETRY, HELD, BUDGET, OFF.
 * NONE reasons: OFF, BUDGET, NOT_A_SCAN, PROCESSING, DECIDED, NO_RENDERS, NO_EVIDENCE, SUPERSEDED, NOT_REVIEWABLE, FAILED, SKIPPED.
 * `reason` is typed as a string on purpose: the API's list grows, and a reason this build has no sentence for is
 * printed as its code, never as another sentence.
 */
export interface AdminAiReviewInfo {
  state: 'EXPECTED' | 'NONE';
  reason: string;
  /** The runner's gate now. */
  gate: 'ON' | 'DISABLED' | 'BUDGET_ZERO' | 'NO_REVIEW_STORAGE' | 'NO_EVIDENCE_STORAGE' | 'TIMEOUT_TOO_SHORT' | (string & {});
  /** Stays set with `EXPECTED` after a failed row: the last attempt failed with it and a new one is expected. */
  failureCode: string | null;
  skipReason: 'ASSET_DECIDED' | 'NOT_REVIEWABLE' | 'EVIDENCE_GONE' | 'SUPERSEDED' | (string & {}) | null;
  /** With `SUPERSEDED`: the repaired version that is judged instead. */
  judgedAssetId: string | null;
  /** ISO; with DAILY_CAP the next UTC midnight, with VENDOR_BUDGET the next UTC month. */
  nextAttemptAt: string | null;
}

/**
 * OC-11 A: the score gate's hold of a version's lineage (`review-gate.ts` `AdminReviewHold`), on the admin detail only.
 * HELD: left out of the default list, the vendor told to shoot again. WATCH: watch mode, it would have been held.
 * RELEASED: ended by an admin. INACTIVE: enforced, but the gate is not on now (the scan is in the default list).
 */
export interface AdminReviewHold {
  holdId: string;
  state: 'HELD' | 'WATCH' | 'RELEASED' | 'INACTIVE' | (string & {});
  mode: 'WATCH' | 'ENFORCED' | (string & {});
  ruleVersion: string;
  score: number;
  confirmScore: number | null;
  flaws: string[];
  judgementId: string | null;
  confirmJudgementId: string | null;
  createdAt: string;
  releasedAt: string | null;
  releaseReason: 'ADMIN_PULLED_IN' | 'ADMIN_DECIDED' | (string & {}) | null;
}

/** OC-11 A: the admin list's queues (`GET admin/assets?queue=`) and their counts (`GET admin/assets/review-queues`). */
export type ReviewQueue = 'open' | 'held' | 'waiting';
export interface ReviewQueueCounts {
  mode: 'off' | 'watch' | 'on' | (string & {});
  open: number;
  held: number;
  waiting: number;
}

export interface AssetDetail extends Omit<AssetRow, 'product'> {
  updatedAt: string;
  /** OC-11 A: null when the lineage was never held; absent from an older API. */
  reviewHold?: AdminReviewHold | null;
  /** Null when the newest judgement is done (nothing to explain); absent from an API without A1. */
  aiReviewInfo?: AdminAiReviewInfo | null;
  /**
   * OC-07: the repair's review renders (`repairReviewMetadata`), present only for a version with repair metadata. Each
   * link in `previews` is signed anew on every response; it is parsed where it is shown (`components/capture/repairPanes`).
   */
  repairReview?: unknown;
  /** OC-07 07e: what the phone said it shot (root vendor scans; null = unknown). Parsed where shown (`components/capture/closedSide`). */
  captureFacts?: unknown;
  /** AI-08: the root scan this repaired version was made from; null for a root. */
  repairSourceAssetId?: string | null;
  recessDepth: number | null;
  recessShape: string | null;
  /**
   * A signed link to the GLB, valid for 300 s and different in every response; null when the version has no GLB. The
   * route leaves out `glbUrl` and `mobileGlbUrl` on purpose: the public URL exists before a human approved the model.
   */
  previewUrl: string | null;
  boundsWidth: number | null;
  boundsDepth: number | null;
  boundsHeight: number | null;
  rejectionReason: string | null;
  product: AssetRow['product'] & { anchorType: Anchor; fixtureType: Fixture };
  versions: { id: string; version: number; tier: string; status: string; isCurrent: boolean; rejectionReason: string | null; createdAt: string }[];
  modelRequest: { id: string; status: string } | null;
  /**
   * OC-10a part 10: where a TIER3_PHOTO_MODEL version came from (the run, the accepted version with its checks and the
   * vendor's acceptance, every round), null for any other asset; absent from an older API. Parsed where it is shown
   * (`pages/admin/model/photoModelAdmin.ts`); nothing in it decides or steers the decision (OC-00 rule 11).
   */
  photoModel?: unknown;
  comparison: {
    declared: { width: number; depth: number; height: number };
    model: { width: number; depth: number; height: number };
    rotated: boolean;
    deviationPercent: number;
    withinTolerance: boolean;
  } | null;
}

export interface ModelRequestRow {
  id: string;
  status: 'SUBMITTED' | 'IN_PROGRESS' | 'DELIVERED' | 'REJECTED';
  note: string;
  photos: { key: string; url: string }[];
  adminNote: string | null;
  createdAt: string;
  product: { id: string; name: string; width: number; depth: number; height: number };
  vendor: { id: string; companyName: string };
  deliveredAsset: { id: string; status: string; version: number; rejectionReason: string | null } | null;
}

export interface PlacementType {
  kind: 'anchor' | 'fixture';
  code: string;
  label: string;
  compatibleAnchors: Anchor[];
  products: number;
  proxyMeshes: number;
}

export interface PlacementOverview {
  anchors: PlacementType[];
  fixtures: PlacementType[];
  rules: {
    categoryId: string;
    updatedAt: string;
    defaultAnchor: Anchor;
    defaultFixture: Fixture;
    allowedAnchors: Anchor[];
    carriesItems: boolean;
    acceptsRecessed: boolean;
    defaultRecessDepth: number | null;
    softHostGuests?: string[];
    softHostSeatFraction?: number | null;
    products: number;
    mismatched: number;
    category: { id: string; name: string; depth: number };
  }[];
  categories: { id: string; name: string; depth: number; isLeaf: boolean; parentId: string | null }[];
}

export interface ProxyMesh {
  captureKeys: string[];
  id: string;
  code: string;
  name: string;
  categoryId: string | null;
  category: { id: string; name: string } | null;
  fileSize: number;
  triangleCount: number;
  boundsWidth: number;
  boundsDepth: number;
  boundsHeight: number;
  widthMinCm: number;
  widthMaxCm: number;
  depthMinCm: number;
  depthMaxCm: number;
  heightMinCm: number;
  heightMaxCm: number;
  anchorType: Anchor;
  fixtureType: Fixture;
  status: 'ACTIVE' | 'INVALID' | 'ARCHIVED';
  checks: { normals: boolean; pivot: boolean; bounds: boolean; mobile: boolean };
  usage: number;
}

const key = ['admin', 'catalog'] as const;
const placementKey = [...key, 'placement'] as const;

export const useProductCounts = () =>
  useQuery({
    queryKey: [...key, 'counts'],
    queryFn: () => api<{ queue: number; new: number; update: number; highRisk: number; takenDown: number }>('/admin/products/moderation/counts'),
  });

export const useProductDetail = (id: string | undefined) =>
  useQuery({ queryKey: [...key, 'product', id], queryFn: () => api<ProductDetail>(`/admin/products/${id}`), enabled: Boolean(id) });

/** `refetchInterval` (OC-09 W5b, `assetPolling.ts`) is asked after every response; without it the detail never polls. */
export const useAssetDetail = (id: string | undefined, refetchInterval?: (asset: AssetDetail | undefined) => number | false) =>
  useQuery({
    queryKey: [...key, 'asset', id],
    queryFn: () => api<AssetDetail>(`/admin/assets/${id}`),
    enabled: Boolean(id),
    refetchInterval: refetchInterval ? (query) => refetchInterval(query.state.data) : false,
  });

export const usePlacement = () => useQuery({ queryKey: placementKey, queryFn: ({ signal }) => api<PlacementOverview>('/admin/placement', { signal }) });

function useCatalogMutation<T, R = unknown>(fn: (vars: T) => Promise<R>, mutationKey?: readonly unknown[]) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey,
    mutationFn: fn,
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void qc.invalidateQueries({ queryKey: key });
    },
  });
}

export type ProductAction = 'reviewed' | 'request-changes' | 'take-down' | 'restore';

export const useProductDecision = () =>
  useCatalogMutation(({ id, action, reasonCode, note }: { id: string; action: ProductAction; reasonCode?: ReasonCode; note?: string }) =>
    api(`/admin/products/${id}/${action}`, { method: 'POST', body: { reasonCode, note: note || undefined } }),
  );

/** CV2-05v-3c: audited admin edit of one family member's label, swatch colour, axis, order or default (the product name is not changed). */
export const useUpdateFamilyMember = () =>
  useCatalogMutation(({ id, ...body }: FamilyMemberPatch & { id: string }) =>
    api<AdminFamily>(`/admin/products/${id}/family-member`, { method: 'PATCH', body }),
  );

/** CV2-21: audited admin edit of a curtain's type; `null` removes it. The product keeps its moderation state (R9). */
export const useUpdateCurtainType = () =>
  useCatalogMutation(({ id, curtain }: { id: string; curtain: { curtainType: 'SHEER' | 'DRAPE' | 'BLACKOUT' } | null }) =>
    api<{ id: string; curtain: { curtainType: 'SHEER' | 'DRAPE' | 'BLACKOUT' } | null }>(`/admin/products/${id}/curtain-type`, { method: 'PATCH', body: { curtain } }),
  );

export const useBulkReviewed = () =>
  useCatalogMutation((ids: string[]) => api<{ reviewed: string[]; skipped: string[] }>('/admin/products/reviewed', { method: 'POST', body: { ids } }));

export const fetchNextProduct = (after?: string) =>
  api<{ id: string | null }>(`/admin/products/moderation/next${after ? `?after=${after}` : ''}`);

/** The key of the approve/reject mutation: what watches for a decision (the shoot-photo card clears on one) reads it. */
export const ASSET_DECISION_KEY = [...key, 'asset-decision'] as const;

export const useAssetDecision = () =>
  useCatalogMutation(({ id, action, reason, reasonCode, expectedUpdatedAt }: { id: string; action: 'approve' | 'reject'; reason?: string; reasonCode?: ReasonCode; expectedUpdatedAt?: string }) =>
    // CV2-09a1 F-01: an approval is bound to the revision the admin reviewed, so a vendor edit in between is a 409.
    api(`/admin/assets/${id}/${action}`, { method: 'POST', body: action === 'reject' ? { reason, reasonCode } : expectedUpdatedAt ? { expectedUpdatedAt } : undefined }),
  ASSET_DECISION_KEY);

/** OC-11 A: the review list's queue counts; refetched with every catalogue change (decisions, pull-ins). */
export const useReviewQueueCounts = () =>
  useQuery({ queryKey: [...key, 'review-queues'], queryFn: () => api<ReviewQueueCounts>('/admin/assets/review-queues') });

/**
 * OC-11 A: `POST admin/assets/:id/release-hold` pulls a held scan into review (audited). Refusals: 409
 * REVIEW_HOLD_NOT_FOUND (not held, or already pulled in), 409 ASSET_NOT_IN_REVIEW (decided meanwhile).
 */
export const useReleaseHold = () =>
  useCatalogMutation(({ id }: { id: string }) => api<{ reviewHold: AdminReviewHold }>(`/admin/assets/${id}/release-hold`, { method: 'POST', body: {} }));

export const useModelRequestStatus = () =>
  useCatalogMutation(({ id, status, adminNote, reasonCode }: { id: string; status: 'IN_PROGRESS' | 'REJECTED'; adminNote?: string; reasonCode?: ReasonCode }) =>
    api(`/admin/model-requests/${id}/status`, { method: 'POST', body: { status, adminNote, reasonCode } }),
  );

export const useDeliverModel = () =>
  useCatalogMutation(({ id, file }: { id: string; file: File }) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<{ asset: { id: string } }>(`/admin/model-requests/${id}/deliver`, form);
  });

export const useUpdatePlacementType = () =>
  useCatalogMutation(({ kind, code, label, compatibleAnchors }: { kind: 'anchor' | 'fixture'; code: string; label?: string; compatibleAnchors?: Anchor[] }) =>
    api(`/admin/placement/types/${kind}/${code}`, { method: 'PATCH', body: { label, compatibleAnchors } }),
  );

export const useSetPlacementRule = () =>
  useCatalogMutation(({ categoryId, ...body }: { categoryId: string; defaultAnchor: Anchor; defaultFixture: Fixture; allowedAnchors: Anchor[]; carriesItems: boolean; acceptsRecessed?: boolean; defaultRecessDepth?: number | null; softHostGuests?: string[]; softHostSeatFraction?: number | null; expectedUpdatedAt?: string }) =>
    api(`/admin/placement/rules/${categoryId}`, { method: 'PUT', body }),
  );

export interface AssetRecessEdit {
  recessDepth: number | null;
  recessShape: 'RECTANGLE' | 'CIRCLE' | null;
  expectedUpdatedAt: string;
}

/** CV2-09a1: audited admin edit of a version's recess depth/shape (ADMIN_REVIEW or VALIDATED). */
export const useSetAssetRecess = () =>
  useCatalogMutation(({ id, ...body }: AssetRecessEdit & { id: string }) =>
    api<{ id: string; version: number; updatedAt: string; recessDepth: number | null; recessShape: string | null }>(`/admin/assets/${id}/placement`, { method: 'PATCH', body }),
  );

export const useDeletePlacementRule = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (categoryId: string) => api(`/admin/placement/rules/${categoryId}`, { method: 'DELETE' }),
    onSuccess: async (_data, categoryId) => {
      // A pre-delete GET must not restore this rule after its DELETE succeeded.
      await qc.cancelQueries({ queryKey: placementKey, exact: true });
      qc.setQueryData<PlacementOverview>(placementKey, (current) => current && ({
        ...current, rules: current.rules.filter((rule) => rule.categoryId !== categoryId),
      }));
      // Keep both mutations disabled until observers have completed their authoritative refresh.
      await qc.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      if (isApiError(error) && error.statusCode === 409) void qc.invalidateQueries({ queryKey: key });
    },
  });
};

export type ProxyFields = Pick<ProxyMesh, 'code' | 'name' | 'captureKeys' | 'widthMinCm' | 'widthMaxCm' | 'depthMinCm' | 'depthMaxCm' | 'heightMinCm' | 'heightMaxCm' | 'anchorType' | 'fixtureType'> & {
  categoryId: string | null;
};

export const useCreateProxyMesh = () =>
  useCatalogMutation(({ fields, file }: { fields: ProxyFields; file: File }) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== null && v !== '') form.append(k, Array.isArray(v) ? JSON.stringify(v) : String(v));
    form.append('file', file);
    return apiUpload<ProxyMesh>('/admin/proxy-meshes', form);
  });

export const useUpdateProxyMesh = () =>
  useCatalogMutation(({ id, ...body }: Partial<Omit<ProxyFields, 'code'>> & { id: string; status?: 'ACTIVE' | 'ARCHIVED' }) =>
    api<ProxyMesh>(`/admin/proxy-meshes/${id}`, { method: 'PATCH', body }),
  );

export const useReplaceProxyFile = () =>
  useCatalogMutation(({ id, file }: { id: string; file: File }) => {
    const form = new FormData();
    form.append('file', file);
    return apiUpload<ProxyMesh>(`/admin/proxy-meshes/${id}/file`, form);
  });

export const fetchProxyLink = (id: string) => api<{ url: string }>(`/admin/proxy-meshes/${id}/link`);

export const formatSize = (m: number) => `${Math.round(m * 100)}`;
export const formatMb = (bytes: number | null) =>
  bytes === null
    ? '—'
    : bytes < 1048576
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : `${(bytes / 1048576).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} MB`;
