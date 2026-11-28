import React from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

export default function UpdatePrompt() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisterError(error) {
      console.error('SW registration failed:', error);
    },
  });

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 md:bottom-5 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-3 px-4 py-2.5 rounded-xl bg-shaolin-black/95 border border-shaolin-gold/60 text-white shadow-xl shadow-black/60 backdrop-blur-sm max-w-[calc(100vw-2rem)]"
    >
      <span className="text-sm font-medium whitespace-nowrap">
        New version available
      </span>
      <span className="text-shaolin-gold/60 select-none" aria-hidden="true">
        —
      </span>
      <button
        type="button"
        onClick={() => updateServiceWorker(true)}
        className="px-3 py-1 rounded-lg bg-shaolin-gold text-shaolin-black text-xs font-bold uppercase tracking-wide hover:bg-yellow-500 active:scale-95 transition cursor-pointer shrink-0"
      >
        Reload
      </button>
      <button
        type="button"
        onClick={() => setNeedRefresh(false)}
        aria-label="Dismiss update notification"
        className="ml-1 text-gray-400 hover:text-white text-sm leading-none px-1 cursor-pointer"
      >
        ✕
      </button>
    </div>
  );
}
