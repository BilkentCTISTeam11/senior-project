import { describe, expect, it } from 'vitest';
import { readChatEvents, type ChatEvent } from './sse';
const encode = new TextEncoder();
const stream = (text: string, everyByte = false) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const bytes = encode.encode(text);
      if (everyByte) for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      else controller.enqueue(bytes);
      controller.close();
    },
  });
describe('bounded chat SSE parser', () => {
  it('handles every UTF-8 byte split, CRLF, comments and multiline JSON data', async () => {
    const events: ChatEvent[] = [];
    await readChatEvents(
      stream(
        ':heartbeat\r\nevent: delta\r\ndata: {\r\ndata: "text":"İyi bir seçim 🪑"}\r\n\r\nevent: done\ndata: {"messageId":"1"}\n\n',
        true,
      ),
      (event) => events.push(event),
    );
    expect(events).toEqual([
      { event: 'delta', data: { text: 'İyi bir seçim 🪑' } },
      { event: 'done', data: { messageId: '1' } },
    ]);
  });
  it('ignores unknown event types and dispatches a final event without a blank line', async () => {
    const events: ChatEvent[] = [];
    await readChatEvents(
      stream('event: other\ndata: invalid\n\nevent: notice\ndata: {"code":"reset_text"}'),
      (event) => events.push(event),
    );
    expect(events).toEqual([{ event: 'notice', data: { code: 'reset_text' } }]);
  });
  it.each([
    'event: delta\ndata: nope\n\n',
    'event: delta\ndata: []\n\n',
    `data: ${'x'.repeat(131073)}`,
  ])('rejects malformed or excessive data', async (text) => {
    await expect(readChatEvents(stream(text), () => undefined)).rejects.toThrow();
  });
  it('bounds the entire stream including ignored comments', async () => {
    await expect(
      readChatEvents(stream(`:${'x'.repeat(2_097_152)}`), () => undefined),
    ).rejects.toThrow('CHAT_FAILED');
  });
  it('cancels a blocked reader when the caller aborts', async () => {
    const controller = new AbortController();
    const pending = readChatEvents(new ReadableStream(), () => undefined, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

it('dispatches inquiry and modular events without relaxing unknown-event filtering', async () => {
  const events: ChatEvent[] = [];
  await readChatEvents(
    stream(
      'event: inquiry\ndata: {"body":"Draft"}\n\nevent: modular\ndata: {"url":"/configure/sofa"}\n\n',
    ),
    (event) => events.push(event),
  );
  expect(events.map((event) => event.event)).toEqual(['inquiry', 'modular']);
});
