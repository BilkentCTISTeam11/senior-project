import { endSessionHere, useAuthStore } from '../auth/auth.store';
import { api, ApiError } from '../api/client';
import { purgeAllResume } from '../editor/ai/aiResume';
import { clearSampleLists } from '../projects/sampleList.store';
import { clearRoomDraft } from '../rooms/roomDraft';
import type { CanonicalClause, PlanProposalWire } from '../editor/ai/ai.types';
import type { LayoutAlternativesRequest } from '../editor/alternatives/alternatives.types';

export type ChatMode = 'auto' | 'fast' | 'balanced' | 'strong';
export interface ProductCard {
  id: string;
  slug: string;
  name: string;
  price: number | string | null;
  currency: string;
  vendor: string;
  category: string;
  dimsCm: unknown;
  colours: string[];
  styleTags: string[];
  image: string | null;
  /** S5: a display product (not for sale); absent on older payloads. */
  displayOnly?: boolean;
}
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  products: ProductCard[];
  truncated?: boolean;
  tier?: string;
  map?: StoreMap;
  placement?: Placement;
  layoutAlternativesRequest?: LayoutAlternativesRequest;
  fit?: Fit;
  budget?: BudgetSplit;
  inquiries?: InquiryDraft[];
  modular?: ModularSuggestion;
  createdAt?: string;
  /** Client only: sent in this session, so it animates in (never set on loaded history). */
  fresh?: boolean;
}
export interface InquiryDraft {
  productId: string;
  productSlug: string;
  productName: string;
  vendorName: string;
  body: string;
}
export interface ModularSuggestion {
  systemId: string;
  systemSlug: string;
  systemName: string;
  url: string;
  summary: string;
}
/** The paint a wall-finish card applies: a catalogue paint product, or a paint of the editor's built-in library (`key`). */
export type WallFinishPaint =
  | { source: 'product'; productId: string; slug: string; name: string; vendor: string; image: string | null; hex: string; key: string; deltaE: number }
  | { source: 'library'; key: string; hex: string; deltaE: number };
/** What the replaced item is today (optional; older cards and history lack it): its price with variant and its size in cm. */
export interface ReplaceCurrent { price?: number; currency?: string; dimsCm?: { width: number; depth: number; height: number } }
/** One item a remove card lists (name, picture and price as the design counts it). */
export interface RemoveItemCard { itemId: string; name: string; image: string | null; price?: number }
export type Placement =
  /** `quantity` (2..12) is how many of a product the card places; absent means one. */
  | { designId: string; kind?: 'place'; products: Array<ProductCard & { quantity?: number }>; note?: string }
  | { designId: string; kind: 'rearrange'; designVersion?: number; arrangeVariant?: 'different'; products: Array<ProductCard & { quantity?: number }>; note?: string; moveItemIds?: string[]; moveReferenceItemId?: string; /** S1.2.1: the two fixed items of a between request (instead of moveReferenceItemId). */ moveReferenceItemIds?: [string, string]; seatingIntent?: 'auto' | 'tv' | 'conversation'; /** S1.3: where the chat tool resolved the destination (follow-ups); passed on to the proposal as is. */ destinationHint?: { kind: string; referenceId?: string; direction?: string; frame?: string; amount?: string; distanceM?: number }; /** S1.4: the CANONICAL destination (1-2 engine clauses, item ids of fixed items) the chat tool resolved; passed on to the proposal as is. */ canonicalDestination?: CanonicalClause[]; /** S1.4: the user's own chat message that asked for the move, verbatim. */ userRequest?: string; /** S1.4: constraints the model could not express as a clause. */ extraConstraints?: string[]; /** S1.3: items the user said not to move. */ keepItemIds?: string[]; /** S2.3: the coordinated multi-action plan this card asks for (untrusted; the server rebuilds the authority). */ planProposal?: PlanProposalWire }
  | { designId: string; kind: 'replace'; itemId: string; product: ProductCard; itemName?: string; current?: ReplaceCurrent }
  /** `walls` are 1-based wall numbers as the editor shows them ("Duvar n"); `allWalls` repaints every wall. */
  | { designId: string; kind: 'wall_finish'; walls: number[]; allWalls: boolean; requestedHex: string | null; paint: WallFinishPaint }
  /** Remove existing items: `items` are the ones named, `alsoRemoved` what rests on them (the editor's delete takes those along), `saving` the design-total drop in `currency`. */
  | { designId: string; kind: 'remove'; items: RemoveItemCard[]; alsoRemoved?: RemoveItemCard[]; saving?: number; currency?: string }
  /** RD-1: a whole-room design request; the brief (<= 2000 chars) was built by the server from the user's own messages. The editor opens "Odayı tasarla" in review. */
  | { designId: string; kind: 'room_design'; designVersion: number; brief: string; style?: string; budgetMaxTry?: number }
  /** A door/window product for one opening (`wallNumber` is the editor's 1-based wall, null for an interior wall); the editor re-checks the fit when it applies. */
  | { designId: string; kind: 'opening_product'; opening: { id: string; type: 'DOOR' | 'WINDOW'; wallNumber: number | null; widthCm: number; heightCm: number; sillCm: number }; product: ProductCard;
      fit: 'fits' | 'resize'; resizeTo?: { widthCm: number; heightCm: number }; sillKeptCm?: number; sillSetCm?: number; replaces?: string };
export interface Fit {
  designId: string;
  productId: string;
  fits: boolean;
  reasons: string[];
}
export interface BudgetSplit {
  budgetTry: number;
  rows: { category: string; shareTry: number }[];
}
/** A vendor's stores for the small map under an answer (`map` event, or rebuilt in history). */
export interface StoreMap {
  vendorName: string;
  vendorSlug: string;
  locations: {
    id: string;
    name: string;
    address: string;
    city: string;
    district: string | null;
    latitude: number;
    longitude: number;
  }[];
}
export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}
export interface ChatStatus {
  currentPlan: { id: string; code: string; name: string };
  enabled: boolean;
  tiers: string[];
  /** S6: the modes the user may choose explicitly. */
  modes?: string[];
  /** S6: plan credits used this month. */
  creditsUsed: number;
  /** S6: the whole credit pool left. */
  creditsLeft: number;
  dailyLeft: number;
}
export class ChatApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Match the shared API session revocation policy without replaying a spending POST. */
export function endChatSessionIfRevoked(code: string): void {
  if (['ACCOUNT_SUSPENDED', 'ADMIN_DISABLED', 'VENDOR_MEMBERSHIP_ENDED'].includes(code)) {
    purgeAllResume();
    clearRoomDraft(); // GENEL-02
    clearSampleLists(); // PRO-V1-25
    endSessionHere();
  }
}

/** Spending POSTs intentionally bypass the shared refresh/retry wrapper. */
export async function chatFetch(
  path: string,
  signal: AbortSignal,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
): Promise<Response> {
  const token = useAuthStore.getState().accessToken;
  const response = await fetch(`/api/v1/chat${path}`, {
    method,
    signal,
    credentials: 'include',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    let code = 'CHAT_FAILED';
    try {
      const data = (await response.json()) as { code?: unknown };
      if (typeof data.code === 'string') code = data.code;
    } catch {
      /* fixed, content-free error */
    }
    endChatSessionIfRevoked(code);
    throw new ChatApiError(code);
  }
  return response;
}
export async function chatJson<T>(
  path: string,
  signal: AbortSignal,
  body?: unknown,
  method?: string,
): Promise<T> {
  try {
    return await api<T>(`/chat${path}`, {
      signal,
      body,
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      auth: path !== '/config',
    });
  } catch (error) {
    if (error instanceof ApiError) throw new ChatApiError(error.code);
    throw error;
  }
}
