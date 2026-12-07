export interface ChatEvent {
  event: string;
  data: Record<string, unknown>;
}
const EVENTS = new Set([
  'tier',
  'delta',
  'tool',
  'products',
  'map',
  'placement',
  'layout_alternatives_request',
  'fit',
  'budget',
  'inquiry',
  'modular',
  'notice',
  'usage',
  'done',
  'error',
]);
/** Incremental UTF-8 SSE reader, bounded by bytes and event size. It never retries a spending request. */
export async function readChatEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let event = 'message';
  let data: string[] = [];
  let eventSize = 0;
  let bytes = 0;
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', abort, { once: true });
  const dispatch = () => {
    if (data.length && EVENTS.has(event)) {
      const parsed: unknown = JSON.parse(data.join('\n'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('CHAT_FAILED');
      onEvent({ event, data: parsed as Record<string, unknown> });
    }
    event = 'message';
    data = [];
    eventSize = 0;
  };
  const line = (value: string) => {
    if (value.endsWith('\r')) value = value.slice(0, -1);
    if (!value) {
      dispatch();
      return;
    }
    if (value.startsWith(':')) return;
    const colon = value.indexOf(':');
    const key = colon < 0 ? value : value.slice(0, colon);
    let content = colon < 0 ? '' : value.slice(colon + 1);
    if (content.startsWith(' ')) content = content.slice(1);
    if (key === 'event') event = content;
    if (key === 'data') {
      eventSize += content.length;
      if (eventSize > 131_072) throw new Error('CHAT_FAILED');
      data.push(content);
    }
  };
  try {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    while (true) {
      const result = await reader.read();
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > 2_097_152) throw new Error('CHAT_FAILED');
      buffer += decoder.decode(result.value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        line(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
      if (buffer.length > 131_072) throw new Error('CHAT_FAILED');
    }
    buffer += decoder.decode();
    if (buffer) line(buffer);
    dispatch();
  } finally {
    signal?.removeEventListener('abort', abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
