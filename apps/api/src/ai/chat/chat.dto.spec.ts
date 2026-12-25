import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AnonymousChatDto, ChatMessageDto } from './chat.dto';

/** The global pipe of main.ts, including implicit conversion. */
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } });
type Ctor = new () => object;
const run = (metatype: Ctor, value: unknown) => pipe.transform(value, { type: 'body', metatype });

describe('chat DTOs: text is strictly a string (D6)', () => {
  it('accepts a normal string and keeps it unchanged', async () => {
    await expect(run(ChatMessageDto, { text: 'merhaba' })).resolves.toMatchObject({ text: 'merhaba' });
  });
  it.each([[5], [true], [null], [['a']], [{ a: 1 }]])('rejects non-string text %j instead of coercing it', async (text) => {
    await expect(run(ChatMessageDto, { text })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(AnonymousChatDto, { text })).rejects.toBeInstanceOf(BadRequestException);
  });
  it('rejects non-string anonymous history text', async () => {
    await expect(run(AnonymousChatDto, { text: 'ok', history: [{ role: 'user', text: 5 }] })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('chat DTO interaction context (S1.3)', () => {
  const operation = { id: 'o1', status: 'applied', kind: 'closer', targetIds: ['a'], referenceIds: ['b'], amount: 'little' };
  const context = { designId: '019a1122-1234-7123-8123-123456789abc', designVersion: 3, selectedItemIds: ['a'], operations: [operation] };
  it('is optional; a valid context passes through unchanged', async () => {
    expect(((await run(ChatMessageDto, { text: 'biraz daha' })) as { interaction?: unknown }).interaction).toBeUndefined();
    await expect(run(ChatMessageDto, { text: 'biraz daha', designId: context.designId, interaction: context })).resolves.toMatchObject({ interaction: context });
  });
  it.each([
    [{ ...context, operations: Array.from({ length: 6 }, (_, n) => ({ ...operation, id: `o${n}` })) }],
    [{ ...context, operations: [{ ...operation, status: 'done' }] }],
    [{ ...context, operations: [{ ...operation, secret: 1 }] }],
    [{ ...context, designVersion: 'x' }],
    [{ ...context, unknown: true }],
    ['text'], [[]], [5],
  ])('rejects a malformed context strictly: %j', async (interaction) => {
    await expect(run(ChatMessageDto, { text: 'x', interaction })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('chat DTO request key (R-091)', () => {
  const requestKey = '019a1122-1234-7123-8123-123456789abc';
  it('is optional, keeps a UUID and is accepted (and unused) on anonymous chat', async () => {
    expect(((await run(ChatMessageDto, { text: 'x' })) as { requestKey?: string }).requestKey).toBeUndefined();
    await expect(run(ChatMessageDto, { text: 'x', requestKey })).resolves.toMatchObject({ requestKey });
    await expect(run(AnonymousChatDto, { text: 'x', requestKey })).resolves.toMatchObject({ requestKey });
  });
  it.each([['abc'], [''], [5]])('rejects %j', async (value) => {
    await expect(run(ChatMessageDto, { text: 'x', requestKey: value })).rejects.toBeInstanceOf(BadRequestException);
  });
});
