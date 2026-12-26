import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import { isQuestion, sentencesOf } from '../sentences';
import { splitTurns } from './history-window';
import { isFixedClarification } from './recovery-turn';
import { SEMANTIC_CLARIFY, SEMANTIC_CLARIFY_EN } from './semantic-chat';

/** GENEL-29 (FReq4.2): the assistant asks at most this many clarifying questions before it gives a result. */
export const QUESTION_LIMIT = 3;

/** Fixed texts that answer nothing, so they do not end a row of questions. */
export const CUT_OFF = 'Yanıt kesildi.';
export const REFUSAL = 'Bu isteğe yardımcı olamıyorum. Ev, mobilya veya katalog hakkında başka bir soru sorabilirsiniz.';
export const INCOMPLETE = 'Bu istek için birçok adım denedim ama net bir sonuca ulaşamadım. İsteğinizi biraz daha ayrıntılı yazarsanız kaldığımız yerden devam edebilirim.';

export const LAYOUT_SCOPE_QUESTION = {
  tr: 'Tüm oda için mi alternatif istiyorsunuz? Hangi eşyaların yerinde kalması gerektiğini de belirtir misiniz?',
  en: 'Would you like alternatives for the whole room? Please also tell me which items should stay in place.',
};

/** Shown in place of the questions over the limit. The chat request carries no locale, so both languages are given, as in the other fixed texts. */
export const QUESTION_LIMIT_NOTICE = [
  'Üç soru sordum, artık soru sormayacağım. Eksik bilgileri tek mesajda yazabilir ya da "sen karar ver" diyebilirsin; makul varsayımlarla devam ederim.',
  'I have asked three questions and will not ask more. You can write the missing details in one message or say "you decide", and I will go on with sensible assumptions.',
].join('\n\n');

/** Added to the request once the limit is reached. The cut below holds even when the model ignores it. */
export const QUESTION_LIMIT_PROMPT = 'You have already asked the user three clarifying questions, the most that is allowed. Do not ask anything in this answer, whatever other rule or tool result tells you to ask: any question will be removed. Go on with sensible assumptions, name them in one short sentence, and give a result (products, a card or concrete advice). If something cannot be assumed safely, for example which item is meant, say in one statement what the user should write.';

type Block = { type?: string; text?: string; content?: unknown; is_error?: boolean };
const blocksOf = (message: MessageParam): Block[] => (Array.isArray(message.content) ? (message.content as Block[]) : []);
const PRODUCT_LINK = /\/p\/[\p{L}\p{N}]/u;
/** The tool results that put a card or a map under the answer. */
const CARD = /^<UNTRUSTED_DATA>\n\{"kind":"(?:placement|fit|budget|inquiry|modular|store_map|layout_confirmation_pending)"/;

/** The part of a text whose questions count: a fixed text says the same twice, in Turkish and in English. */
function asking(text: string): string {
  const fixed = isFixedClarification(text) || text === `${SEMANTIC_CLARIFY}\n\n${SEMANTIC_CLARIFY_EN}` || text === `${LAYOUT_SCOPE_QUESTION.tr}\n\n${LAYOUT_SCOPE_QUESTION.en}`;
  return fixed ? text.slice(0, text.indexOf('\n\n')) : text;
}
const questionsIn = (text: string): number => sentencesOf(asking(text)).filter(isQuestion).length;

export const linksProduct = (text: string): boolean => PRODUCT_LINK.test(text);

/**
 * How many questions the assistant has asked since its last result. `messages` ends with the user message being answered. A result is an answer with a
 * product link, a turn that made a card or a map, or an answer that asks nothing.
 */
export function askedSinceResult(messages: readonly MessageParam[]): number {
  let asked = 0;
  for (const turn of splitTurns(messages).slice(0, -1).reverse()) {
    if (turn.some((m) => m.role === 'user' && blocksOf(m).some((b) => b.type === 'tool_result' && !b.is_error && typeof b.content === 'string' && CARD.test(b.content)))) break;
    const answer = turn.filter((m) => m.role === 'assistant' && !blocksOf(m).some((b) => b.type === 'tool_use')).at(-1);
    const text = answer ? blocksOf(answer).map((b) => (b.type === 'text' ? b.text ?? '' : '')).join('') : '';
    if (linksProduct(text)) break;
    const questions = questionsIn(text);
    const open = text === '' || [CUT_OFF, REFUSAL, INCOMPLETE].includes(text) || text.includes(QUESTION_LIMIT_NOTICE);
    if (questions === 0 && !open) break;
    asked += questions;
  }
  return asked;
}

/** The answer with the questions over the limit left out. An answer that brings a result (`hasResult`) may ask again, up to the same number. */
export function withinQuestionLimit(text: string, asked: number, hasResult: boolean): string {
  const allowed = hasResult ? QUESTION_LIMIT : Math.max(0, QUESTION_LIMIT - asked);
  if (questionsIn(text) <= allowed) return text;
  let kept = 0;
  const rest = sentencesOf(text).flatMap((sentence) => {
    if (!isQuestion(sentence)) return [sentence];
    kept += 1;
    // A dropped question at the end of a line leaves the line break to the next one.
    return kept <= allowed ? [sentence] : [];
  }).join('').replace(/\n{3,}/g, '\n\n').trim();
  return allowed > 0 ? rest : [rest, QUESTION_LIMIT_NOTICE].filter(Boolean).join('\n\n');
}
