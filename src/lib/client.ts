export function requestHeaders(json = false): Record<string, string> { return { 'X-Grok-Request': '1', ...(json ? { 'Content-Type': 'application/json' } : {}) }; }
import { errorMessage, object, type GenerationResult } from './responses';
import type { ChatEvent } from './stream';
export async function readApiResponse(response: Response, reportExpiredSession = true): Promise<Record<string, unknown>> {
  let data: unknown;
  try { data = await response.json(); } catch { throw new Error(`Сервер вернул ответ не в JSON (HTTP ${response.status}).`); }
  if (reportExpiredSession && response.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event('grok-session-expired'));
  if (!response.ok) throw new Error(errorMessage(data));
  return object(data);
}
// Reads the newline-delimited events of a streamed text answer. JSON answers are accepted too.
export async function readChatStream(response: Response, onEvent: (event: ChatEvent) => void): Promise<GenerationResult> {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
    const data = await readApiResponse(response);
    if (!data.result) throw new Error('Сервер не вернул результат генерации.');
    return data.result as unknown as GenerationResult;
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      if (done && buffer) lines.push(buffer);
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as ChatEvent;
        if (event.type === 'result') return event.result;
        if (event.type === 'error') throw new Error(event.error);
        onEvent(event);
      }
      if (done) throw new Error('Соединение с сервером прервано до завершения ответа.');
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
// The page's CSP does not allow fetch() of data: and blob: URLs, so files are decoded here.
export function dataUrlBlob(source: string): Blob {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
  if (!match) throw new Error('Требуется корректный base64 data URI файла.');
  const binary = atob(match[2]), bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: match[1] });
}
export function readDataUrl(file: Blob, name = 'file'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Не удалось прочитать ${name}.`));
    reader.readAsDataURL(file);
  });
}
// Turns media received as data URLs into local files with short blob: addresses.
export async function localizeMedia(result: GenerationResult, signal: AbortSignal): Promise<GenerationResult> {
  if (result.type === 'video' || (result.type === 'text' && !result.urls?.length)) return result;
  if (result.type === 'audio') {
    if (!result.content.startsWith('data:audio/')) return result;
    const blob = dataUrlBlob(result.content);
    return { ...result, content: URL.createObjectURL(blob), blobs: [blob] };
  }
  const blobs = (result.urls ?? [result.content]).map(source => {
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(source)) throw new Error('Сервер не вернул файл изображения.');
    return dataUrlBlob(source);
  });
  signal.throwIfAborted();
  const urls = blobs.map(blob => URL.createObjectURL(blob));
  return result.type === 'text' ? { ...result, urls, blobs } : { ...result, content: urls[0], urls, blobs, sourceUrl: result.sourceUrl };
}
export async function pollVideo(requestId: string, signal: AbortSignal, onStatus: (value: string, progress?: number) => void): Promise<GenerationResult> {
  const deadline = Date.now() + 15 * 60 * 1000;
  let failures = 0;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await fetch(`/api/grok?request_id=${encodeURIComponent(requestId)}`, { headers: requestHeaders(), signal });
    } catch (error) {
      signal.throwIfAborted();
      if (++failures > 5) throw error;
      onStatus(`Сеть недоступна. Повтор проверки (${failures}/5)…`);
      await abortableDelay(5000, signal);
      continue;
    }
    if ([429, 500, 502, 503, 504].includes(response.status)) {
      if (++failures > 5) throw new Error('Не удалось проверить статус видео. Можно возобновить ожидание по request_id.');
      onStatus(`Повтор проверки статуса (${failures}/5)…`);
    } else {
      const data = await readApiResponse(response);
      failures = 0;
      if (data.result) {
        const result = data.result as unknown as GenerationResult;
        onStatus('Получение видеофайла…');
        const media = await fetch(`/api/grok?action=download&request_id=${encodeURIComponent(requestId)}`, { headers: requestHeaders(), signal });
        if (!media.ok) await readApiResponse(media);
        if (media.headers.get('content-type')?.split(';')[0] !== 'video/mp4') throw new Error('Сервер не вернул готовый MP4-файл. Повторите проверку задания.');
        const blob = await media.blob();
        signal.throwIfAborted();
        if (!blob.size) throw new Error('Сервер вернул пустой видеофайл.');
        return { ...result, sourceUrl: result.content, content: URL.createObjectURL(blob), blobs: [blob], mime: 'video/mp4' };
      }
      if (data.status !== 'pending') throw new Error('Неизвестный статус задания видео.');
      onStatus(`Видео генерируется. Задание: ${requestId}`, typeof data.progress === 'number' ? data.progress : undefined);
    }
    const retryAfter = Number(response.headers.get('retry-after'));
    await abortableDelay(Math.min(60000, Math.max(5000, Number.isFinite(retryAfter) ? retryAfter * 1000 : 5000)), signal);
  }
  throw new Error('Ожидание видео превысило 15 минут. Можно продолжить проверку по request_id.');
}
export function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
