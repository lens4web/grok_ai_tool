import { errorMessage, normalizeResponse, object, type GenerationResult } from './responses';

// The browser receives newline-delimited JSON instead of raw xAI events.
export type ChatEvent =
  | { type: 'text' | 'reasoning'; delta: string }
  | { type: 'tool'; name: string }
  | { type: 'ping' }
  | { type: 'result'; result: GenerationResult }
  | { type: 'error'; error: string };

const HEARTBEAT_MS = 15_000;

export async function* serverSentEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = done ? '' : frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue;
        let event: unknown;
        try { event = JSON.parse(data); } catch { throw new Error('xAI вернул некорректное событие потока.'); }
        yield object(event);
      }
      if (done) return;
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export function chatEvent(event: Record<string, unknown>): ChatEvent | undefined {
  const type = String(event.type ?? '');
  if ((type === 'response.output_text.delta' || type === 'response.refusal.delta') && typeof event.delta === 'string') return { type: 'text', delta: event.delta };
  if (type === 'response.reasoning_summary_text.delta' && typeof event.delta === 'string') return { type: 'reasoning', delta: event.delta };
  if (type === 'response.output_item.added') {
    const name = String(object(event.item).type ?? '');
    return name.endsWith('_call') ? { type: 'tool', name } : undefined;
  }
  if (type === 'response.completed' || type === 'response.incomplete') return { type: 'result', result: normalizeResponse('chat', event.response) };
  if (type === 'response.failed') return { type: 'error', error: errorMessage(event.response) };
  if (type === 'error') return { type: 'error', error: errorMessage(event.error ? event : { error: event.message }) };
}

// `finish` runs exactly once, including when the browser disconnects. It must also abort the upstream request.
export function chatStream(body: ReadableStream<Uint8Array>, redact: (value: unknown) => unknown, finish: () => void): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder(), events = serverSentEvents(body);
  let heartbeat: ReturnType<typeof setInterval>, closed = false;
  const end = () => { if (closed) return; closed = true; clearInterval(heartbeat); finish(); };
  return new ReadableStream({
    start(controller) {
      const send = (event: ChatEvent) => { if (!closed) controller.enqueue(encoder.encode(JSON.stringify(redact(event)) + '\n')); };
      heartbeat = setInterval(() => send({ type: 'ping' }), HEARTBEAT_MS);
      void (async () => {
        try {
          let complete = false;
          for await (const raw of events) {
            const event = chatEvent(raw);
            if (!event) continue;
            send(event);
            if (event.type === 'result' || event.type === 'error') { complete = true; break; }
          }
          if (!complete) send({ type: 'error', error: 'Соединение с xAI прервано до завершения ответа.' });
        } catch (error) {
          send({ type: 'error', error: error instanceof Error && !['TimeoutError', 'AbortError'].includes(error.name) ? error.message : 'Запрос прерван или превышено время ожидания xAI.' });
        } finally { if (!closed) { end(); controller.close(); } }
      })();
    },
    cancel() { end(); },
  });
}
