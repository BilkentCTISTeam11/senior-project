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
