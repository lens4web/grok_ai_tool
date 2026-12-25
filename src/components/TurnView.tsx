"use client";
import { useEffect, useState } from 'react';
import { AudioLines, Clapperboard, Copy, Download, ExternalLink, Film, Loader2, Pencil, RefreshCw } from 'lucide-react';
import { useAppContext } from './AppContext';
import ConsoleHint from './ConsoleHint';
import Markdown from './Markdown';
import { extractActualUsd, formatUsd } from '@/lib/pricing';
import { object, type GenerationResult } from '@/lib/responses';
import { localizeError } from '@/lib/errors';
import type { Attachment, Parameters, VideoMode } from '@/lib/options';

export interface TurnInput { prompt: string; files: Attachment[]; mode: VideoMode; parameters: Parameters; referenceVoices: string[] }
export interface Turn extends TurnInput {
  id: number; status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: number; seconds?: number;
  text: string; reasoning: string; tool?: string; progress?: number; requestId?: string;
  result?: GenerationResult; error?: string;
}
export type MediaAction = 'edit-image' | 'animate' | 'edit-video' | 'extend-video';

const extensions: Record<string, string> = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/pcm': 'pcm', 'audio/basic': 'mulaw', 'audio/alaw': 'alaw' };
const toolLabels: Record<string, string> = { web_search_call: 'Web search', x_search_call: 'X search', code_interpreter_call: 'Code execution', image_generation_call: 'Image tool' };
const actionClass = 'text-xs flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-gray-700 text-gray-200 hover:border-blue-600';

function save(url: string, extension: string) {
  const link = document.createElement('a');
  link.href = url; link.download = `grok_${Date.now()}.${extension}`; link.click();
}
function Elapsed({ since }: { since: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => { const timer = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 1000); return () => clearInterval(timer); }, [since]);
  return <span className="tabular-nums" dir="ltr">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>;
}
export function Thumbnail({ file }: { file: Attachment }) {
  return file.mime.startsWith('image/') ? <img src={file.url} alt="" className="h-10 w-10 rounded object-cover shrink-0" /> : <span className="h-10 w-10 rounded bg-gray-700 text-white flex items-center justify-center shrink-0">{file.mime.startsWith('video/') ? <Film size={18} /> : <AudioLines size={18} />}</span>;
}

export default function TurnView({ turn, chat, last, busy, onRetry, onResume, onMedia, onError }: { turn: Turn; chat: boolean; last: boolean; busy: boolean; onRetry: () => void; onResume: () => void; onMedia: (action: MediaAction, blob: Blob, duration?: number) => void; onError: (message: string) => void }) {
  const { t, locale, hasSession, setSettingsOpen } = useAppContext();
  const { result } = turn;
  const text = result?.type === 'text' ? result.content : turn.text;
  const reasoning = result?.reasoning ?? turn.reasoning;
  const metadata = object(result?.metadata), duration = typeof metadata.duration === 'number' ? metadata.duration : undefined;
  const cost = result ? extractActualUsd(result.metadata) : null;
  const images = result?.type === 'image' || result?.type === 'text' ? result.urls ?? (result.type === 'image' ? [result.content] : []) : [];
  const running = turn.status === 'running';
  const mediaFailure = () => onError(t('Media playback error'));
  const copy = async () => {
    try { await navigator.clipboard.writeText(result?.type === 'text' || !result ? text : result.sourceUrl ?? ''); }
    catch { onError(localizeError(locale, 'Браузер не разрешил доступ к буферу обмена.')); }
  };
  const download = () => {
    if (!result) return;
    if (result.type === 'text') {
      const url = URL.createObjectURL(new Blob([result.content], { type: 'text/markdown;charset=utf-8' }));
      save(url, turn.parameters.response_format === 'json_object' || turn.parameters.response_format === 'json_schema' ? 'json' : 'md');
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } else save(result.content, extensions[result.mime ?? result.blobs?.[0]?.type ?? ''] ?? 'bin');
  };
  const playable = ['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/mp3'].includes(result?.mime ?? '');
  return <article className="flex flex-col gap-3">
    {(turn.prompt || turn.files.length > 0) && <div className={`rounded-xl border border-gray-800 bg-gray-800 px-3 py-2 text-sm text-gray-100 max-w-[90%] ${chat ? 'self-end' : 'self-start'}`}>
      {turn.files.length > 0 && <div className="flex flex-wrap gap-2 mb-1">{turn.files.map((file, index) => <Thumbnail key={index} file={file} />)}</div>}
      {turn.prompt && <p dir="auto" className="whitespace-pre-wrap break-words max-h-60 overflow-y-auto">{turn.prompt}</p>}
    </div>}
    <div className="rounded-xl border border-gray-800 bg-gray-900 p-3 sm:p-4 text-gray-200 flex flex-col gap-3 min-w-0">
      {running && <div className="flex flex-col gap-2 text-sm text-blue-400">
        <div role="status" className="flex items-center gap-2"><Loader2 className="animate-spin shrink-0" size={18} /><span>{turn.tool && toolLabels[turn.tool] ? `${t(toolLabels[turn.tool])}…` : t('Waiting')}</span></div>
        <div className="flex items-center gap-3 text-xs text-gray-400"><Elapsed since={turn.startedAt} />{turn.progress !== undefined && <><progress max={100} value={turn.progress} aria-label={t('Waiting')} className="h-1.5 flex-1 max-w-xs accent-blue-500" /><span dir="ltr">{turn.progress}%</span></>}</div>
      </div>}
      {reasoning && <details open={running && !text ? true : undefined} className="text-xs text-gray-400"><summary className="cursor-pointer">{t('Reasoning summary')}</summary><p dir="auto" className="mt-2 whitespace-pre-wrap break-words max-h-60 overflow-y-auto">{reasoning}</p></details>}
      {text && (!result || result.type === 'text') && <Markdown text={text} />}
      {images.length > 0 && <div className={`grid gap-4 ${images.length > 1 ? 'grid-cols-1 xl:grid-cols-2' : ''}`}>{images.map((url, index) => {
        const blob = result?.blobs?.[index];
        return <figure key={url} className="flex flex-col gap-2 items-start">
          <img src={url} onError={mediaFailure} alt={`${t('Image')} ${index + 1}`} className="max-w-full max-h-[70vh] rounded" />
          <figcaption className="flex flex-wrap gap-2">
            <button type="button" className={actionClass} onClick={() => save(url, extensions[blob?.type ?? ''] ?? 'jpg')}><Download size={14} />{t('Download')}</button>
            {blob && <button type="button" className={actionClass} onClick={() => onMedia('edit-image', blob)}><Pencil size={14} />{t('Edit image')}</button>}
            {blob && <button type="button" className={actionClass} onClick={() => onMedia('animate', blob)}><Clapperboard size={14} />{t('Animate image')}</button>}
            <a href={url} target="_blank" rel="noreferrer" className={actionClass}><ExternalLink size={14} />{t('Open')}</a>
          </figcaption>
        </figure>;
      })}</div>}
      {result?.type === 'video' && <video src={result.content} onError={mediaFailure} controls playsInline className="max-w-full max-h-[65vh] rounded self-start" />}
      {result?.type === 'audio' && (playable ? <audio src={result.content} onError={mediaFailure} controls className="w-full" /> : <p className="text-sm text-gray-400">{t('RAW help')}</p>)}
      {typeof metadata.transcript === 'string' && metadata.transcript && <p dir="auto" className="whitespace-pre-wrap">{metadata.transcript}</p>}
      {metadata.status === 'incomplete' && <p className="text-sm text-amber-400">{t('Truncated')}</p>}
      {turn.error && <div role="alert" className={`text-sm ${turn.status === 'stopped' ? 'text-gray-400' : 'text-red-400'}`}><p className="whitespace-pre-wrap break-words">{localizeError(locale, turn.error)}</p>{turn.status === 'failed' && <div className="mt-2 text-xs text-gray-400"><ConsoleHint /></div>}</div>}
      {!running && <div className="flex flex-wrap items-center gap-2">
        {(result ? result.type === 'text' || result.sourceUrl : text) && <button type="button" onClick={copy} className={actionClass}><Copy size={14} />{t('Copy')}</button>}
        {result && result.type !== 'image' && (result.type !== 'text' || result.content) && <button type="button" onClick={download} className={actionClass}><Download size={14} />{t('Download')}</button>}
        {result && ['video', 'audio'].includes(result.type) && <a href={result.content} target="_blank" rel="noreferrer" className={actionClass}><ExternalLink size={14} />{t('Open')}</a>}
        {result?.type === 'video' && result.blobs?.[0] && (duration === undefined || duration <= 8.7) && <button type="button" onClick={() => onMedia('edit-video', result.blobs![0], duration)} className={actionClass}><Pencil size={14} />{t('Edit video')}</button>}
        {result?.type === 'video' && result.blobs?.[0] && (duration === undefined || duration >= 2 && duration <= 15) && <button type="button" onClick={() => onMedia('extend-video', result.blobs![0], duration)} className={actionClass}><Clapperboard size={14} />{t('Extend video')}</button>}
        {turn.requestId && !result && <button type="button" disabled={busy} onClick={onResume} className={actionClass}><RefreshCw size={14} />{t('Check video')}</button>}
        {!hasSession && turn.status === 'failed' && <button type="button" onClick={() => setSettingsOpen(true)} className={actionClass}>{t('Connect')}</button>}
        {last && <button type="button" disabled={busy} onClick={onRetry} className={actionClass}><RefreshCw size={14} />{t('Retry')}</button>}
        <span className="ms-auto text-xs text-gray-400 flex gap-3" dir="ltr">{turn.seconds !== undefined && <span>{turn.seconds.toFixed(1)} {t('Seconds')}</span>}{cost !== null && <span className="text-green-500 font-medium" title={t('Final cost')}>{formatUsd(cost)}</span>}</span>
      </div>}
      {result?.metadata !== undefined && <details className="text-xs text-gray-400"><summary className="cursor-pointer">{t('Metadata')}</summary><pre dir="ltr" className="overflow-x-auto whitespace-pre-wrap max-h-80 overflow-y-auto mt-2">{JSON.stringify(result.metadata, null, 2)}</pre></details>}
    </div>
  </article>;
}
