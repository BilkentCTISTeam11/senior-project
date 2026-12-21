import { AiHttpException } from '../ai-http';
import { AiChatCreditsError, AiError } from '../ai.errors';
import { ChatError } from './chat.events';

/**
 * Errors that end a chat turn with their own code and are never turned into a tool error, a wrap-up answer or a semantic clarification:
 * chat errors (CHAT_TURN_LIMIT among them), the turn's cost ceiling refused by the client (AiChatCreditsError), an abort, the global
 * budget guard and the user's monthly cap (AI_USER_BUDGET_EXCEEDED).
 */
export function isFatalToolError(error: unknown): boolean {
  if (error instanceof ChatError || error instanceof AiChatCreditsError) return true;
  if (error instanceof AiError) return error.code === 'AI_ABORTED' || error.code === 'AI_BUDGET_EXCEEDED';
  return error instanceof AiHttpException && error.publicCode === 'AI_USER_BUDGET_EXCEEDED';
}

/** S6 §4.4: the turn's provider-cost ceiling is spent (ChatAccessService.turnBudgetMicroUsd) or the client refused a call against it. */
export function isTurnLimit(error: unknown): boolean {
  return (error instanceof ChatError && error.code === 'CHAT_TURN_LIMIT') || error instanceof AiChatCreditsError;
}
