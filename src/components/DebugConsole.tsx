"use client";
import { useState, type ReactNode } from 'react';
import { Terminal, Trash2, ChevronUp, ChevronDown } from 'lucide-react';
import { useAppContext } from './AppContext';
import clsx from 'clsx';

// The bottom bar: the debug log toggle and, beside it, the footer links passed as children.
export default function DebugConsole({ children }: { children: ReactNode }) {
  const { logs, clearLogs, t, locale } = useAppContext();
  const [isOpen, setIsOpen] = useState(false);
  return <div className="shrink-0 bg-gray-900 border-t border-gray-800">
    <div className="flex items-center justify-between gap-3 px-3 sm:px-4 min-h-10">
      <div className="flex items-center gap-2 min-w-0">
        <button type="button" aria-expanded={isOpen} aria-controls="debug-log" onClick={() => setIsOpen(!isOpen)} className="flex items-center gap-2 py-2 text-xs text-gray-400 hover:text-gray-100 min-w-0">
          <Terminal size={16} className="shrink-0" /><span className="truncate">{t('Debug')}</span><span className="bg-gray-800 px-2 py-0.5 rounded-full">{logs.length}</span>{isOpen ? <ChevronDown size={16} className="shrink-0" /> : <ChevronUp size={16} className="shrink-0" />}
        </button>
        {isOpen && <button type="button" onClick={clearLogs} className="text-gray-400 hover:text-red-400 p-1.5" title={t('Clear')} aria-label={t('Clear')}><Trash2 size={16} /></button>}
      </div>
      {children}
    </div>
    {isOpen && <div id="debug-log" className="h-56 max-h-[40dvh] overflow-auto p-4 bg-black font-mono text-xs text-gray-300 border-t border-gray-800">
      {logs.length === 0 ? <p className="text-gray-600 italic">{t('Empty result')}</p> : logs.map((log, index) => <div key={index} className="mb-2 border-b border-gray-800 pb-2">
        <div className="flex items-start gap-2">
          <span className="text-gray-500 whitespace-nowrap">[{new Date(log.timestamp).toLocaleTimeString(locale)}]</span>
          <span className={clsx('font-bold', log.type === 'error' ? 'text-red-500' : log.type === 'success' ? 'text-green-500' : 'text-blue-400')}>[{log.type.toUpperCase()}]</span>
          <span className="text-gray-100">{t(log.message)}</span>
        </div>
        {log.details !== undefined && <pre className="mt-1 bg-gray-900 p-2 rounded text-gray-400 overflow-x-auto">{JSON.stringify(log.details, null, 2)}</pre>}
      </div>)}
    </div>}
  </div>;
}
