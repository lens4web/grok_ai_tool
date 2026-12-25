"use client";
import { useAppContext } from './AppContext';

export default function SiteFooter() {
  const { t } = useAppContext();
  return <footer className="flex items-center gap-x-4 text-xs text-gray-400 shrink-0">
    <span className="hidden sm:inline">{t('Author')}: <a href="https://lens4web.com/" target="_blank" rel="noopener noreferrer" className="text-blue-400 underline"><bdi>lens4web</bdi></a></span>
    <a href="https://lens4web.com/" target="_blank" rel="noopener noreferrer" className="text-blue-400 underline">{t('Feedback')}</a>
  </footer>;
}
