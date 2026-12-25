"use client";
import { memo, useRef, useState, type ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import { useAppContext } from './AppContext';

function CodeBlock({ children }: ComponentProps<'pre'>) {
  const { t } = useAppContext();
  const block = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(block.current?.textContent ?? ''); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* The text can still be selected. */ }
  };
  return <div className="relative group" dir="ltr">
    <pre ref={block} className="overflow-x-auto pe-12">{children}</pre>
    <button type="button" onClick={copy} aria-label={t(copied ? 'Copied' : 'Copy')} title={t(copied ? 'Copied' : 'Copy')} className="absolute top-2 end-2 p-1.5 rounded bg-gray-900 border border-gray-700 text-gray-300">{copied ? <Check size={14} /> : <Copy size={14} />}</button>
  </div>;
}

// Memoized: typing in the composer must not re-render long answers.
export default memo(function Markdown({ text }: { text: string }) {
  return <div className="prose max-w-none break-words" dir="auto"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]} components={{
    a: ({ children, href }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
    img: ({ alt }) => <span>{alt}</span>,
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
  }}>{text}</ReactMarkdown></div>;
});
