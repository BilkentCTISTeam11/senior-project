import { describe, expect, it, vi } from 'vitest';
import { ChatRouter, scoreChat } from './router';
import type { AiClient } from '../ai.client';
import type { AppConfigService } from '../../config/app-config.service';
import type { ChatStatus } from './chat.events';
const status: ChatStatus = { currentPlan: { id: 'p', code: 'free', name: 'Free' }, enabled: true, tiers: ['fast', 'balanced'], creditsUsed: 0, creditsLeft: 300, dailyLeft: 30, remainingMicroUsd: 300000n, monthlyCostCapMicroUsd: 1000000n };
function setup() {
  const streamChat = vi.fn().mockResolvedValue({ message: { content: [{ type: 'text', text: '{"level":"complex","confidence":0.9}' }] } });
  return { streamChat, router: new ChatRouter({ streamChat } as unknown as AiClient, { chat: { fast: 'fast-id', balanced: 'balanced-id' } } as AppConfigService) };
}
describe('chat routing', () => {
  it('scores greetings, comparisons and multi constraint messages deterministically', () => {
    expect(scoreChat('Merhaba')).toBe('simple');
    expect(scoreChat('Bu iki koltuğu karşılaştır')).toBe('standard');
    expect(scoreChat('Beyaz renk 200 cm genişlik bütçe 1000 TL')).toBe('standard');
  });
  it('does not pay for deterministic routes and honours explicit balanced', async () => {
    const { router, streamChat } = setup();
    expect(await router.choose({ text: 'Merhaba', conversationLength: 0, mode: 'auto', status, operationId: 'op' })).toMatchObject({ tier: 'fast', model: 'fast-id' });
    expect(await router.choose({ text: 'Merhaba', conversationLength: 0, mode: 'balanced', status, operationId: 'op' })).toMatchObject({ tier: 'balanced' });
    expect(streamChat).not.toHaveBeenCalled();
  });
  it('uses the bounded, accounted classifier only for the middle band', async () => {
    const { router, streamChat } = setup();
    expect(await router.choose({ text: 'a'.repeat(150), conversationLength: 0, mode: 'auto', status, operationId: 'op', userId: 'u' })).toMatchObject({ tier: 'balanced', reason: 'classifier_complex' });
    expect(streamChat).toHaveBeenCalledWith(expect.objectContaining({ feature: 'chat-router', userId: 'u', maxTokens: 128, maxCostMicroUsd: 300000n }));
  });
  it('caps automatic requests and rejects explicit unsupported tiers', async () => {
    const { router } = setup();
    expect(await router.choose({ text: 'compare tables', conversationLength: 0, mode: 'auto', status: { ...status, tiers: ['fast'] }, operationId: 'op' })).toMatchObject({ tier: 'fast', notice: { code: 'tier_capped' } });
    await expect(router.choose({ text: 'hi', conversationLength: 0, mode: 'strong', status: { ...status, tiers: ['strong', 'fast'] }, operationId: 'op' })).rejects.toMatchObject({ code: 'CHAT_UPGRADE_REQUIRED' });
  });
});

it.each(['odama', 'tasarımıma', 'sığar mı', 'bütçeyi böl'])('routes design intent %s to standard', (text) => { expect(scoreChat(text)).toBe('standard'); });
it('routes an open design to standard even for a greeting', () => { expect(scoreChat('Merhaba', 0, 'design')).toBe('standard'); });
