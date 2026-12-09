export type ChatTier = 'fast' | 'balanced' | 'strong';
export type ChatMode = 'auto' | ChatTier;
export interface ChatStatus {
  currentPlan: { id: string; code: string; name: string };
  /** S6: an END_USER account (vendor/admin accounts read the default plan but can never spend). Server-side only. */
  customer: boolean;
  enabled: boolean;
  /** The router's internal cap for `auto` and delegate (plan `chat_tiers`). */
  tiers: ChatTier[];
  /** S6: the modes the user may choose explicitly (plan `modes`). */
  modes: ChatMode[];
  /** S6: plan credits used this UTC month. */
  creditsUsed: number;
  /** S6: the whole credit pool left (plan + promo + add-on). */
  creditsLeft: number;
  dailyLeft: number;
  /** The plan's `aiMonthlyCostCapCents` as micro-USD; server-side only (stripped from GET /ai/chat/status). */
  monthlyCostCapMicroUsd: bigint;
}
export interface ProductCard {
  id: string; slug: string; name: string; price: number; currency: string;
  vendor: string; category: string; dimsCm: { width: number; depth: number; height: number };
  colours: string[]; styleTags: string[]; image: string | null;
  /** S5: a display product (Açık Katalog / ABO): never for sale, quote or inquiry. A hint for the model and the chat card only (set
   *  where a catalogue card is mapped); enforcement is server-side (catalog/display-only.ts). */
  displayOnly?: boolean;
}
/** AI-25: a vendor's store locations for the small map under an answer (public data, coordinates required). */
export interface StoreMap {
  vendorName: string;
  vendorSlug: string;
  locations: { id: string; name: string; address: string; city: string; district: string | null; latitude: number; longitude: number }[];
}
export interface InquiryDraft { productId: string; productSlug: string; productName: string; vendorName: string; body: string }
export interface ModularConfiguration { systemId: string; systemSlug: string; systemName: string; url: string; summary: string }
/** The paint a wall-finish card applies: a catalogue paint product, or a paint of the editor's built-in library (`key`). */
export type WallFinishPaint =
  | { source: 'product'; productId: string; slug: string; name: string; vendor: string; image: string | null; hex: string; key: string; deltaE: number }
  | { source: 'library'; key: string; hex: string; deltaE: number };
export type Placement =
  | { designId: string; kind?: 'place'; products: ProductCard[] }
  | { designId: string; kind: 'rearrange'; products: []; note?: string; seatingIntent?: 'auto' | 'tv' | 'conversation'; moveItemIds?: string[]; moveReferenceItemId?: string }
  | { designId: string; kind: 'replace'; itemId: string; product: ProductCard; itemName?: string; current?: ReplaceCurrent }
  /** Paint walls: `walls` are 1-based wall numbers as the editor shows them ("Duvar n"); `allWalls` repaints every wall and clears per-wall overrides. */
  | { designId: string; kind: 'wall_finish'; walls: number[]; allWalls: boolean; requestedHex: string | null; paint: WallFinishPaint }
  /** Remove existing items: `items` are the ones named, `alsoRemoved` what rests on them (the editor's delete takes those along); `saving` is the design-total drop in `currency`. */
  | { designId: string; kind: 'remove'; items: RemoveItemCard[]; alsoRemoved?: RemoveItemCard[]; saving?: number; currency?: string }
  /** AI-37: fit a door/window product into one opening (applied through the editor's own opening-product path). `wallNumber` is the editor's 1-based wall, null for an interior wall. */
  | { designId: string; kind: 'opening_product'; opening: OpeningRef; product: ProductCard; fit: 'fits' | 'resize'; resizeTo?: { widthCm: number; heightCm: number }; sillKeptCm?: number; sillSetCm?: number; replaces?: string };
/** One item a remove card lists: its name, picture and price (with its variant) as the design counts it. */
export interface RemoveItemCard { itemId: string; name: string; image: string | null; price?: number }
/** What the replaced item is today (price with its variant, size in cm), so the card can show the difference. Every field is optional: history replay and older cards lack them. */
export interface ReplaceCurrent { price?: number; currency?: string; dimsCm?: { width: number; depth: number; height: number } }
export interface OpeningRef { id: string; type: 'DOOR' | 'WINDOW'; wallNumber: number | null; widthCm: number; heightCm: number; sillCm: number }
export interface Fit { designId: string; productId: string; fits: boolean; reasons: string[] }
export interface BudgetSplit { budgetTry: number; rows: { category: string; shareTry: number }[] }
export type ChatEvent =
  | { event: 'tier'; data: { tier: ChatTier; model: string; reason: string } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'tool'; data: { name: string; status: 'started' | 'done' | 'error' } }
  | { event: 'products'; data: { items: ProductCard[] } }
  | { event: 'map'; data: StoreMap }
  | { event: 'inquiry'; data: InquiryDraft }
  | { event: 'modular'; data: ModularConfiguration }
  | { event: 'placement'; data: Placement }
  | { event: 'fit'; data: Fit }
  | { event: 'budget'; data: BudgetSplit }
  | { event: 'notice'; data: { code: string; message?: string } }
  | { event: 'usage'; data: { creditsUsed: number; creditsLeft: number; dailyLeft: number } }
  | { event: 'done'; data: { messageId: string } }
  | { event: 'error'; data: { code: string; currentPlan?: ChatStatus['currentPlan']; requiredTier?: ChatMode; needed?: number; total?: number } };
export class ChatError extends Error {
  constructor(readonly code: string, readonly details: Record<string, unknown> = {}) {
    super(code);
    this.name = 'ChatError';
  }
}
