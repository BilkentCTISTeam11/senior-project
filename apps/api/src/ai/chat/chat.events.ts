export type ChatTier = 'fast' | 'balanced' | 'strong';
export type ChatMode = 'auto' | ChatTier;
export interface ChatStatus {
  currentPlan: { id: string; code: string; name: string };
  enabled: boolean;
  tiers: ChatTier[];
  creditsUsed: number;
  creditsLeft: number;
  dailyLeft: number;
  monthlyCostCapMicroUsd: bigint;
  remainingMicroUsd: bigint;
}
export interface ProductCard {
  id: string; slug: string; name: string; price: number; currency: string;
  vendor: string; category: string; dimsCm: { width: number; depth: number; height: number };
  colours: string[]; styleTags: string[]; image: string | null;
}
export type ChatEvent =
  | { event: 'tier'; data: { tier: ChatTier; model: string; reason: string } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'tool'; data: { name: string; status: 'started' | 'done' | 'error' } }
  | { event: 'products'; data: { items: ProductCard[] } }
  | { event: 'notice'; data: { code: string; message?: string } }
  | { event: 'usage'; data: { creditsUsed: number; creditsLeft: number; dailyLeft: number } }
  | { event: 'done'; data: { messageId: string } }
  | { event: 'error'; data: { code: string; currentPlan?: ChatStatus['currentPlan']; requiredTier?: ChatTier } };
export class ChatError extends Error {
  constructor(readonly code: string, readonly details: Record<string, unknown> = {}) {
    super(code);
    this.name = 'ChatError';
  }
}
