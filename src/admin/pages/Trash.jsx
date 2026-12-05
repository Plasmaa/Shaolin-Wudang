import React, { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { todayDhaka } from '../../../shared/dates';
import { get, post } from '../api.js';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  PageHeader,
  Spinner,
} from '../components/ui.jsx';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { Toast, useToast } from '../money/components.jsx';
import { syncNow } from '../offline/sync.js';

const TABS = ['deleted', 'restored'];

const KIND_ICONS = {
  student: 'fa-solid fa-user-graduate',
  party: 'fa-solid fa-address-book',
  charge: 'fa-solid fa-file-invoice-dollar',
  txn: 'fa-solid fa-money-bill-transfer',
  sale: 'fa-solid fa-cart-shopping',
  product: 'fa-solid fa-box-open',
  product_image: 'fa-solid fa-image',
  belt: 'fa-solid fa-award',
  promotion: 'fa-solid fa-medal',
  pause: 'fa-solid fa-pause',
  category: 'fa-solid fa-tags',
  document: 'fa-solid fa-file-lines',
};

const COUNT_ORDER = [
  'student',
  'party',
  'belt',
  'category',
  'product',
  'product_image',
  'sale',
  'sale_item',
  'stock_move',
  'charge',
  'txn',
  'belt_promotion',
  'fee_pause',
  'student_document',
  'attendance',
];

function isOfflineErr(err) {
  return Boolean(err?.code === 'offline' || err?.offline);
}

function parseUtcTimestamp(raw) {
  if (!raw) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function formatDhakaTime(raw, lang) {
  const dt = parseUtcTimestamp(raw);
  if (!dt) return raw || '';
  return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Dhaka',
  }).format(dt);
}

function formatDhakaDateTime(raw, fmtDate, lang) {
  const dt = parseUtcTimestamp(raw);
  if (!dt) return raw || '';
  return `${fmtDate(todayDhaka(dt.getTime()))}, ${formatDhakaTime(raw, lang)}`;
}

function getDhakaDayKey(raw) {
  const dt = parseUtcTimestamp(raw);
  if (!dt) return 'unknown';
  return todayDhaka(dt.getTime());
}

function formatContains(counts, t, fmtNum, lang) {
  if (!counts || typeof counts !== 'object') return '';
  const keys = Object.keys(counts).filter((k) => Number(counts[k]) > 0);
  if (keys.length === 0) return '';

  keys.sort((a, b) => {
    const ia = COUNT_ORDER.indexOf(a);
    const ib = COUNT_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });

  const parts = keys.map((tbl) => {
    const n = Number(counts[tbl]);
    const form = n === 1 ? 'one' : 'other';
    const key = `trash.tables.${tbl}.${form}`;
    const label = t(key);
    const resolved = label === key ? tbl.replace(/_/g, ' ') : label;
    return lang === 'bn' ? `${fmtNum(n)}${resolved}` : `${fmtNum(n)} ${resolved}`;
  });

  return parts.join(', ');
}

function mapRestoreError(err, t) {
  if (isOfflineErr(err)) return t('trash.errors.offline');
  if (err?.code === 'restore_conflict') return t('trash.errors.restore_conflict');
  if (err?.code === 'already_restored') return t('trash.errors.already_restored');
  if (err?.code === 'not_found') return t('trash.errors.not_found');
  return t('trash.errors.generic');
}

export default function Trash() {
  const t = useT();
  const { lang } = useLang();
  const { fmtDate, fmtNum } = useFmt();
  const queryClient = useQueryClient();
  const { toast, showToast, clearToast } = useToast();

  const [status, setStatus] = useState('deleted');
  const [restoreTarget, setRestoreTarget] = useState(null);

  const trashQuery = useQuery({
    queryKey: ['trash', status],
    queryFn: () => get(`/trash?status=${status}`),
    placeholderData: keepPreviousData,
  });

  const restoreMut = useMutation({
    mutationFn: (id) => post(`/trash/${id}/restore`, {}),
    onSuccess: () => {
      setRestoreTarget(null);
      showToast(t('trash.restoredToast'));
      queryClient.invalidateQueries({ queryKey: ['trash'] });
      syncNow()
        .catch(() => {})
        .finally(() => {
          queryClient.invalidateQueries();
        });
    },
    onError: (err) => {
      setRestoreTarget(null);
      if (err?.code === 'already_restored') {
        queryClient.invalidateQueries({ queryKey: ['trash'] });
      }
      showToast(mapRestoreError(err, t), 'error');
    },
  });

  const items = useMemo(() => trashQuery.data?.items || [], [trashQuery.data]);

  const groups = useMemo(() => {
    const map = new Map();
    for (const item of items) {
      const dayKey = getDhakaDayKey(item.deleted_at);
      if (!map.has(dayKey)) {
        map.set(dayKey, []);
      }
      map.get(dayKey).push(item);
    }
    return Array.from(map.entries());
  }, [items]);

  return (
    <div>
      <Toast toast={toast} onDismiss={clearToast} />

      <PageHeader title={t('nav.trash')} subtitle={t('trash.subtitle')} />

      {/* Tabs: Deleted / Restored */}
      <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-shaolin-dark border border-white/10 mb-5">
        {TABS.map((tabKey) => {
          const active = status === tabKey;
          return (
            <button
              key={tabKey}
              type="button"
              onClick={() => setStatus(tabKey)}
              className={`min-h-11 px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                active
                  ? 'bg-shaolin-gold text-shaolin-black font-semibold'
                  : 'text-gray-300 hover:text-white'
              }`}
            >
              {t(`trash.tabs.${tabKey}`)}
            </button>
          );
        })}
      </div>

      {trashQuery.isLoading ? (
        <div className="flex flex-col items-center justify-center py-12 gap-3 text-gray-400">
          <Spinner size="lg" />
          <span className="text-sm">{t('common.loading')}</span>
        </div>
      ) : trashQuery.isError ? (
        <Card className="border-red-500/30 bg-red-500/5 text-center py-8 space-y-3">
          <div className="w-11 h-11 mx-auto rounded-full bg-red-500/15 text-red-400 flex items-center justify-center">
            <i
              className={`fa-solid ${
                isOfflineErr(trashQuery.error) ? 'fa-wifi' : 'fa-triangle-exclamation'
              }`}
            />
          </div>
          <p className="text-sm text-red-200">
            {isOfflineErr(trashQuery.error) ? t('trash.errors.offline') : t('common.error')}
          </p>
          <div>
            <Button variant="secondary" onClick={() => trashQuery.refetch()}>
              <i className="fa-solid fa-rotate-right" />
              {t('trash.retry')}
            </Button>
          </div>
        </Card>
      ) : items.length === 0 ? (
        <Card className="text-center py-12 px-4 border-dashed border-white/15 bg-shaolin-dark/40">
          <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-shaolin-gold/10 text-shaolin-gold flex items-center justify-center text-xl">
            <i className="fa-solid fa-trash-can-arrow-up" />
          </div>
          <h3 className="text-base font-semibold text-white">
            {status === 'deleted' ? t('trash.emptyDeletedTitle') : t('trash.emptyRestoredTitle')}
          </h3>
          <p className="mt-1 text-sm text-gray-400 max-w-md mx-auto">
            {status === 'deleted' ? t('trash.emptyDeletedDesc') : t('trash.emptyRestoredDesc')}
          </p>
        </Card>
      ) : (
        <div className="space-y-6">
          {groups.map(([dayKey, dayItems]) => (
            <section key={dayKey} className="space-y-2.5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-shaolin-gold px-1">
                {dayKey === 'unknown' ? '' : fmtDate(dayKey)}
              </h2>
              <div className="space-y-2.5">
                {dayItems.map((item) => {
                  const icon = KIND_ICONS[item.kind] || 'fa-solid fa-box-archive';
                  const kindKey = `trash.kinds.${item.kind}`;
                  const kindTranslated = t(kindKey);
                  const kindName = kindTranslated === kindKey ? item.kind : kindTranslated;
                  const summary = formatContains(item.counts, t, fmtNum, lang);
                  const isRestored = Boolean(item.restored_at);
                  const busyThis = restoreMut.isPending && restoreMut.variables === item.id;

                  return (
                    <Card
                      key={item.id}
                      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-lg bg-shaolin-gold/15 text-shaolin-gold border border-shaolin-gold/25 flex items-center justify-center shrink-0 mt-0.5">
                          <i className={icon} />
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone="gold">{kindName}</Badge>
                            <span className="text-xs text-gray-400 tabular-nums">
                              {formatDhakaTime(item.deleted_at, lang)}
                            </span>
                            {isRestored && (
                              <Badge tone="green">
                                {t('trash.restoredAt', {
                                  time: formatDhakaDateTime(item.restored_at, fmtDate, lang),
                                })}
                              </Badge>
                            )}
                          </div>
                          <div className="text-sm sm:text-base font-semibold text-white break-words">
                            {item.label}
                          </div>
                          {summary && (
                            <p className="text-xs text-gray-400">
                              {t('trash.contains', { summary })}
                            </p>
                          )}
                        </div>
                      </div>

                      {!isRestored && (
                        <div className="shrink-0 flex sm:justify-end">
                          <Button
                            variant="secondary"
                            loading={busyThis}
                            disabled={restoreMut.isPending}
                            onClick={() => setRestoreTarget(item)}
                            className="w-full sm:w-auto"
                          >
                            <i className="fa-solid fa-rotate-left" />
                            {t('trash.restore')}
                          </Button>
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(restoreTarget)}
        onClose={() => {
          if (!restoreMut.isPending) setRestoreTarget(null);
        }}
        onConfirm={() => {
          if (restoreTarget) restoreMut.mutate(restoreTarget.id);
        }}
        title={t('trash.confirmTitle')}
        message={t('trash.confirmMessage', { label: restoreTarget?.label || '' })}
        confirmLabel={restoreMut.isPending ? t('trash.restoring') : t('trash.restore')}
        cancelLabel={t('common.cancel')}
        tone="primary"
        loading={restoreMut.isPending}
      />
    </div>
  );
}
