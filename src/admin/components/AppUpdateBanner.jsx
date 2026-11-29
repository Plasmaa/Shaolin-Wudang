import React from 'react';
import { useT } from '../i18n/index.jsx';
import { useApkUpdate } from '../appUpdate.js';

export default function AppUpdateBanner() {
  const t = useT();
  const { available, latest, dismiss } = useApkUpdate();

  if (!available || !latest) return null;

  return (
    <div
      role="region"
      aria-label={t('appUpdate.title')}
      className="mb-5 rounded-xl bg-shaolin-dark border border-shaolin-gold/45 p-4 shadow-lg"
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-shaolin-gold/15 border border-shaolin-gold/30 text-shaolin-gold flex items-center justify-center shrink-0 mt-0.5">
          <i className="fa-solid fa-mobile-screen-button text-base" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm sm:text-base font-semibold text-shaolin-gold">
                {t('appUpdate.title')}
              </h2>
              <p className="text-xs text-gray-300 mt-0.5">
                {t('appUpdate.subtitle', { version: latest.versionName })}
              </p>
            </div>
            <button
              type="button"
              onClick={dismiss}
              aria-label={t('appUpdate.dismiss')}
              className="text-gray-400 hover:text-white text-sm leading-none p-1.5 -mr-1 -mt-1 rounded-lg hover:bg-white/5 cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
          <p className="text-xs text-gray-400 mt-2">{t('appUpdate.hint')}</p>
          <div className="mt-3">
            <a
              href={latest.url}
              className="inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm bg-shaolin-gold text-shaolin-black hover:bg-yellow-500 font-semibold border border-shaolin-gold transition-colors"
            >
              <i className="fa-solid fa-download" />
              <span>{t('appUpdate.download')}</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
