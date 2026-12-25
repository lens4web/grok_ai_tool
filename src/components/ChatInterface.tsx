"use client";
import { useCallback, useState, type SetStateAction } from 'react';
import { useAppContext } from './AppContext';
import ModelChat, { emptyDraft, type ModelDraft } from './ModelChat';
import { xaiModels } from '@/lib/models';
import { normalizeParameters, type Attachment, type VideoMode } from '@/lib/options';

// Opened models stay mounted, so switching never interrupts a paid generation or loses its result.
// Drafts and results stay in this page's memory, never in persistent browser storage.
export default function ChatInterface() {
  const { selectedModel, setSelectedModel } = useAppContext();
  const [opened, setOpened] = useState<string[]>([selectedModel.id]);
  const [drafts, setDrafts] = useState<Record<string, ModelDraft>>({});
  if (!opened.includes(selectedModel.id)) setOpened([...opened, selectedModel.id]);

  const changeDraft = useCallback((id: string, change: SetStateAction<ModelDraft>) => setDrafts(current => {
    const previous = current[id] ?? emptyDraft(xaiModels.find(item => item.id === id)!);
    return { ...current, [id]: typeof change === 'function' ? change(previous) : change };
  }), []);
  // Continues with a finished image or video in another model.
  const sendMedia = (id: string, mode: VideoMode, file: Attachment) => {
    const target = xaiModels.find(item => item.id === id);
    if (!target) return;
    changeDraft(id, draft => ({ ...draft, mode, files: [file], referenceVoices: [], params: normalizeParameters(target, draft.params, mode) }));
    setSelectedModel(target);
  };
  return <>{xaiModels.filter(model => opened.includes(model.id)).map(model => <div key={model.id} className={model.id === selectedModel.id ? 'h-full' : 'hidden'}>
    <ModelChat model={model} active={model.id === selectedModel.id} draft={drafts[model.id] ?? emptyDraft(model)} setDraft={change => changeDraft(model.id, change)} sendMedia={sendMedia} />
  </div>)}</>;
}
