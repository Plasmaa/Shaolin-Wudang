import React, { useEffect, useState } from 'react';
import { todayDhaka } from '../../../shared/dates';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  PageHeader,
} from '../components/ui.jsx';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { db } from '../offline/runtime.js';
import { useSyncStatus } from '../offline/status.js';
import { discardOp, redownloadAll, retryOp, syncNow } from '../offline/sync.js';

function formatTimestamp(ms, fmtDate, lang) {
  if (!ms) return '';
  const datePart = fmtDate(todayDhaka(ms));
  const timePart = new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Dhaka',
  }).format(new Date(ms));
  return `${datePart}, ${timePart}`;
}

function describeOp(op, t, fmtDate) {
  const path = (op.path || '').split('?')[0];
  const method = (op.method || 'POST').toUpperCase();
  const body = op.body || {};

  if (path === '/attendance') {
    const dateStr = body.date ? ` ${fmtDate(body.date)}` : '';
    return `${t('offline.labels.attendance')}${dateStr}`;
  }
  if (/^\/students\/\d+\/promote$/.test(path)) return t('offline.labels.promoteStudent');
  if (/^\/students\/\d+\/pause$/.test(path)) return t('offline.labels.pauseFee');
  if (/^\/students\/\d+\/resume$/.test(path)) return t('offline.labels.resumeFee');
  if (path === '/students') return t('offline.labels.addStudent');
  if (/^\/students\/\d+$/.test(path)) {
    return method === 'DELETE'
      ? t('offline.labels.deleteStudent')
      : t('offline.labels.updateStudent');
  }
  if (/^\/promotions\/\d+$/.test(path)) return t('offline.labels.deletePromotion');
  if (/^\/pauses\/\d+$/.test(path)) return t('offline.labels.deletePause');
  if (path.startsWith('/txns')) {
    if (body.direction === 'in') return t('offline.labels.payment');
    if (body.direction === 'out') return t('offline.labels.expense');
    return t('offline.labels.txn');
  }
  if (path.startsWith('/charges')) return t('offline.labels.charge');
  if (path.startsWith('/sales')) return t('offline.labels.sale');
  if (/^\/products\/\d+\/stock$/.test(path)) return t('offline.labels.stockUpdate');
  if (path.startsWith('/products')) return t('offline.labels.product');
  if (path.startsWith('/parties')) return t('offline.labels.party');
  if (path === '/dues/generate') return t('offline.labels.generateDues');
  if (path === '/belts/order') return t('offline.labels.beltOrder');
  if (path.startsWith('/belts')) return t('offline.labels.belt');
  if (path.startsWith('/categories')) return t('offline.labels.category');
  if (path.startsWith('/settings')) return t('offline.labels.settings');
  return path || method;
}

const METHOD_TONE = {
  POST: 'gold',
  PUT: 'blue',
  DELETE: 'red',
};

export default function Sync() {
  const t = useT();
  const { lang } = useLang();
  const { fmtDate, fmtNum } = useFmt();
  const { online, syncing, pending, failed, lastSync } = useSyncStatus();

  const [ops, setOps] = useState([]);
  const [photoCount, setPhotoCount] = useState(0);
  const [persisted, setPersisted] = useState(null);
  const [redownloadConfirm, setRedownloadConfirm] = useState(false);
  const [discardTarget, setDiscardTarget] = useState(null);
  const [busyAction, setBusyAction] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([db.outbox.orderBy('seq').toArray(), db.photoQueue.count()])
      .then(([allOps, photos]) => {
        if (!active) return;
        setOps(allOps);
        setPhotoCount(photos);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pending, failed, syncing, lastSync]);

  useEffect(() => {
    let active = true;
    if (typeof navigator !== 'undefined' && navigator.storage?.persisted) {
      navigator.storage
        .persisted()
        .then((val) => {
          if (active) setPersisted(Boolean(val));
        })
        .catch(() => {
          if (active) setPersisted(null);
        });
    }
    return () => {
      active = false;
    };
  }, []);

  const pendingOps = ops.filter((o) => o.status === 'pending');
  const failedOps = ops.filter((o) => o.status === 'failed');

  async function handleRedownload() {
    setBusyAction(true);
    try {
      await redownloadAll();
    } finally {
      setBusyAction(false);
      setRedownloadConfirm(false);
    }
  }

  async function handleDiscard() {
    if (!discardTarget) return;
    setBusyAction(true);
    try {
      await discardOp(discardTarget.seq);
    } finally {
      setBusyAction(false);
      setDiscardTarget(null);
    }
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <PageHeader title={t('offline.syncTitle')} subtitle={t('offline.syncSubtitle')} />

      {/* Status Card */}
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Badge tone={online ? 'green' : 'yellow'}>
            <i
              className={`fa-solid ${online ? 'fa-wifi' : 'fa-cloud-slash'} mr-1.5 text-[11px]`}
            />
            {online ? t('offline.statusOnline') : t('offline.statusOffline')}
          </Badge>

          <Button onClick={() => syncNow()} loading={syncing}>
            <i className="fa-solid fa-arrows-rotate" />
            {t('offline.syncNow')}
          </Button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <div className="rounded-lg bg-shaolin-black/60 border border-white/10 p-3">
            <div className="text-xs text-gray-400">{t('offline.lastSync')}</div>
            <div className="font-medium text-white mt-0.5 text-xs sm:text-sm">
              {lastSync ? formatTimestamp(lastSync, fmtDate, lang) : t('offline.neverSynced')}
            </div>
          </div>

          <div className="rounded-lg bg-shaolin-black/60 border border-white/10 p-3">
            <div className="text-xs text-gray-400">{t('offline.pendingCount')}</div>
            <div className="font-semibold text-white mt-0.5 tabular-nums">
              {fmtNum(pending)}
            </div>
          </div>

          <div className="rounded-lg bg-shaolin-black/60 border border-white/10 p-3">
            <div className="text-xs text-gray-400">{t('offline.queuedPhotos')}</div>
            <div className="font-semibold text-white mt-0.5 tabular-nums">
              {fmtNum(photoCount)}
            </div>
          </div>

          <div className="rounded-lg bg-shaolin-black/60 border border-white/10 p-3">
            <div className="text-xs text-gray-400">{t('offline.storagePersisted')}</div>
            <div className="font-medium text-white mt-0.5">
              {persisted === true
                ? t('offline.yes')
                : persisted === false
                  ? t('offline.no')
                  : t('offline.unknown')}
            </div>
          </div>
        </div>

        <div className="border-t border-white/10 pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <p className="text-xs text-gray-400">
            {pending > 0 ? t('offline.redownloadDisabledHint') : ''}
          </p>
          <Button
            variant="secondary"
            disabled={pending > 0 || syncing}
            onClick={() => setRedownloadConfirm(true)}
          >
            <i className="fa-solid fa-cloud-arrow-down" />
            {t('offline.redownloadAll')}
          </Button>
        </div>
      </Card>

      {/* Failed Ops */}
      {failedOps.length > 0 && (
        <Card className="space-y-3 border-red-500/35">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-red-400 flex items-center gap-2">
              <i className="fa-solid fa-triangle-exclamation" />
              <span>{t('offline.failedSection')}</span>
            </h2>
            <Badge tone="red">{fmtNum(failedOps.length)}</Badge>
          </div>

          <div className="space-y-2.5">
            {failedOps.map((op) => (
              <div
                key={op.seq}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-lg bg-shaolin-black/70 border border-red-500/25"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone={METHOD_TONE[op.method] || 'default'}>{op.method}</Badge>
                    <span className="text-sm font-medium text-white">
                      {describeOp(op, t, fmtDate)}
                    </span>
                    <Badge tone="red">
                      {op.error?.status ? `${op.error.status} · ` : ''}
                      {op.error?.code || 'error'}
                    </Badge>
                  </div>
                  <div className="text-xs text-gray-400">
                    {formatTimestamp(op.createdAt, fmtDate, lang)} ·{' '}
                    <span className="font-mono">{op.path}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    variant="secondary"
                    disabled={syncing}
                    onClick={() => retryOp(op.seq)}
                    className="min-h-10 px-3 text-xs"
                  >
                    <i className="fa-solid fa-rotate-right" />
                    {t('offline.retry')}
                  </Button>
                  <Button
                    variant="danger"
                    disabled={syncing}
                    onClick={() => setDiscardTarget(op)}
                    className="min-h-10 px-3 text-xs"
                  >
                    <i className="fa-solid fa-trash" />
                    {t('offline.discard')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Pending Ops */}
      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-shaolin-gold">
            {t('offline.pendingSection')}
          </h2>
          <Badge tone={pendingOps.length > 0 ? 'yellow' : 'green'}>
            {fmtNum(pendingOps.length)}
          </Badge>
        </div>

        {pendingOps.length === 0 ? (
          <p className="text-sm text-gray-400 py-2">{t('offline.noPending')}</p>
        ) : (
          <div className="space-y-2">
            {pendingOps.map((op) => (
              <div
                key={op.seq}
                className="flex items-center justify-between gap-3 p-3 rounded-lg bg-shaolin-black/60 border border-white/10"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone={METHOD_TONE[op.method] || 'default'}>{op.method}</Badge>
                    <span className="text-sm font-medium text-white truncate">
                      {describeOp(op, t, fmtDate)}
                    </span>
                  </div>
                  <div className="text-xs text-gray-400">
                    {formatTimestamp(op.createdAt, fmtDate, lang)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={redownloadConfirm}
        onClose={() => setRedownloadConfirm(false)}
        onConfirm={handleRedownload}
        title={t('offline.redownloadTitle')}
        message={t('offline.redownloadMessage')}
        confirmLabel={t('offline.redownloadAll')}
        cancelLabel={t('common.cancel')}
        tone="primary"
        loading={busyAction}
      />

      <ConfirmDialog
        open={Boolean(discardTarget)}
        onClose={() => setDiscardTarget(null)}
        onConfirm={handleDiscard}
        title={t('offline.discardTitle')}
        message={t('offline.discardMessage')}
        confirmLabel={t('offline.discard')}
        cancelLabel={t('common.cancel')}
        tone="danger"
        loading={busyAction}
      />
    </div>
  );
}
