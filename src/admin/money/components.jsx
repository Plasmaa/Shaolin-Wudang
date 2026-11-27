import React, { useCallback, useEffect, useState } from 'react';
import { Button, Card, Spinner } from '../components/ui.jsx';
import { useT } from '../i18n/index.jsx';

export function QueryLoading() {
  const t = useT();
  return (
    <div className="flex flex-col items-center justify-center py-12 gap-3 text-gray-400">
      <Spinner size="lg" />
      <span className="text-sm">{t('common.loading')}</span>
    </div>
  );
}

export function QueryError({ error, onRetry }) {
  const t = useT();
  return (
    <Card className="border-red-500/30 bg-red-500/5 text-center py-8">
      <div className="w-11 h-11 mx-auto mb-3 rounded-full bg-red-500/15 text-red-400 flex items-center justify-center">
        <i className="fa-solid fa-triangle-exclamation" />
      </div>
      <p className="text-sm text-red-300 mb-3">
        {error?.message && error.message !== 'Request failed' ? t('common.error') : t('common.error')}
      </p>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          <i className="fa-solid fa-rotate-right" />
          {t('money.retry')}
        </Button>
      )}
    </Card>
  );
}

export function AlertError({ message }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2.5 flex items-start gap-2"
    >
      <i className="fa-solid fa-circle-exclamation mt-0.5 shrink-0 text-red-400" />
      <span>{message}</span>
    </div>
  );
}

export function Toast({ toast, onDismiss }) {
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => onDismiss?.(), 3500);
    return () => clearTimeout(id);
  }, [toast, onDismiss]);

  if (!toast) return null;
  const isErr = toast.tone === 'error';

  return (
    <div className="fixed top-4 right-4 left-4 sm:left-auto sm:max-w-sm z-50 pointer-events-none">
      <div
        role="status"
        className={`pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-xl border shadow-xl text-sm font-medium ${
          isErr
            ? 'bg-red-950/95 border-red-500/40 text-red-200'
            : 'bg-shaolin-dark/95 border-shaolin-gold/40 text-white'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <i
            className={`fa-solid ${
              isErr ? 'fa-circle-exclamation text-red-400' : 'fa-circle-check text-emerald-400'
            } shrink-0`}
          />
          <span className="truncate">{toast.message}</span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Close"
          className="min-h-8 min-w-8 inline-flex items-center justify-center rounded-lg text-gray-400 hover:text-white cursor-pointer shrink-0"
        >
          <i className="fa-solid fa-xmark" />
        </button>
      </div>
    </div>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast() {
  const [toast, setToast] = useState(null);
  const showToast = useCallback((message, tone = 'success') => {
    setToast({ id: Date.now(), message, tone });
  }, []);
  const clearToast = useCallback(() => setToast(null), []);
  return { toast, showToast, clearToast };
}
