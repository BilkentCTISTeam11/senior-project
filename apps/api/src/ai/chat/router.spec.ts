import { describe, expect, it, vi } from 'vitest';
import { ChatRouter, scoreChat } from './router';
import { type AiClient, CHAT_RESPONSE_TOKENS, worstCaseCost } from '../ai.client';
import type { AppConfigService } from '../../config/app-config.service';
import type { ChatStatus } from './chat.events';
import { SemanticTurnBudget } from './semantic-correction';
import { CHAT_TURN_COST_CAP_MICRO_USD } from '../../billing/catalogue';
const status: ChatStatus = { currentPlan: { id: 'p', code: 'free', name: 'Free' }, customer: true, enabled: true, tiers: ['fast', 'balanced'], modes: ['fast', 'auto', 'balanced'], creditsUsed: 0, creditsLeft: 20, dailyLeft: 30, monthlyCostCapMicroUsd: 1000000n };
function setup() {
  const streamChat = vi.fn().mockResolvedValue({ message: { content: [{ type: 'text', text: '{"level":"complex","confidence":0.9}' }] } });
  return { streamChat, router: new ChatRouter({ streamChat } as unknown as AiClient, {
    chat: { fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' },
  } as AppConfigService) };
}
describe('chat routing', () => {
  it('scores greetings, comparisons and multi constraint messages deterministically', () => {
    expect(scoreChat('Merhaba')).toBe('simple');
    expect(scoreChat('Bu iki koltuğu karşılaştır')).toBe('standard');
    expect(scoreChat('Beyaz renk 200 cm genişlik bütçe 1000 TL')).toBe('standard');
  });
  it('sends delete and remove requests to a tier with the owner tools, without catching look-alike words', () => {
    for (const text of ['Klimayı kaldır', 'Duvarda asılan neydi Klimayı kaldır', 'lambaderi sil', 'bu koltuğu çıkar', 'remove the lamp', 'please delete the sofa', 'get rid of the rug']) expect(scoreChat(text)).toBe('standard');
    expect(scoreChat('Merhaba')).toBe('simple');
    expect(scoreChat('silah dolabı var mı')).not.toBe('standard');
    expect(scoreChat('tüm odayı baştan tasarla, eskileri kaldır')).toBe('complex');
  });
  it('does not pay for deterministic routes and honours explicit balanced', async () => {
    const { router, streamChat } = setup();
    expect(await router.choose({ text: 'Merhaba', conversationLength: 0, mode: 'auto', status, operationId: 'op' })).toMatchObject({ tier: 'fast', model: 'claude-haiku-5-5' });
    expect(await router.choose({ text: 'Merhaba', conversationLength: 0, mode: 'balanced', status, operationId: 'op' })).toMatchObject({ tier: 'balanced' });
    expect(streamChat).not.toHaveBeenCalled();
  });
  it('uses the bounded, accounted classifier only for the middle band', async () => {
    const { router, streamChat } = setup();
    expect(await router.choose({ text: 'a'.repeat(150), conversationLength: 0, mode: 'auto', status, operationId: 'op', userId: 'u', maxCostMicroUsd: 300000n })).toMatchObject({ tier: 'balanced', reason: 'classifier_complex' });
    expect(streamChat).toHaveBeenCalledWith(expect.objectContaining({ feature: 'chat-router', userId: 'u', maxTokens: 128, maxCostMicroUsd: 300000n }));
  });
  it('caps automatic requests and rejects explicit modes outside the plan', async () => {
    const { router } = setup();
    expect(await router.choose({ text: 'compare tables', conversationLength: 0, mode: 'auto', status: { ...status, tiers: ['fast'] }, operationId: 'op' })).toMatchObject({ tier: 'fast', notice: { code: 'tier_capped' } });
    await expect(router.choose({ text: 'hi', conversationLength: 0, mode: 'strong', status, operationId: 'op' })).rejects.toMatchObject({ code: 'MODE_NOT_IN_PLAN' });
  });

  it('uses Haiku within the Automatic ceiling even for a strong tool tier', async () => {
    const { router, streamChat } = setup();
    const request = {
      text: 'Plan the entire room', conversationLength: 0, mode: 'auto' as const,
      status: { ...status, tiers: ['fast', 'balanced', 'strong'] as ChatStatus['tiers'] },
      operationId: 'op', maxCostMicroUsd: CHAT_TURN_COST_CAP_MICRO_USD.auto,
    };
    expect(await router.choose(request)).toMatchObject({
      tier: 'fast', model: 'claude-haiku-5-5', toolTier: 'strong', notice: { code: 'budget_capped' },
    });
    await expect(router.choose({ ...request, status: { ...request.status, tiers: ['balanced', 'strong'] } }))
      .rejects.toMatchObject({ code: 'CHAT_TURN_LIMIT' });
    expect(streamChat).not.toHaveBeenCalled();
  });

  it('admits a 25K-input first call for each explicit default model within its approved ceiling', () => {
    const cost = (model: string) => worstCaseCost(model, 25_000, CHAT_RESPONSE_TOKENS);
    expect(cost('claude-haiku-5-5')).toBeLessThanOrEqual(CHAT_TURN_COST_CAP_MICRO_USD.fast);
    expect(cost('claude-sonnet-5-5')).toBeLessThanOrEqual(CHAT_TURN_COST_CAP_MICRO_USD.balanced);
    expect(cost('claude-opus-5-5')).toBeLessThanOrEqual(CHAT_TURN_COST_CAP_MICRO_USD.strong);
  });

  it('rechecks the remaining Automatic budget after its paid classifier', async () => {
    const { router, streamChat } = setup();
    const refreshBudget = vi.fn().mockResolvedValue(11_999n);
    await expect(router.choose({
      text: 'a'.repeat(150), conversationLength: 0, mode: 'auto', status, operationId: 'op',
      maxCostMicroUsd: CHAT_TURN_COST_CAP_MICRO_USD.auto, refreshBudget,
    })).rejects.toMatchObject({ code: 'CHAT_TURN_LIMIT' });
    expect(refreshBudget).toHaveBeenCalledOnce();
    expect(streamChat).toHaveBeenCalledBefore(refreshBudget);
  });
  it('S6: gates an explicit mode by plan.modes only, never by chat_tiers', async () => {
    const { router } = setup();
    // chat_tiers lacks strong (the internal auto cap), plan.modes has it: the explicit choice runs.
    expect(await router.choose({ text: 'Hi', conversationLength: 0, mode: 'strong', status: { ...status, tiers: ['fast'], modes: ['fast', 'auto', 'strong'] }, operationId: 'op' })).toMatchObject({ tier: 'strong', reason: 'explicit' });
    // chat_tiers has balanced, plan.modes does not: refused.
    await expect(router.choose({ text: 'Hi', conversationLength: 0, mode: 'balanced', status: { ...status, modes: ['fast', 'auto'] }, operationId: 'op' })).rejects.toMatchObject({ code: 'MODE_NOT_IN_PLAN', details: { requiredTier: 'balanced' } });
  });
});

it.each(['odama', 'tasarımıma', 'sığar mı', 'bütçeyi böl', 'duvar rengini koyu yeşil yap', 'make the walls beige', 'salonu boya'])('routes design intent %s to standard', (text) => { expect(scoreChat(text)).toBe('standard'); });
it('routes an open design to standard even for a greeting', () => { expect(scoreChat('Merhaba', 0, 'design')).toBe('standard'); });

it.each(['Tüm odayı tasarla', 'Bütün salonu döşe', 'Plan the entire room', 'Adım adım bir salon planı yap'])('routes complete planning to strong without a classifier: %s', async (text) => {
  const { router, streamChat } = setup();
  expect(scoreChat(text, 0, 'design')).toBe('complex');
  expect(await router.choose({ text, conversationLength: 0, mode: 'auto', status: { ...status, tiers: ['fast', 'balanced', 'strong'] }, operationId: 'op' })).toMatchObject({ tier: 'strong', model: 'claude-opus-5-5', reason: 'score_complex' });
  expect(streamChat).not.toHaveBeenCalled();
});
it('admits explicit strong only for entitled plans before any classifier spend', async () => {
  const { router, streamChat } = setup();
  expect(await router.choose({ text: 'Hi', conversationLength: 0, mode: 'strong', status: { ...status, tiers: ['strong'], modes: ['auto', 'strong'] }, operationId: 'op' })).toMatchObject({ tier: 'strong', model: 'claude-opus-5-5' });
  await expect(router.choose({ text: 'Hi', conversationLength: 0, mode: 'strong', status, operationId: 'op' })).rejects.toMatchObject({ code: 'MODE_NOT_IN_PLAN', details: { requiredTier: 'strong' } });
  expect(streamChat).not.toHaveBeenCalled();
});
it('uses strong for a premium classifier complex result and caps free to balanced with notice', async () => {
  const { router } = setup();
  const request = { text: 'a'.repeat(150), conversationLength: 0, mode: 'auto' as const, status, operationId: 'op' };
  expect(await router.choose({ ...request, status: { ...status, tiers: ['strong', 'balanced', 'fast'] } })).toMatchObject({ tier: 'strong', reason: 'classifier_complex' });
  expect(await router.choose(request)).toMatchObject({ tier: 'balanced', notice: { message: expect.stringContaining('Güçlü') } });
});
it('caps to the highest permitted lower tier regardless of configured tier ordering', async () => {
  const { router } = setup();
  const request = { text: 'Tüm odayı tasarla', conversationLength: 0, mode: 'auto' as const, status, operationId: 'op' };
  expect(await router.choose({ ...request, status: { ...status, tiers: ['balanced', 'fast'] } })).toMatchObject({ tier: 'balanced', notice: { code: 'tier_capped' } });
  expect(await router.choose({ ...request, status: { ...status, tiers: ['fast'] } })).toMatchObject({ tier: 'fast', notice: { code: 'tier_capped' } });
});
it.each([{ tiers: [] }, { tiers: ['strong'] as const }])('never silently raises a simple request to an unavailable higher tier (%j)', async ({ tiers }) => {
  const { router, streamChat } = setup();
  await expect(router.choose({ text: 'Hi', conversationLength: 0, mode: 'auto', status: { ...status, tiers: [...tiers] }, operationId: 'op' })).rejects.toMatchObject({ code: 'CHAT_UPGRADE_REQUIRED' });
  expect(streamChat).not.toHaveBeenCalled();
});

it('routes a current photo to standard without classifying the image', () => { expect(scoreChat('Merhaba', 0, undefined, true)).toBe('standard'); });

it.each(['Tüm odalar için fikir', 'komple evrak gerekir mi', 'bütün evler pahalı', 'Tüm salonlar', 'the whole roomba', 'multi stepper'])('does not treat a mere prefix as whole-room planning: %s', (text) => { expect(scoreChat(text)).not.toBe('complex'); });
it.each(['tüm odayı yenile.', 'Komple salon döşe', 'BÜTÜN EVİ tasarla', '(tüm ev)', 'Whole room makeover', 'multi-step plan', 'adım adım bir ev planı çıkar'])('keeps whole-room planning complex across Turkish case and punctuation: %s', (text) => { expect(scoreChat(text)).toBe('complex'); });

it.each(['şimdi düzenle', 'yerleşimi düzelt', 'ikinci koltuk birincinin aynısı olsun', 'bununla değiştir', 'tüm odayı düzenle'])('routes existing-design edit intent %s to standard', (text) => { expect(scoreChat(text, 0, 'design')).toBe('standard'); });

it.each(['giriş kapısını ahşap bir kapıyla değiştir', 'salondaki pencereye beyaz PVC pencere tak', 'pencereye tül perde öner', 'storları değiştir', 'balkon kapısı', 'replace the front door', 'suggest curtains for the window', 'Kornişli perde'])('AI-37 routes door, window and curtain request %s to standard (owner tools)', (text) => {
  expect(scoreChat(text)).toBe('standard');
});
it.each(['store opening hours', 'history of modern sofa', 'tulip table', 'storage bench', 'kapital', 'vindoo'])('AI-37 does not mistake %s for an opening request', (text) => {
  expect(scoreChat(text)).not.toBe('standard');
});

it.each(['Tüm salonu döşe, perdeler dahil', 'Plan the entire room around the window', 'komple odayı pencere ve kapıya göre tasarla'])('AI-37 keeps whole-room planning strong even when it mentions openings: %s', (text) => {
  expect(scoreChat(text)).toBe('complex');
});

it('S3.3: the classifier call is counted in the turn ledger (routing + provider HTTP + cost); no call and no ledger change nothing', async () => {
  const { router, streamChat } = setup();
  streamChat.mockImplementation(async (request: { beforeProviderRequest?: (kind: 'count' | 'generation') => void }) => {
    request.beforeProviderRequest?.('count'); request.beforeProviderRequest?.('generation');
    return { message: { content: [{ type: 'text', text: '{"level":"complex","confidence":0.9}' }] }, costMicroUsd: 1234n };
  });
  const ledger = new SemanticTurnBudget();
  await router.choose({ text: 'a'.repeat(150), conversationLength: 0, mode: 'auto', status, operationId: 'op', ledger });
  expect([ledger.routing, ledger.http, ledger.costMicroUsd]).toEqual([1, 2, 1234n]);
  // a deterministic route makes no provider call: nothing is counted
  const quiet = new SemanticTurnBudget();
  await router.choose({ text: 'Merhaba', conversationLength: 0, mode: 'auto', status, operationId: 'op', ledger: quiet });
  expect([quiet.routing, quiet.http, quiet.costMicroUsd]).toEqual([0, 0, 0n]);
  // without a ledger the provider request carries no hook (flag off: unchanged call)
  streamChat.mockClear();
  await router.choose({ text: 'a'.repeat(150), conversationLength: 0, mode: 'auto', status, operationId: 'op' });
  expect(streamChat.mock.calls[0]![0]).not.toHaveProperty('beforeProviderRequest');
});
