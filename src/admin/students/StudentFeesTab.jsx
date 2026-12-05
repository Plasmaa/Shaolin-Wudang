import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, post } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  MoneyText,
  Select,
  Spinner,
} from '../components/ui.jsx';
import { currentMonthDhaka, todayDhaka } from '../students/dates.js';
import ReceiptModal from '../components/ReceiptModal.jsx';

const PAID_BADGE_TONE = {
  paid: 'green',
  partial: 'yellow',
  unpaid: 'red',
  waived: 'default',
};

export default function StudentFeesTab({ student, pauses = [] }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtDate, fmtMoney, fmtMonth } = useFmt();
  const queryClient = useQueryClient();

  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [payDate, setPayDate] = useState(() => todayDhaka());
  const [payNote, setPayNote] = useState('');
  const [payError, setPayError] = useState('');

  const [pauseOpen, setPauseOpen] = useState(false);
  const [fromMonth, setFromMonth] = useState(() => currentMonthDhaka());
  const [pauseReason, setPauseReason] = useState('');
  const [pauseError, setPauseError] = useState('');

  const [resumeOpen, setResumeOpen] = useState(false);
  const [resumeMonth, setResumeMonth] = useState(() => currentMonthDhaka());
  const [resumeError, setResumeError] = useState('');

  const [deletePauseTarget, setDeletePauseTarget] = useState(null);
  const [receiptTxnId, setReceiptTxnId] = useState(null);

  const statementQuery = useQuery({
    queryKey: ['party', String(student.party_id), 'statement'],
    queryFn: () => get(`/parties/${student.party_id}/statement`),
    enabled: Boolean(student.party_id),
  });

  function invalidateFinance() {
    queryClient.invalidateQueries({ queryKey: ['party', String(student.party_id)] });
    queryClient.invalidateQueries({ queryKey: ['student', String(student.id)] });
    queryClient.invalidateQueries({ queryKey: ['students'] });
    queryClient.invalidateQueries({ queryKey: ['dues'] });
    queryClient.invalidateQueries({ queryKey: ['txns'] });
    queryClient.invalidateQueries({ queryKey: ['parties'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
  }

  const paymentMutation = useMutation({
    mutationFn: (payload) => post('/txns', payload),
    onSuccess: (res) => {
      setPayOpen(false);
      invalidateFinance();
      if (res?.txn?.id) {
        setReceiptTxnId(res.txn.id);
      }
    },
    onError: (err) => {
      setPayError(err?.message || t('common.error'));
    },
  });

  const pauseMutation = useMutation({
    mutationFn: (payload) => post(`/students/${student.id}/pause`, payload),
    onSuccess: () => {
      setPauseOpen(false);
      invalidateFinance();
    },
    onError: (err) => {
      if (err?.code === 'already_paused' || err?.status === 409) {
        setPauseError(t('students.feesTab.alreadyPaused'));
      } else {
        setPauseError(err?.message || t('common.error'));
      }
    },
  });

  const resumeMutation = useMutation({
    mutationFn: (payload) => post(`/students/${student.id}/resume`, payload),
    onSuccess: () => {
      setResumeOpen(false);
      invalidateFinance();
    },
    onError: (err) => {
      setResumeError(err?.message || t('common.error'));
    },
  });

  const deletePauseMutation = useMutation({
    mutationFn: (pauseId) => del(`/pauses/${pauseId}`),
    onSuccess: () => {
      setDeletePauseTarget(null);
      invalidateFinance();
    },
  });

  const curMonth = currentMonthDhaka();
  const openPause = useMemo(
    () => pauses.find((p) => p.to_month == null || (p.from_month <= curMonth && curMonth <= p.to_month)),
    [pauses, curMonth],
  );
  const canResume = Boolean(pauses.some((p) => p.to_month == null));

  const entries = useMemo(() => {
    const raw = statementQuery.data?.entries || [];
    return [...raw].reverse();
  }, [statementQuery.data]);

  function openPaymentModal() {
    const suggested =
      student.balance > 0
        ? String(student.balance)
        : student.monthly_fee > 0
          ? String(student.monthly_fee)
          : '';
    setPayAmount(suggested);
    setPayMethod('cash');
    setPayDate(todayDhaka());
    setPayNote('');
    setPayError('');
    setPayOpen(true);
  }

  function handlePaymentSubmit(e) {
    e.preventDefault();
    setPayError('');
    paymentMutation.mutate({
      direction: 'in',
      category: 'tuition',
      party_id: student.party_id,
      method: payMethod,
      amount: Number(payAmount),
      date: payDate,
      note: payNote.trim() || undefined,
    });
  }

  function handlePauseSubmit(e) {
    e.preventDefault();
    setPauseError('');
    pauseMutation.mutate({
      from_month: fromMonth,
      reason: pauseReason.trim() || undefined,
    });
  }

  function handleResumeSubmit(e) {
    e.preventDefault();
    setResumeError('');
    resumeMutation.mutate({ resume_month: resumeMonth });
  }

  function formatCategory(cat) {
    const key = `students.feesTab.categories.${cat}`;
    const translated = t(key);
    return translated === key ? cat : translated;
  }

  return (
    <div className="space-y-4">
      {/* Actions + Pause Banner */}
      <Card className="space-y-3">
        {(openPause || student.paused) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-sm">
            <div className="flex items-center gap-2">
              <i className="fa-solid fa-pause-circle" />
              <span>
                {openPause
                  ? openPause.to_month
                    ? t('students.feesTab.pauseRange', {
                        from: fmtMonth(openPause.from_month),
                        to: fmtMonth(openPause.to_month),
                      })
                    : t('students.feesTab.activePause', {
                        from: fmtMonth(openPause.from_month),
                      })
                  : t('students.paused')}
              </span>
            </div>
            {openPause?.reason && <span className="text-xs text-amber-200/80">{openPause.reason}</span>}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" onClick={openPaymentModal}>
            <i className="fa-solid fa-money-bill-wave" />
            {t('students.feesTab.recordPayment')}
          </Button>

          {canResume ? (
            <Button
              variant="secondary"
              onClick={() => {
                setResumeMonth(currentMonthDhaka());
                setResumeError('');
                setResumeOpen(true);
              }}
            >
              <i className="fa-solid fa-play" />
              {t('students.feesTab.resumeFees')}
            </Button>
          ) : (
            <Button
              variant="secondary"
              onClick={() => {
                setFromMonth(currentMonthDhaka());
                setPauseReason('');
                setPauseError('');
                setPauseOpen(true);
              }}
            >
              <i className="fa-solid fa-pause" />
              {t('students.feesTab.pauseFees')}
            </Button>
          )}

          {student.party_id && (
            <Link to={`/admin/khata/${student.party_id}`} className="ml-auto">
              <Button variant="ghost" className="text-shaolin-gold">
                <span>{t('students.feesTab.viewFullKhata')}</span>
                <i className="fa-solid fa-arrow-right" />
              </Button>
            </Link>
          )}
        </div>
      </Card>

      {/* Pause History if any */}
      {pauses.length > 0 && (
        <Card className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">
            {t('students.feesTab.pauseHistory')}
          </h3>
          <div className="space-y-1.5">
            {pauses.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-shaolin-black border border-white/10 text-xs"
              >
                <div className="min-w-0">
                  <span className="text-white font-medium">
                    {p.to_month
                      ? t('students.feesTab.pauseRange', {
                          from: fmtMonth(p.from_month),
                          to: fmtMonth(p.to_month),
                        })
                      : t('students.feesTab.activePause', { from: fmtMonth(p.from_month) })}
                  </span>
                  {p.reason && <div className="text-gray-400 truncate">{p.reason}</div>}
                </div>
                <Button
                  variant="ghost"
                  onClick={() => setDeletePauseTarget(p)}
                  aria-label={t('common.delete')}
                  className="px-2 min-h-9 text-red-400 hover:text-red-300 shrink-0"
                >
                  <i className="fa-solid fa-trash" />
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Compact Statement List */}
      <Card className="space-y-3">
        <h3 className="text-sm font-semibold text-shaolin-gold">
          {t('students.feesTab.recentEntries')}
        </h3>

        {statementQuery.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : statementQuery.isError ? (
          <div className="text-center py-6 space-y-2">
            <p className="text-sm text-red-400">{t('common.error')}</p>
            <Button variant="secondary" onClick={() => statementQuery.refetch()}>
              {t('common.confirm')}
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            icon="fa-solid fa-receipt"
            title={t('students.feesTab.noEntries')}
          />
        ) : (
          <div className="space-y-2">
            {entries.slice(0, 20).map((entry) => {
              const isCredit = entry.effect === 'credit';
              const statusKey = entry.waived ? 'waived' : entry.paid_status;
              return (
                <div
                  key={`${entry.type}-${entry.id}`}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg bg-shaolin-black border border-white/10"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-white">
                        {formatCategory(entry.category)}
                      </span>
                      {entry.month && (
                        <span className="text-xs text-gray-400">({fmtMonth(entry.month)})</span>
                      )}
                      {entry.method && (
                        <Badge tone="default">{t(`paymentMethods.${entry.method}`)}</Badge>
                      )}
                      {statusKey && (
                        <Badge tone={PAID_BADGE_TONE[statusKey] || 'default'}>
                          {t(`students.feesTab.paidStatus.${statusKey}`)}
                        </Badge>
                      )}
                    </div>
                    <div className="text-xs text-gray-400 mt-0.5 flex flex-wrap gap-x-2">
                      <span>{fmtDate(entry.date)}</span>
                      {entry.note && <span className="truncate">{entry.note}</span>}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {entry.type === 'txn' && isCredit && (
                      <Button
                        variant="ghost"
                        onClick={() => setReceiptTxnId(entry.id)}
                        aria-label={t('receipt.viewReceipt')}
                        title={t('receipt.viewReceipt')}
                        className="px-2.5 min-w-11 text-shaolin-gold hover:text-yellow-300"
                      >
                        <i className="fa-solid fa-receipt" />
                      </Button>
                    )}

                    <div className="text-right">
                      <div
                        className={`text-sm font-semibold tabular-nums ${
                          entry.waived
                            ? 'text-gray-500 line-through'
                            : isCredit
                              ? 'text-emerald-400'
                              : 'text-red-400'
                        }`}
                      >
                        {isCredit ? '-' : '+'}
                        {fmtMoney(entry.amount)}
                      </div>
                      <div className="text-[11px] text-gray-400 tabular-nums">
                        {t('students.feesTab.runningBalance')}:{' '}
                        <MoneyText amount={entry.running_balance} lang={lang} className="text-[11px]" />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Record Payment Modal */}
      <Modal
        open={payOpen}
        onClose={() => setPayOpen(false)}
        title={t('students.feesTab.paymentTitle')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPayOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="student-payment-form" loading={paymentMutation.isPending}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="student-payment-form" onSubmit={handlePaymentSubmit} className="space-y-4">
          <Field label={t('students.feesTab.amount')}>
            <Input
              type="number"
              min="1"
              step="1"
              required
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label={t('students.feesTab.method')}>
              <Select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                <option value="cash">{t('paymentMethods.cash')}</option>
                <option value="bkash">{t('paymentMethods.bkash')}</option>
                <option value="nagad">{t('paymentMethods.nagad')}</option>
                <option value="bank">{t('paymentMethods.bank')}</option>
              </Select>
            </Field>

            <Field label={t('students.feesTab.date')}>
              <Input
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
              />
            </Field>
          </div>

          <Field label={t('students.feesTab.note')}>
            <Input value={payNote} onChange={(e) => setPayNote(e.target.value)} />
          </Field>

          {payError && <p className="text-sm text-red-400">{payError}</p>}
        </form>
      </Modal>

      {/* Pause Modal */}
      <Modal
        open={pauseOpen}
        onClose={() => setPauseOpen(false)}
        title={t('students.feesTab.pauseTitle')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPauseOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="pause-fees-form" loading={pauseMutation.isPending}>
              {t('common.confirm')}
            </Button>
          </>
        }
      >
        <form id="pause-fees-form" onSubmit={handlePauseSubmit} className="space-y-4">
          <Field label={t('students.feesTab.fromMonth')}>
            <Input
              type="month"
              required
              value={fromMonth}
              onChange={(e) => setFromMonth(e.target.value)}
            />
          </Field>

          <Field label={t('students.feesTab.reason')}>
            <Input value={pauseReason} onChange={(e) => setPauseReason(e.target.value)} />
          </Field>

          {pauseError && <p className="text-sm text-red-400">{pauseError}</p>}
        </form>
      </Modal>

      {/* Resume Modal */}
      <Modal
        open={resumeOpen}
        onClose={() => setResumeOpen(false)}
        title={t('students.feesTab.resumeTitle')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setResumeOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="resume-fees-form" loading={resumeMutation.isPending}>
              {t('common.confirm')}
            </Button>
          </>
        }
      >
        <form id="resume-fees-form" onSubmit={handleResumeSubmit} className="space-y-4">
          <Field label={t('students.feesTab.resumeMonth')}>
            <Input
              type="month"
              required
              value={resumeMonth}
              onChange={(e) => setResumeMonth(e.target.value)}
            />
          </Field>

          {resumeError && <p className="text-sm text-red-400">{resumeError}</p>}
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deletePauseTarget)}
        onClose={() => setDeletePauseTarget(null)}
        onConfirm={() => deletePauseTarget && deletePauseMutation.mutate(deletePauseTarget.id)}
        title={t('students.feesTab.deletePauseTitle')}
        message={t('students.feesTab.deletePauseMsg')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deletePauseMutation.isPending}
      />

      <ReceiptModal
        txnId={receiptTxnId}
        partyId={student.party_id}
        onClose={() => setReceiptTxnId(null)}
      />
    </div>
  );
}
