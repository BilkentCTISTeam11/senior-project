import type { AiChatRequest, AiChatResult } from '../ai.types';
import { primeIntentSafety } from '../propose/intent-safety';
import {
  compareSemanticIntent, extractSemanticIntent, observedIntentFromPlacement, type SemanticExtractionResult, type SemanticSceneIdentity,
} from './semantic-verifier';
import type { Placement } from './chat.events';
import type { SemanticCheck } from './semantic-correction';

export const SEMANTIC_CLARIFY = 'İsteğinizdeki tüm koşulları güvenilir biçimde doğrulayamadım. Hangi eşyayı nereye taşımamı ve hangi koşulları korumamı istediğinizi netleştirir misiniz?';
export const SEMANTIC_CLARIFY_EN = 'I couldn’t verify all parts of the request. Could you clarify which items should move, where they should go, and which constraints should stay in place?';
export const SEMANTIC_RETRY = 'Revise the plan once using the structured semantic failures. Reuse propose_rearrange. Keep the user’s original goal, authorization and all residuals. Ask for clarification if anything is still unclear. No other tools.';
/** S3.3: the one retry after a propose_rearrange TOOL error (the typed error is the previous tool result). */
export const TOOL_RETRY = 'Repair the propose_rearrange call once using the typed error of the previous tool result. Keep the user’s original goal: the same items to move (add none), the same modes, keepTargets and every deferred / unsupported entry. Ask for clarification instead if the error cannot be fixed from what the user already said. No other tools.';
const dataPrefix = '<UNTRUSTED_DATA>\n', dataSuffix = '\n</UNTRUSTED_DATA>';

export const unavailableSemanticCheck = (code: string): SemanticCheck => ({
  verified: false, retryable: false, failures: [{ category: 'integration_conflict', code }],
});

export const semanticSceneOf = (content: string): SemanticSceneIdentity | undefined => {
  if (!content.startsWith(dataPrefix) || !content.endsWith(dataSuffix)) return;
  try {
    const scene = JSON.parse(content.slice(dataPrefix.length, -dataSuffix.length)) as SemanticSceneIdentity & { itemCount?: number;
      interaction?: { stale?: unknown; selected?: { itemId: string }[]; lastApplied?: { target: { itemId: string }[]; reference: { itemId: string }[]; canonicalDestination?: NonNullable<SemanticSceneIdentity['lastApplied']>['canonicalDestination'] } } };
    if (!scene.designId || !Number.isSafeInteger(scene.designVersion) || !Array.isArray(scene.items) || scene.items.length !== scene.itemCount) return;
    const interaction = scene.interaction?.stale ? undefined : scene.interaction;
    const last = interaction?.lastApplied;
    return { ...scene, ...(interaction?.selected ? { selectedItemIds: interaction.selected.map(item => item.itemId) } : {}),
      ...(last ? { lastApplied: { targetIds: last.target.map(item => item.itemId), referenceIds: last.reference.map(item => item.itemId),
        ...(last.canonicalDestination ? { canonicalDestination: last.canonicalDestination } : {}) } } : {}) };
  } catch { return undefined; }
};

/** Scene items that no target is or rides on (a child follows its parent), in scene order. */
export function restOfScene(scene: SemanticSceneIdentity, targetIds: readonly string[]): string[] {
  const moving = new Set(targetIds);
  for (let grew = true; grew;) {
    grew = false;
    for (const item of scene.items) if (!moving.has(item.itemId) && item.parentItemId !== undefined && moving.has(item.parentItemId)) { moving.add(item.itemId); grew = true; }
  }
  return scene.items.filter(item => !moving.has(item.itemId)).map(item => item.itemId);
}

/** The extraction request contains the stored user text and the owner-checked scene only. */
export async function assessCard(
  userText: string, card: Extract<Placement, { kind: 'rearrange' }>, scene: SemanticSceneIdentity,
  generate: (request: Pick<AiChatRequest, 'system' | 'messages' | 'tools' | 'effort' | 'maxTokens' | 'outputSchema'>) => Promise<AiChatResult>,
  remembered: { expected?: SemanticExtractionResult } = {},
): Promise<SemanticCheck> {
  if (card.designId !== scene.designId || card.designVersion !== scene.designVersion)
    return unavailableSemanticCheck('SEMANTIC_SCENE_STALE');
  const expected = await extractSemanticIntent({ userText, scene, async generate(request) {
    const result = await generate({
      system: [{ type: 'text', text: request.systemPrefix }],
      messages: request.messages.map(message => ({ role: message.role, content: message.content.filter(block => block.type === 'text').map(block => ({ type: 'text', text: block.text })) })),
      tools: [], effort: 'low', maxTokens: request.maxTokens, outputSchema: request.schema,
    });
    if (result.message.stop_reason !== 'end_turn') throw new Error('Semantic extraction did not finish');
    return request.parse(JSON.parse(result.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')));
  } });
  const keepItemIds = card.planProposal?.keepItemIds ?? card.keepItemIds;
  const targets = card.planProposal?.actions.map(action => action.targetId) ?? card.moveItemIds ?? [];
  const safety = primeIntentSafety({ keepItemIds }, userText);
  const observed = observedIntentFromPlacement(card, targets.flatMap(targetId => safety.prohibitions.map(constraint => ({ targetId, constraint }))));
  // S4.0: "the rest of the room" is kept by the server's ledger (plan-proposal): every scene item no target moves or carries.
  if (safety.keepRest) observed.restKeepItemIds = restOfScene(scene, targets);
  const verdict = compareSemanticIntent(expected, observed);
  const original = remembered.expected ? compareSemanticIntent(remembered.expected, observed) : undefined;
  if (!remembered.expected && expected.ok) remembered.expected = expected;
  const matches = (status: string) => status === 'match' || status === 'partial';
  return {
    verified: matches(verdict.status) && (!original || matches(original.status)),
    retryable: !original && verdict.status === 'recoverable' && !verdict.residuals.some(r => r.status === 'unsupported'),
    failures: [...verdict.issues, ...(original?.issues ?? [])],
  };
}
