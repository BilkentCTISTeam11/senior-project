import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const uuidToken = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const conversation = z.string().regex(uuidToken);
export const token = z.string().regex(uuidToken);
export const numericId = z.string().regex(/^[1-9]\d{0,31}$/);
const plainDecimal = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/;
const exponentialDecimal = /^(0|[1-9]\d{0,17})(?:\.(\d{1,12}))?[eE]([+-]?\d{1,2})$/;

function normalizeDecimal(value: string) {
  if (plainDecimal.test(value)) return value;
  const match = exponentialDecimal.exec(value);
  if (!match) return null;
  const whole = match[1]!;
  const digits = whole + (match[2] ?? '');
  if (/^0+$/.test(digits)) return '0';
  const point = whole.length + Number(match[3]);
  const expanded = point <= 0 ? '0.' + '0'.repeat(-point) + digits
    : point >= digits.length ? digits.padEnd(point, '0')
      : digits.slice(0, point) + '.' + digits.slice(point);
  const normalized = signaturePrice(expanded.replace(/^0+(?=\d)/, ''));
  return plainDecimal.test(normalized) ? normalized : null;
}

export const decimal = z.string().transform((value, context) => {
  const amount = normalizeDecimal(value);
  if (amount === null) {
    context.addIssue({ code: 'custom', message: 'Invalid iyzico decimal' });
    return z.NEVER;
  }
  return amount;
});

const webhook = z.strictObject({
  iyziEventType: z.literal('CHECKOUT_FORM_AUTH'),
  iyziPaymentId: numericId,
  token,
  paymentConversationId: conversation,
  status: z.enum(['SUCCESS', 'FAILURE', 'INIT_THREEDS', 'CALLBACK_THREEDS']),
  merchantId: z.string().min(1).max(128).optional(),
  iyziReferenceCode: z.string().min(1).max(128).optional(),
  iyziEventTime: z.string().regex(/^\d{1,20}$/).optional(),
});

export function iyzicoAuthorization(apiKey: string, secret: string, pathname: string, body = '', nonce = randomBytes(16).toString('hex')) {
  const signature = createHmac('sha256', secret).update(nonce + pathname + body).digest('hex');
  const value = Buffer.from(`apiKey:${apiKey}&randomKey:${nonce}&signature:${signature}`).toString('base64');
  return { authorization: `IYZWSv2 ${value}`, 'x-iyzi-rnd': nonce };
}

function verifyHex(secret: string, message: string, signature: unknown) {
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const actual = Buffer.from(signature, 'hex');
  const expected = createHmac('sha256', secret).update(message).digest();
  return timingSafeEqual(expected, actual);
}

export function verifyIyzicoResponse(secret: string, fields: string[], signature: unknown) {
  return verifyHex(secret, fields.join(':'), signature);
}

/** Node 22 supplies the original JSON number lexeme to the reviver, even past MAX_SAFE_INTEGER. */
export function parseIyzicoJson(text: string): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number') return value;
    if (!context?.source) throw new Error('iyzico requires a lossless JSON number parser');
    return context.source;
  }) as unknown;
}

export function verifyCheckoutWebhook(raw: string, signature: unknown, secret: string, accountId: string) {
  if (!signature || !accountId || !secret || Buffer.byteLength(raw) > 16 * 1024) return null;
  let decoded: unknown;
  try {
    decoded = parseIyzicoJson(raw);
  } catch {
    return null;
  }
  const body = webhook.safeParse(decoded);
  if (!body.success) return null;
  const { iyziEventType: eventType, iyziPaymentId: paymentId, token, paymentConversationId: conversationId, status } = body.data;
  const authenticated = [eventType, paymentId, token, conversationId, status];
  if (!verifyHex(secret, secret + authenticated.join(''), signature)) return null;

  // Derive deduplication from signed fields; do not use the provider's unsigned reference, merchant ID or timestamp.
  const eventKey = createHash('sha256').update('renoda/iyzico/hpp/v1\0')
    .update(JSON.stringify([accountId, ...authenticated])).digest('hex');
  return { eventKey, accountId, eventType, paymentId, token, conversationId, status };
}

/** iyzico signs prices without redundant fractional zeroes. */
export function signaturePrice(value: string) {
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

export const minorAmount = decimal.transform((value, context) => {
  const [whole, fraction = ''] = signaturePrice(value).split('.');
  if (fraction.length > 2) {
    context.addIssue({ code: 'custom', message: 'Expected an exact amount in kuruş' });
    return z.NEVER;
  }
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
});

export function formatMinor(value: bigint) {
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}
