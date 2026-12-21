import { USER_REQUEST_MAX } from './targeted-move';

/**
 * S3.1: the user's own words of a chat turn, as the SERVER stored them. The chat service stores the message text, plus this marker line
 * when a photo was attached (the photo itself is never stored); the plan path reads the text back with the marker removed, using
 * exactly the same slice the chat tool received (`ctx.userRequest`), so the stored turn and the card text can be compared byte for byte.
 */
export const CHAT_IMAGE_MARKER = '\n[Fotoğraf eklendi; saklanmadı.]';

/** The text stored for a user turn: the (trimmed) message, with the marker line when a photo was attached. */
export const storedUserText = (text: string, hasImage: boolean): string => (hasImage ? `${text}${CHAT_IMAGE_MARKER}` : text);

/**
 * The authoritative request text of a stored user message: the marker suffix removed (exactly one, at the end), at most
 * USER_REQUEST_MAX characters, trimmed (a card's `userRequest` is trimmed by its schema). A user text that itself ends with the marker
 * loses it here and then differs from the card: that fails closed (USER_REQUEST_MISMATCH), never open.
 */
export function userRequestOfStored(stored: string): string {
  const text = stored.endsWith(CHAT_IMAGE_MARKER) ? stored.slice(0, -CHAT_IMAGE_MARKER.length) : stored;
  return text.slice(0, USER_REQUEST_MAX).trim();
}

/** The first text block of a stored message `content` (the user rows hold exactly one), or '' when there is none. */
export function textOfStoredContent(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const block = content.find((b): b is { type: 'text'; text: string } => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string');
  return block?.text ?? '';
}
