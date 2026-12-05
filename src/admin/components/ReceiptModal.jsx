import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { drawReceipt } from '../lib/receipt.js';
import { formatReceiptNo, receiptCoverage } from '../lib/receiptMonths.js';
import { buildReceiptWaUrl, useSettings } from '../money/helpers.js';
import { Button, Modal, Spinner } from './ui.jsx';

export default function ReceiptModal({ txnId, partyId, onClose }) {
  const t = useT();
  const { lang } = useLang();
  const fmt = useFmt();
  const open = Boolean(txnId && partyId);

  const statementQuery = useQuery({
    queryKey: ['party', String(partyId), 'statement'],
    queryFn: () => get(`/parties/${partyId}/statement`),
    enabled: open,
  });

  const party = statementQuery.data?.party || null;
  const studentId = party?.student_id ?? null;

  const studentQuery = useQuery({
    queryKey: ['student', String(studentId)],
    queryFn: () => get(`/students/${studentId}`),
    enabled: Boolean(open && studentId),
  });

  const settingsQuery = useSettings();
  const settings = settingsQuery.data?.settings;

  const entries = useMemo(() => statementQuery.data?.entries || [], [statementQuery.data]);
  const txn = useMemo(
    () => entries.find((e) => e.type === 'txn' && Number(e.id) === Number(txnId)) || null,
    [entries, txnId],
  );
  const student = studentQuery.data?.student || null;

  const coverage = useMemo(() => receiptCoverage(entries, txnId), [entries, txnId]);
  const receiptNo = formatReceiptNo(txnId);
  const fileName = `receipt-${receiptNo}.png`;

  const queriesReady =
    open &&
    statementQuery.isSuccess &&
    Boolean(txn) &&
    settingsQuery.isSuccess &&
    (!studentId || studentQuery.isSuccess || studentQuery.isError);

  const renderKey = queriesReady
    ? `${txnId}:${partyId}:${lang}:${txn.amount}:${txn.date}:${txn.method}:${txn.note || ''}:${student?.name || ''}:${student?.guardian_name || ''}:${settings?.school_name || ''}:${settings?.school_address || ''}:${settings?.school_phone || ''}:${entries.length}`
    : '';

  const [renderState, setRenderState] = useState(null);

  useEffect(() => {
    if (!renderKey) return undefined;
    let cancelled = false;
    let createdUrl = '';

    drawReceipt(
      {
        txn,
        student,
        party,
        coverage,
        settings: settings || {},
      },
      { lang, t, fmt },
    )
      .then((blob) => {
        if (cancelled) return;
        createdUrl = URL.createObjectURL(blob);
        setRenderState({ key: renderKey, blob, url: createdUrl, error: false });
      })
      .catch(() => {
        if (cancelled) return;
        setRenderState({ key: renderKey, blob: null, url: '', error: true });
      });

    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [renderKey, txn, student, party, coverage, settings, lang, t, fmt]);

  const activeRender = renderState?.key === renderKey ? renderState : null;
  const previewUrl = activeRender?.url || '';
  const blob = activeRender?.blob || null;
  const renderError = Boolean(activeRender?.error);

  const shareFile = useMemo(() => {
    if (!blob || typeof File === 'undefined') return null;
    return new File([blob], fileName, { type: 'image/png' });
  }, [blob, fileName]);

  const canShare = useMemo(() => {
    if (!shareFile || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      return false;
    }
    try {
      return Boolean(navigator.canShare?.({ files: [shareFile] }));
    } catch {
      return false;
    }
  }, [shareFile]);

  const phone = student?.guardian_phone || student?.phone || party?.phone || '';
  const monthsText = coverage.months.map((m) => fmt.fmtMonth(m.month)).join(', ');
  const waUrl = txn
    ? buildReceiptWaUrl({
        phone,
        name: student?.name || party?.name || '',
        amount: txn.amount,
        monthsText,
        receiptNo,
        settings: settings || {},
        lang,
        t,
      })
    : '';

  async function handleShare() {
    if (!shareFile || !canShare) return;
    try {
      await navigator.share({
        files: [shareFile],
        title: `${t('receipt.title')} ${receiptNo}`,
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        // Ignore user cancellation
      }
    }
  }

  const isLoading =
    open &&
    (statementQuery.isLoading ||
      settingsQuery.isLoading ||
      (Boolean(studentId) && studentQuery.isLoading) ||
      (queriesReady && !activeRender));

  const isFetchError = statementQuery.isError || settingsQuery.isError;
  const isMissingTxn = statementQuery.isSuccess && !statementQuery.isFetching && !txn;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${t('receipt.modalTitle')} · ${receiptNo}`}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="space-y-4">
        {isFetchError ? (
          <div className="py-8 text-center space-y-3">
            <p className="text-sm text-red-400">{t('common.error')}</p>
            <Button
              variant="secondary"
              onClick={() => {
                statementQuery.refetch();
                settingsQuery.refetch();
              }}
            >
              {t('money.retry')}
            </Button>
          </div>
        ) : isMissingTxn ? (
          <div className="py-8 text-center">
            <p className="text-sm text-gray-400">{t('receipt.notFound')}</p>
          </div>
        ) : renderError ? (
          <div className="py-8 text-center">
            <p className="text-sm text-red-400">{t('receipt.renderError')}</p>
          </div>
        ) : isLoading || !previewUrl ? (
          <div className="py-12 flex flex-col items-center justify-center gap-3">
            <Spinner size="lg" />
            <p className="text-xs text-gray-400">{t('receipt.generating')}</p>
          </div>
        ) : (
          <>
            <div className="rounded-xl overflow-hidden border border-shaolin-gold/30 bg-white shadow-lg">
              <img
                src={previewUrl}
                alt={`${t('receipt.title')} ${receiptNo}`}
                className="w-full h-auto block"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <a
                href={previewUrl}
                download={fileName}
                className="flex-1 min-w-28 inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm font-semibold bg-shaolin-gold text-shaolin-black hover:bg-yellow-500 border border-shaolin-gold transition-colors"
              >
                <i className="fa-solid fa-download" />
                <span>{t('receipt.download')}</span>
              </a>

              {canShare && (
                <Button variant="secondary" onClick={handleShare} className="flex-1 min-w-28">
                  <i className="fa-solid fa-share-nodes" />
                  <span>{t('receipt.share')}</span>
                </Button>
              )}

              {waUrl ? (
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 min-w-28 inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-500 border border-emerald-600 transition-colors"
                >
                  <i className="fa-brands fa-whatsapp text-base" />
                  <span>{t('receipt.whatsapp')}</span>
                </a>
              ) : (
                <Button
                  disabled
                  title={t('money.noPhone')}
                  className="flex-1 min-w-28 bg-emerald-600/40 text-white/70 border-emerald-600/30"
                >
                  <i className="fa-brands fa-whatsapp text-base" />
                  <span>{t('receipt.whatsapp')}</span>
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
