"use client";
import { useState, type ReactNode } from 'react';
import { useAppContext } from './AppContext';
import { optionLabels, optionValue } from '@/lib/i18n';
import { modelKind, MULTI_AGENT_MODEL, type AIModel } from '@/lib/models';
import type { Option, Parameters } from '@/lib/options';

export const fieldClass = 'bg-gray-950 border border-gray-700 rounded px-2 py-1.5 text-white text-sm w-full';
// Options people change often stay visible; the rest open under "Advanced settings".
const primaryKeys = new Set(['reasoning_effort', 'web_search', 'x_search', 'code_execution', 'image_generation', 'resolution', 'aspect_ratio', 'quality', 'n', 'duration', 'generate_audio', 'voice_id', 'voice', 'language', 'speed', 'diarize', 'format']);
export const isPrimary = (option: Option) => primaryKeys.has(option.key);

type Value = string | number | boolean;
function NumberField({ option, value, onChange }: { option: Option; value: number; onChange: (value: number) => void }) {
  // Keep unfinished input such as "1" on the way to "15" and apply the limits when the field is left.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    onChange(draft === '' || !Number.isFinite(Number(draft)) ? Number(option.default) : Math.max(option.min!, Math.min(option.max!, Number(draft))));
    setDraft(null);
  };
  return <input className={fieldClass} type="number" inputMode={option.step === 1 ? 'numeric' : 'decimal'} value={draft ?? value} min={option.min} max={option.max} step={option.step} onBlur={commit} onChange={event => {
    const text = event.target.value, next = Number(text);
    setDraft(text);
    if (text !== '' && next >= option.min! && next <= option.max!) onChange(next);
  }} />;
}

export default function OptionFields({ model, options, params, voices, onChange, before, after }: { model: AIModel; options: Option[]; params: Parameters; voices: string[]; onChange: (key: string, value: Value) => void; before?: ReactNode; after?: ReactNode }) {
  const { t, locale } = useAppContext();
  const kind = modelKind(model);
  const label = (option: Option) => {
    if (option.key === 'reasoning_effort' && model.id === MULTI_AGENT_MODEL) return t('Agents');
    if (option.key === 'language' && kind === 'stt') return t('Transcription language');
    const suffix: Record<string, string> = { custom_voice_id: ' voice_id', duration: ` (${t('Seconds')})`, sample_rate: ' (Hz)', bit_rate: ' (MP3)', audio_format: ' (RAW)' };
    return t(optionLabels[option.key]) + (suffix[option.key] ?? '');
  };
  const choice = (option: Option, value: string | number) => {
    if (option.key === 'reasoning_effort' && model.id === MULTI_AGENT_MODEL) return value === 'low' ? '4' : '16';
    if (option.key === 'redact') return value === '' ? t('None') : value === 'all' ? 'PII + PCI + PHI' : String(value).toUpperCase();
    if (option.key === 'language' && value !== '' && value !== 'auto') return new Intl.DisplayNames([locale], { type: 'language' }).of(String(value)) ?? String(value);
    return optionValue(locale, value);
  };
  const fields = options.filter(option => option.type !== 'boolean'), flags = options.filter(option => option.type === 'boolean');
  return <>
    {(fields.length > 0 || before || after) && <div className="option-grid grid gap-2">{before}{fields.map(option => {
      const value = params[option.key] ?? option.default;
      const values = ['voice', 'voice_id'].includes(option.key) ? Array.from(new Set([...voices, String(value)])) : option.values;
      return <label key={option.key} className={`flex flex-col justify-end gap-1 text-xs text-gray-400 ${option.type === 'text' ? 'col-span-full sm:col-span-2' : ''}`}>
        {label(option)}
        {option.type === 'select' ? <select className={fieldClass} value={String(value)} onChange={event => onChange(option.key, typeof option.default === 'number' ? Number(event.target.value) : event.target.value)}>{values?.map(item => <option key={String(item)} value={item}>{choice(option, item)}</option>)}</select>
          : option.type === 'number' ? <NumberField option={option} value={Number(value)} onChange={next => onChange(option.key, next)} />
          : <textarea dir={['custom_voice_id', 'replace', 'json_schema'].includes(option.key) ? 'ltr' : 'auto'} className={fieldClass} rows={option.key === 'custom_voice_id' ? 1 : 2} value={String(value)} onChange={event => onChange(option.key, event.target.value)} />}
      </label>;
    })}{after}</div>}
    {flags.length > 0 && <div className="flex flex-wrap gap-2">{flags.map(option => {
      const checked = Boolean(params[option.key] ?? option.default);
      return <label key={option.key} className={`flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-full border cursor-pointer ${checked ? 'border-blue-600 bg-blue-500/10 text-gray-100' : 'border-gray-700 text-gray-300'}`}><input className="h-4 w-4 accent-blue-500" type="checkbox" checked={checked} onChange={event => onChange(option.key, event.target.checked)} />{label(option)}</label>;
    })}</div>}
  </>;
}
