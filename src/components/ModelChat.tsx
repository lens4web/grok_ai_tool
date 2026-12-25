"use client";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type SetStateAction } from 'react';
import { ChevronDown, ChevronUp, MessageSquarePlus, Paperclip, Send, SlidersHorizontal, Square, X } from 'lucide-react';
import { useAppContext } from './AppContext';
import ModelSummary from './ModelSummary';
import OptionFields, { fieldClass, isPrimary } from './OptionFields';
import TurnView, { Thumbnail, type MediaAction, type Turn, type TurnInput } from './TurnView';
import { modelKind, type AIModel } from '@/lib/models';
import { attachmentLimit, configureVideoVoices, getOptions, normalizeParameters, videoModes, voices as fallbackVoices, type Attachment, type Parameters, type VideoMode } from '@/lib/options';
import { buildRequest, MAX_FILE_BYTES, MAX_HISTORY_TURNS, MAX_TOTAL_BYTES, validateAttachment, type HistoryTurn } from '@/lib/requests';
import { generateVoice } from '@/lib/realtime';
import { localizeMedia, pollVideo, readApiResponse, readChatStream, readDataUrl, requestHeaders } from '@/lib/client';
import { estimateCost, extractActualUsd, formatUsd } from '@/lib/pricing';
import { localizeError } from '@/lib/errors';
import type { GenerationResult } from '@/lib/responses';

const modeLabels: Record<VideoMode, string> = { text: 'From text', image: 'Animate image', reference: 'References', edit: 'Edit video', extend: 'Extend video' };
const roleLabels = { first: 'First frame', last: 'Last frame', reference: 'Reference', keyframe: 'Keyframe' };
const STREAM_REFRESH_MS = 60;
function stopwatch() { const startedAt = Date.now(); return { startedAt, seconds: () => (Date.now() - startedAt) / 1000 }; }

export interface ModelDraft { prompt: string; mode: VideoMode; params: Parameters; files: Attachment[]; referenceVoices: string[] }
export function emptyDraft(model: AIModel): ModelDraft {
  return { prompt: '', mode: 'text', params: normalizeParameters(model, {}, 'text'), files: [], referenceVoices: [] };
}
function markedText(text: string) {
  return text.split(/(<(?:AUDIO|IMAGE)_[0-9]+>)/g).map((part, index) => /^<(?:AUDIO|IMAGE)_/.test(part) ? <bdi dir="ltr" key={index}>{part}</bdi> : part);
}
function videoDuration(file: Blob): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), video = document.createElement('video');
    const cleanup = () => { clearTimeout(timer); URL.revokeObjectURL(url); video.removeAttribute('src'); video.load(); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Не удалось прочитать длительность видео.')); }, 10000);
    video.onloadedmetadata = () => { const { duration } = video; cleanup(); resolve(duration); };
    video.onerror = () => { cleanup(); reject(new Error('Файл видео не читается браузером.')); };
    video.preload = 'metadata'; video.src = url;
  });
}
const release = (turns: Turn[]) => turns.forEach(({ result }) => new Set([result?.content, ...(result?.urls ?? [])]).forEach(url => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); }));
const messageOf = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const inputFrom = ({ prompt, files, mode, parameters, referenceVoices }: TurnInput): TurnInput => ({ prompt, files, mode, parameters, referenceVoices });
const remembered = (turn: Turn) => Boolean(turn.result || (turn.status === 'stopped' && turn.text.trim()));

// Finished turns become the context of the next message. Failed ones are left out.
async function conversation(turns: Turn[], budget: number): Promise<HistoryTurn[]> {
  const history: HistoryTurn[] = [];
  for (const turn of turns.filter(remembered).slice(-MAX_HISTORY_TURNS / 2)) {
    const images = await Promise.all((turn.result?.blobs ?? []).map(async (blob, index) => ({ name: `created-${turn.id}-${index}`, mime: blob.type, url: await readDataUrl(blob) })));
    history.push({ role: 'user', text: turn.prompt, files: turn.files }, { role: 'assistant', text: turn.result?.content ?? turn.text, files: images });
  }
  // Older pictures are dropped first when the whole request would not fit.
  for (const item of [...history].reverse()) {
    item.files = item.files?.filter(file => (budget -= file.url.length * 3 / 4) >= 0);
  }
  return history;
}

export default function ModelChat({ model, active, draft, setDraft, sendMedia }: { model: AIModel; active: boolean; draft: ModelDraft; setDraft: (change: SetStateAction<ModelDraft>) => void; sendMedia: (id: string, mode: VideoMode, file: Attachment) => void }) {
  const { hasSession, setSettingsOpen, addLog, t, locale } = useAppContext();
  const kind = modelKind(model), chat = kind === 'chat', fullVideo = model.id === 'grok-imagine-video-1.5';
  const { prompt, mode, params, files, referenceVoices } = draft;
  const update = (change: Partial<ModelDraft>) => setDraft(current => ({ ...current, ...change }));
  const [turns, setTurns] = useState<Turn[]>([]);
  const [voices, setVoices] = useState(fallbackVoices);
  const [reading, setReading] = useState(false), [dragging, setDragging] = useState(false), [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState(''), [resumeId, setResumeId] = useState('');
  const fileInput = useRef<HTMLInputElement>(null), feed = useRef<HTMLDivElement>(null), stick = useRef(true);
  const controller = useRef<AbortController | null>(null), readVersion = useRef(0), nextId = useRef(1), mounted = useRef<Turn[]>([]);
  const busy = turns.some(turn => turn.status === 'running');
  const supportsVoices = kind === 'tts' || kind === 'realtime' || fullVideo;
  const attachments = kind !== 'tts';
  const fail = (message: string) => setError(localizeError(locale, message));

  useEffect(() => { mounted.current = turns; }, [turns]);
  useEffect(() => () => { controller.current?.abort(); release(mounted.current); }, []);
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  // Follows the end of the feed as text streams in and media loads, unless the user scrolled up.
  useEffect(() => {
    const box = feed.current;
    if (!active || !box?.firstElementChild) return;
    const observer = new ResizeObserver(() => { if (stick.current) box.scrollTop = box.scrollHeight; });
    observer.observe(box.firstElementChild); observer.observe(box);
    return () => observer.disconnect();
  }, [active]);
  useEffect(() => {
    if (!hasSession || !supportsVoices) return;
    const abort = new AbortController();
    fetch('/api/grok?action=voices', { headers: requestHeaders(), signal: abort.signal }).then(readApiResponse).then(data => {
      const ids = (data.voices as Record<string, unknown>[]).map(voice => String(voice.voice_id));
      if (ids.length) setVoices(ids);
    }).catch(reason => { if (!abort.signal.aborted) addLog('error', localizeError(locale, 'Не удалось обновить голоса; используется резервный список.'), messageOf(reason, '')); });
    return () => abort.abort();
  }, [hasSession, supportsVoices, addLog, locale]);

  const changeVoices = (next: string[], parameters = params) => { setDraft(current => ({ ...current, ...configureVideoVoices(model, { mode, parameters, files, referenceVoices }, next) })); setError(''); };
  const changeParam = (key: string, value: string | number | boolean) => {
    if (key === 'generate_audio' && !value) { changeVoices([], { ...params, generate_audio: false }); return; }
    setDraft(current => ({ ...current, params: normalizeParameters(model, { ...current.params, [key]: value }, current.mode) }));
  };
  const changeMode = (next: VideoMode) => {
    readVersion.current++; setReading(false); setError('');
    // Images survive a switch between the image modes.
    const keep = files.filter(file => file.mime.startsWith('image/')).slice(0, attachmentLimit(model, next));
    update({ mode: next, files: ['image', 'reference'].includes(next) ? keep.map(file => ({ ...file, role: next === 'reference' ? 'reference' : 'source', timestamp: undefined })) : [], referenceVoices: [], params: normalizeParameters(model, params, next) });
  };
  const addFiles = async (added: File[]) => {
    if (!added.length || !attachments) return;
    // Attaching an image to a text-to-video draft means animating it.
    const target: VideoMode = kind === 'video' && mode === 'text' ? added.length > 1 && fullVideo ? 'reference' : 'image' : mode;
    const existing = target === mode ? files : [];
    const version = ++readVersion.current;
    setReading(true); setError('');
    try {
      const limit = attachmentLimit(model, target);
      // Choosing another file for a one-file mode replaces the previous one.
      const kept = limit === 1 && added.length === 1 ? [] : existing;
      if (kept.length + added.length > limit) throw new Error(`Максимум вложений для этого режима: ${limit}.`);
      if (added.some(file => file.size > MAX_FILE_BYTES)) throw new Error('Размер файла превышает 25 МБ.');
      if (added.reduce((sum, file) => sum + file.size, 0) + kept.reduce((sum, file) => sum + file.url.length * 3 / 4, 0) > MAX_TOTAL_BYTES) throw new Error('Общий размер вложений превышает 50 МБ.');
      const next = await Promise.all(added.map(async file => {
        // Browsers do not assign MIME types to headerless audio files.
        const typed = file.type ? file : new Blob([file], { type: 'application/octet-stream' });
        const attachment: Attachment = { name: file.name, mime: typed.type, url: await readDataUrl(typed, file.name), role: target === 'reference' ? 'reference' : 'source' };
        validateAttachment(attachment, kind, target);
        if (kind === 'video' && ['edit', 'extend'].includes(target)) attachment.duration = await videoDuration(file);
        return attachment;
      }));
      if (version === readVersion.current) update({ mode: target, files: [...kept, ...next], params: normalizeParameters(model, params, target) });
    } catch (reason) { if (version === readVersion.current) fail(messageOf(reason, 'Ошибка чтения файла.')); }
    finally { if (version === readVersion.current) setReading(false); }
  };

  const patch = (id: number, change: Partial<Turn>) => setTurns(current => current.map(turn => turn.id === id ? { ...turn, ...change } : turn));
  const run = async (input: TurnInput, { resume, replace }: { resume?: string; replace?: number } = {}) => {
    if (controller.current) return;
    if (!hasSession) { setSettingsOpen(true); return; }
    const abort = controller.current = new AbortController();
    const earlier = turns.filter(turn => turn.id !== replace);
    let id = 0, streamed = '', thoughts = '', timer: ReturnType<typeof setTimeout> | undefined;
    const { startedAt, seconds } = stopwatch();
    try {
      const payload = { model: model.id, ...input, ...(chat ? { history: await conversation(earlier, MAX_TOTAL_BYTES - input.files.reduce((sum, file) => sum + file.url.length * 3 / 4, 0)), stream: true } : {}) };
      if (!resume) buildRequest(payload);
      setError(''); stick.current = true; id = nextId.current++;
      setTurns([...earlier, { ...input, id, status: 'running', startedAt, text: '', reasoning: '', requestId: resume }]);
      release(turns.filter(turn => turn.id === replace));
      if (chat && !replace) update({ prompt: '', files: [] });
      const progress = (_: string, value?: number) => { if (value !== undefined) patch(id, { progress: value }); };
      let output: GenerationResult;
      if (resume) output = await pollVideo(resume, abort.signal, progress);
      else {
        addLog('info', 'Input', { model: model.id, mode: input.mode, parameters: input.parameters, files: input.files.map(file => ({ name: file.name, role: file.role, timestamp: file.timestamp })), referenceVoices: input.referenceVoices });
        const response = await fetch('/api/grok', { method: 'POST', headers: requestHeaders(true), body: JSON.stringify(payload), signal: abort.signal });
        if (chat) output = await readChatStream(response, event => {
          if (event.type === 'tool') { patch(id, { tool: event.name }); return; }
          if (event.type === 'text') streamed += event.delta;
          else if (event.type === 'reasoning') thoughts += event.delta;
          else return;
          timer ??= setTimeout(() => { timer = undefined; patch(id, { text: streamed, reasoning: thoughts }); }, STREAM_REFRESH_MS);
        });
        else {
          const data = await readApiResponse(response);
          if (kind === 'realtime') output = await generateVoice(String(data.token), model.id, input.prompt, input.files, input.parameters, abort.signal);
          else if (typeof data.request_id === 'string') {
            patch(id, { requestId: data.request_id });
            addLog('info', 'Video', { request_id: data.request_id });
            output = await pollVideo(data.request_id, abort.signal, progress);
          } else if (data.result) output = data.result as unknown as GenerationResult;
          else throw new Error('Сервер не вернул результат генерации.');
        }
      }
      output = await localizeMedia(output, abort.signal);
      patch(id, { status: 'done', result: output, seconds: seconds() });
      addLog('success', 'Output', { type: output.type, count: output.urls?.length, metadata: output.type === 'text' ? undefined : output.metadata });
    } catch (reason) {
      const stopped = abort.signal.aborted;
      const message = stopped ? kind === 'video' ? 'Ожидание отменено. Принятое xAI задание видео продолжает выполняться.' : 'Остановлено.' : messageOf(reason, 'Ошибка генерации.');
      if (id) patch(id, { status: stopped ? 'stopped' : 'failed', error: message, text: streamed, reasoning: thoughts, seconds: seconds() });
      else if (!stopped) fail(message);
      addLog(stopped ? 'info' : 'error', stopped ? 'Stop' : 'Error', localizeError(locale, message));
    } finally { clearTimeout(timer); controller.current = null; }
  };
  const inputOf = (): TurnInput => ({ prompt, files, mode, parameters: normalizeParameters(model, params, mode), referenceVoices });
  const canSend = !reading && Boolean(prompt.trim() || files.length || referenceVoices.length);
  const send = () => { if (canSend && !busy) void run(inputOf()); };
  const retry = (turn: Turn) => void run(inputFrom(turn), { replace: chat || !turn.result ? turn.id : undefined });
  const clear = () => { release(turns); setTurns([]); setError(''); };
  const media = async (action: MediaAction, blob: Blob, duration?: number) => {
    try {
      const video = action.endsWith('video'), url = await readDataUrl(blob);
      const file: Attachment = { name: `grok.${video ? 'mp4' : blob.type.split('/')[1]}`, mime: blob.type, url, role: 'source', ...(video ? { duration: await videoDuration(blob).catch(() => duration) } : {}) };
      const [target, nextMode]: [string, VideoMode] = action === 'edit-image' ? ['grok-imagine-image-2.0', 'text'] : action === 'animate' ? ['grok-imagine-video-1.5', 'image'] : ['grok-imagine-video', action === 'edit-video' ? 'edit' : 'extend'];
      sendMedia(target, nextMode, file);
    } catch (reason) { fail(messageOf(reason, 'Ошибка чтения файла.')); }
  };

  const options = getOptions(model, params, mode), extra = options.filter(option => !isPrimary(option));
  const changed = extra.filter(option => (params[option.key] ?? option.default) !== option.default).length;
  const accept = kind === 'stt' ? 'audio/*,.mp4,.mkv,.avi,.mov,.webm,.pcm,.raw,.mulaw,.alaw' : kind === 'realtime' ? 'audio/*' : kind === 'video' && ['edit', 'extend'].includes(mode) ? 'video/mp4' : 'image/jpeg,image/png,image/webp';
  const cost = estimateCost(model, prompt, normalizeParameters(model, params, mode), files, mode, chat ? turns.filter(remembered).reduce((sum, turn) => sum + turn.prompt.length + (turn.result?.content ?? turn.text).length, 0) : 0);
  const unit = cost.unit === 'hour' ? `/${t('Hours')}` : cost.unit === 'min' ? `/${t('Minutes')}` : cost.unit === 's' ? `/${t('Seconds')}` : '';
  const costSummary = (cost.minUsd !== cost.maxUsd ? `${formatUsd(cost.minUsd)}–${formatUsd(cost.maxUsd)}` : `${cost.exact || cost.unit ? '' : '≥'}${formatUsd(cost.minUsd)}`) + unit;
  const lastResult = turns.at(-1)?.result, actual = lastResult ? extractActualUsd(lastResult.metadata) : null;
  const drop = (event: DragEvent) => { event.preventDefault(); setDragging(false); void addFiles(Array.from(event.dataTransfer.files)); };
  const paste = (event: ClipboardEvent) => { if (event.clipboardData.files.length && attachments) { event.preventDefault(); void addFiles(Array.from(event.clipboardData.files)); } };
  const note = 'text-xs text-gray-400';

  return <section aria-label={model.name} className="chat-workspace relative flex flex-col h-full bg-gray-950"
    onDragOver={event => { if (attachments && event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true); } }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }} onDrop={drop}>
    {dragging && <div className="absolute inset-2 z-20 rounded-xl border-2 border-dashed border-blue-600 bg-gray-900 opacity-95 flex items-center justify-center text-gray-100 pointer-events-none">{t('Drop files')}</div>}
    <div ref={feed} onScroll={event => { const box = event.currentTarget; stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80; }} className="turn-feed flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 lg:p-6">
      <div className="max-w-5xl mx-auto flex flex-col gap-6 min-h-full">
        {turns.length === 0 ? <div className="m-auto text-center flex flex-col items-center gap-3 max-w-md text-gray-300">
          <h2 className="text-lg font-semibold text-gray-100">{model.name}</h2><ModelSummary model={model} />
          <p className="text-sm text-gray-400">{t(chat ? 'Chat empty' : 'Empty result')}</p>
          {!hasSession && <><p className="text-sm">{t('Connect first')}</p><button type="button" onClick={() => setSettingsOpen(true)} className="bg-blue-600 hover:bg-blue-700 text-white rounded-lg px-4 py-2 text-sm">{t('Connect')}</button></>}
        </div> : <>
          <div className="flex justify-end -mb-3"><button type="button" disabled={busy} onClick={clear} className="text-xs flex items-center gap-1.5 text-gray-400 hover:text-gray-100 disabled:opacity-50"><MessageSquarePlus size={14} />{t(chat ? 'New chat' : 'Clear')}</button></div>
          {turns.map((turn, index) => <TurnView key={turn.id} turn={turn} chat={chat} last={index === turns.length - 1} busy={busy} onRetry={() => retry(turn)} onResume={() => void run(inputFrom(turn), { resume: turn.requestId, replace: turn.id })} onMedia={media} onError={setError} />)}
        </>}
      </div>
    </div>
    <div className="composer shrink-0 border-t border-gray-800 bg-gray-900">
      <div className="max-w-5xl mx-auto max-h-full flex flex-col">
        <div className="composer-fields min-h-0 overflow-y-auto flex flex-col gap-3 px-3 sm:px-4 pt-3">
          {kind !== 'stt' ? <textarea aria-label={t('Prompt')} dir={prompt ? 'auto' : undefined} rows={2} value={prompt} onPaste={paste} onChange={event => { update({ prompt: event.target.value }); setError(''); }} onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); send(); } }} placeholder={`${t(kind === 'tts' ? 'Speech text' : 'Prompt')}…`} className="prompt-field w-full bg-transparent text-white resize-none outline-none min-h-14 max-h-52 shrink-0" /> : <p className="text-sm text-gray-400">{t('STT help')}</p>}
          {files.length > 0 && <ul className="flex flex-wrap gap-2">{files.map((file, index) => <li key={`${file.name}-${index}`} className="flex items-center gap-2 bg-gray-800 rounded-lg p-1.5 text-xs max-w-full">
            <Thumbnail file={file} /><span className="truncate max-w-24 sm:max-w-32" title={file.name}>{file.name}</span>
            {kind === 'video' && mode === 'reference' && <>
              <select aria-label={`${t('Reference')} ${file.name}`} className={`${fieldClass} max-w-32`} value={file.role} onChange={event => update({ files: files.map((item, i) => i === index ? { ...item, role: event.target.value as Attachment['role'], timestamp: event.target.value === 'keyframe' ? 1 : undefined } : item) })}>{Object.entries(roleLabels).filter(([role]) => fullVideo || role === 'reference').map(([role, label]) => <option key={role} value={role}>{t(label)}</option>)}</select>
              {file.role === 'keyframe' && <label className="flex items-center gap-1"><input aria-label={`${t('Keyframe')} ${file.name}`} type="number" min={1 / 3} max={Number(params.duration) - 1 / 3} step="any" className={`${fieldClass} max-w-20`} value={file.timestamp ?? 1} onChange={event => update({ files: files.map((item, i) => i === index ? { ...item, timestamp: Number(event.target.value) } : item) })} />{t('Seconds')}</label>}
            </>}
            {file.duration !== undefined && <span>{file.duration.toFixed(1)} {t('Seconds')}</span>}
            <button type="button" aria-label={`${t('Remove')} ${file.name}`} title={t('Remove')} onClick={() => update({ files: files.filter((_, i) => i !== index) })} className="p-1.5 text-red-400 shrink-0"><X size={16} /></button>
          </li>)}</ul>}
          {reading && <p role="status" className="text-gray-400 text-sm">{t('Reading')}</p>}
          <OptionFields model={model} options={options.filter(isPrimary)} params={params} voices={voices} onChange={changeParam}
            before={kind === 'video' && <label className={`flex flex-col justify-end gap-1 col-span-2 sm:col-span-1 ${note}`}>{t('Video mode')}<select className={fieldClass} value={mode} onChange={event => changeMode(event.target.value as VideoMode)}>{videoModes(model).map(value => <option key={value} value={value}>{value === 'reference' && model.id === 'grok-imagine-video' ? t('Image references') : t(modeLabels[value])}</option>)}</select></label>}
            after={fullVideo && <>
              {(referenceVoices.length ? referenceVoices : ['']).map((voice, index) => <div key={index} className={`flex flex-col justify-end gap-1 ${note}`}><span>{t('Video voice')}{voice && <bdi dir="ltr">{` <AUDIO_${index}>`}</bdi>}</span><div className="flex items-center"><select aria-label={`${t('Video voice')} ${index + 1}`} disabled={params.generate_audio === false} className={fieldClass} value={voice} onChange={event => changeVoices(event.target.value ? referenceVoices.length ? referenceVoices.map((item, i) => i === index ? event.target.value : item) : [event.target.value] : referenceVoices.filter((_, i) => i !== index))}>
                <option value="">{t('Automatic')}</option>{Array.from(new Set([...voices, ...(voice ? [voice] : [])])).map(item => <option key={item} value={item}>{item}</option>)}
              </select>{voice && <button type="button" aria-label={`${t('Remove')} ${voice}`} title={t('Remove')} className="p-1.5 text-red-400" onClick={() => changeVoices(referenceVoices.filter((_, i) => i !== index))}><X size={16} /></button>}</div></div>)}
              {referenceVoices.length > 0 && referenceVoices.length < 3 && <button type="button" className="text-blue-400 text-sm self-end py-1.5 text-left" onClick={() => changeVoices([...referenceVoices, voices.includes('eve') ? 'eve' : voices[0]])}>+ {t('Add voice')}</button>}
            </>} />
          {fullVideo && (referenceVoices.length > 0 || params.generate_audio === false) && <p className={note}>{markedText(t(params.generate_audio === false ? 'Enable sound' : 'Voice help'))}</p>}
          {kind === 'video' && mode === 'reference' && <p className={note}>{t('Limits')}: {t('Reference')} ≤{fullVideo ? 14 : 7}{fullVideo && `; ${t('Keyframe')} ≤4; ${t('Voice')} ≤3`}; ≤720p. {t('Prompt')}: <bdi dir="ltr">&lt;IMAGE_0&gt;, &lt;IMAGE_1&gt;…</bdi>{fullVideo && markedText(` ${t('First frame')}: <IMAGE_0>; ${t('Image references')}: <IMAGE_1>…`)}</p>}
          {kind === 'video' && ['edit', 'extend'].includes(mode) && <p className={note}>MP4: {mode === 'edit' ? '≤8.7' : '2–15'} {t('Seconds')}. {t('Resolution')}: ≤720p.</p>}
          {model.id === 'grok-imagine-video-1.5-lite' && params.resolution === '1080p' && <p className={note}>{t('Upscaled')}</p>}
          {kind === 'tts' && !['mp3', 'wav'].includes(String(params.codec)) && <p className="text-amber-400 text-xs">{t('RAW help')}</p>}
          {advanced && <div id={`advanced-${model.id}`} className="flex flex-col gap-3 p-3 bg-gray-800/50 rounded-lg">
            <OptionFields model={model} options={extra} params={params} voices={voices} onChange={changeParam} />
            {kind === 'video' && <div className="flex items-center gap-2"><input aria-label="request_id" dir="ltr" className={fieldClass} value={resumeId} onChange={event => setResumeId(event.target.value)} placeholder="request_id" /><button type="button" disabled={!resumeId.trim() || busy} onClick={() => void run({ prompt: resumeId.trim(), files: [], mode, parameters: {}, referenceVoices: [] }, { resume: resumeId.trim() })} className="text-sm text-blue-400 disabled:opacity-50 shrink-0">{t('Check video')}</button></div>}
            {attachments && <p className={note}>{t('Attachments')}: {attachmentLimit(model, mode) || 1}, 25 MiB / 50 MiB</p>}
            <button type="button" className="self-start text-xs text-blue-400" onClick={() => { changeVoices([]); setDraft(current => ({ ...current, params: normalizeParameters(model, {}, current.mode) })); }}>{t('Reset settings')}</button>
          </div>}
        </div>
        {error && <p role="alert" className="text-sm text-red-400 break-words px-3 sm:px-4 pt-3 shrink-0">{error}</p>}
        <div className="flex items-center gap-2 px-3 sm:px-4 py-3 shrink-0">
          {attachments && <><input ref={fileInput} type="file" className="hidden" accept={accept} multiple={chat || kind === 'image' || (kind === 'video' && (mode === 'reference' || (mode === 'text' && fullVideo)))} onChange={event => { const chosen = Array.from(event.target.files ?? []); event.target.value = ''; void addFiles(chosen); }} />
            <button type="button" title={t('Attach')} aria-label={t('Attach')} onClick={() => fileInput.current?.click()} className="flex items-center gap-2 p-2.5 sm:px-3 sm:py-2 bg-gray-800 hover:bg-gray-700 rounded-lg text-gray-200 text-sm"><Paperclip size={18} /><span className="hidden lg:inline">{t('Attach')}</span></button></>}
          {(extra.length > 0 || kind === 'video') && <button type="button" aria-expanded={advanced} aria-controls={`advanced-${model.id}`} title={t('Advanced settings')} onClick={() => setAdvanced(!advanced)} className="flex items-center gap-1.5 px-2.5 py-2 bg-gray-800 hover:bg-gray-700 rounded-lg text-gray-200 text-xs sm:text-sm min-w-0"><SlidersHorizontal size={18} className="shrink-0" aria-hidden="true" /><span className="sr-only sm:not-sr-only sm:truncate">{t('Advanced settings')}</span>{changed > 0 && <span className="bg-blue-600 text-white rounded-full px-1.5 text-xs">{changed}</span>}{advanced ? <ChevronDown size={16} className="shrink-0" /> : <ChevronUp size={16} className="shrink-0" />}</button>}
          <div className="ms-auto hidden md:flex flex-col items-end text-xs text-gray-400"><span>{t(cost.exact ? 'Final cost' : 'Estimated cost')}: <strong className="text-gray-200 font-medium" dir="ltr">{costSummary}</strong></span>{actual !== null && <span className="text-green-500" dir="ltr">API: {formatUsd(actual)}</span>}</div>
          {busy ? <button type="button" onClick={() => controller.current?.abort()} className="ms-auto md:ms-0 flex items-center gap-2 border border-red-400 text-red-400 px-4 py-2 rounded-lg shrink-0 text-sm sm:text-base"><Square size={16} />{t(kind === 'video' ? 'Cancel waiting' : 'Stop')}</button>
            : <button type="button" onClick={send} disabled={!canSend} title="Ctrl/⌘ + Enter" className="ms-auto md:ms-0 flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white px-3 sm:px-5 py-2 rounded-lg shrink-0 text-sm sm:text-base"><Send size={16} /><span>{t('Generate')}</span><span className="text-xs opacity-90" dir="ltr">· {costSummary}</span></button>}
        </div>
      </div>
    </div>
  </section>;
}
