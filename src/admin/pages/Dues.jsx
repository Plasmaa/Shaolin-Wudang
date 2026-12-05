import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, put } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import {
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  MoneyText,
  PageHeader,
  Select,
  Textarea,
} from '../components/ui.jsx';
import {
  PAYMENT_METHODS,
  buildReminderWaUrl,
  currentMonthDhaka,
  getApiErrorMessage,
  invalidateMoneyQueries,
  nextMonth,
  prevMonth,
  todayDhaka,
  useSettings,
} from '../money/helpers.js';
import { AlertError, QueryError, QueryLoading, Toast, useToast } from '../money/components.jsx';
import ReceiptModal from '../components/ReceiptModal.jsx';

const STATUS_FILTERS = ['all', 'unpaid', 'partial', 'paid', 'paused', 'waived', 'not_generated'];

const STATUS_TONES = {
  paid: 'green',
  partial: 'yellow',
  unpaid: 'red',
  paused: 'blue',
  waived: 'default',
  not_generated: 'default',
};

function RecordPaymentModal({ open, onClose, item, month, onSaved }) {
  const t = useT();
  const { fmtMonth } = useFmt();
  const qc = useQueryClient();

  const defaultAmt = item.balance > 0 ? item.balance : item.amount || item.monthly_fee || '';
  const [amount, setAmount] = useState(defaultAmt ? String(defaultAmt) : '');
  const [method, setMethod] = useState('cash');
  const [date, setDate] = useState(todayDhaka());
  const [note, setNote] = useState(fmtMonth(month));
  const [errMsg, setErrMsg] = useState('');

  const mutation = useMutation({
    mutationFn: (payload) => post('/txns', payload),
    onSuccess: (res) => {
      invalidateMoneyQueries(qc, { partyId: item.party_id });
      onSaved?.(res?.txn);
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    const amt = Math.round(Number(amount));
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrMsg(t('money.errors.validation'));
      return;
    }
    mutation.mutate({
      party_id: item.party_id,
      date,
      direction: 'in',
      amount: amt,
      category: 'tuition',
      method,
      note: note.trim() || undefined,
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('dues.recordPaymentTitle', { name: item.name })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form="dues-pay-form"
            loading={mutation.isPending}
            className="bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-600"
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="dues-pay-form" onSubmit={handleSubmit} className="space-y-4">
        <Field label={t('money.amount')}>
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            step="1"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('money.method')}>
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`paymentMethods.${m}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('money.date')}>
            <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Field label={t('money.note')}>
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

function EditChargeAmountModal({ open, onClose, item, onSaved }) {
  const t = useT();
  const qc = useQueryClient();
  const [amount, setAmount] = useState(String(item.amount ?? 0));
  const [errMsg, setErrMsg] = useState('');

  const mutation = useMutation({
    mutationFn: (payload) => put(`/charges/${item.charge_id}`, payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId: item.party_id });
      onSaved?.();
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    const amt = Math.round(Number(amount));
    if (!Number.isFinite(amt) || amt < 0) {
      setErrMsg(t('money.errors.validation'));
      return;
    }
    mutation.mutate({ amount: amt });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('dues.editAmountTitle', { name: item.name })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="dues-edit-amt-form" loading={mutation.isPending}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="dues-edit-amt-form" onSubmit={handleSubmit} className="space-y-4">
        <Field label={t('money.amount')}>
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            step="1"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

function PauseModal({ open, onClose, item, month, onSaved }) {
  const t = useT();
  const { fmtMonth } = useFmt();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const mutation = useMutation({
    mutationFn: (payload) => post(`/students/${item.student_id}/pause`, payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId: item.party_id });
      onSaved?.();
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    mutation.mutate({
      from_month: month,
      reason: reason.trim() || undefined,
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('dues.pauseTitle', { name: item.name })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="dues-pause-form" loading={mutation.isPending}>
            {t('dues.pause')}
          </Button>
        </>
      }
    >
      <form id="dues-pause-form" onSubmit={handleSubmit} className="space-y-4">
        <p className="text-sm text-gray-300">
          {t('dues.pauseHint', { month: fmtMonth(month) })}
        </p>
        <Field label={t('dues.pauseReason')}>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

function RemindersSheet({ open, onClose, items, month, settings, lang }) {
  const t = useT();
  const { fmtMonth, fmtMoney, fmtNum } = useFmt();
  const [sentIds, setSentIds] = useState(() => new Set());

  function markSent(studentId) {
    setSentIds((prev) => {
      const next = new Set(prev);
      next.add(studentId);
      return next;
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('dues.remindersTitle', { month: fmtMonth(month) })}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-gray-400">{t('dues.remindersDesc')}</p>

        {items.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-6">{t('dues.remindersEmpty')}</p>
        ) : (
          <div className="divide-y divide-white/10">
            {items.map((item) => {
              const phone = item.guardian_phone || item.phone;
              const dueAmt = item.balance > 0 ? item.balance : item.amount;
              const url = buildReminderWaUrl({
                phone,
                name: item.name,
                amount: dueAmt,
                settings,
                lang,
              });
              const isSent = sentIds.has(item.student_id);

              return (
                <div
                  key={item.student_id}
                  className="py-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Avatar photoUrl={item.photo_url} studentId={item.student_id} name={item.name} size="sm" />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-white truncate">
                        {item.name}
                      </div>
                      <div className="text-xs text-gray-400 flex items-center gap-2 flex-wrap">
                        <span>#{fmtNum(item.sn)}</span>
                        <span className="text-red-400 font-semibold tabular-nums">
                          {fmtMoney(dueAmt)}
                        </span>
                        {isSent && <Badge tone="green">{t('dues.sent')}</Badge>}
                      </div>
                    </div>
                  </div>

                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => markSent(item.student_id)}
                      className={`inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg text-xs font-medium border shrink-0 transition-colors ${
                        isSent
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                          : 'bg-emerald-600 border-emerald-500 text-white hover:bg-emerald-500'
                      }`}
                    >
                      <i className="fa-brands fa-whatsapp text-sm" />
                      <span>{t('dues.remind')}</span>
                    </a>
                  ) : (
                    <span className="text-xs text-gray-500 shrink-0">{t('money.noPhone')}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

export default function Dues() {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtMonth, fmtNum } = useFmt();
  const qc = useQueryClient();
  const { toast, showToast, clearToast } = useToast();

  const [month, setMonth] = useState(currentMonthDhaka);
  const [statusFilter, setStatusFilter] = useState('all');

  const [payItem, setPayItem] = useState(null);
  const [receiptTarget, setReceiptTarget] = useState(null);
  const [editAmtItem, setEditAmtItem] = useState(null);
  const [waiveItem, setWaiveItem] = useState(null);
  const [pauseItem, setPauseItem] = useState(null);
  const [resumeItem, setResumeItem] = useState(null);
  const [remindersOpen, setRemindersOpen] = useState(false);

  const duesQuery = useQuery({
    queryKey: ['dues', month],
    queryFn: () => get(`/dues?month=${encodeURIComponent(month)}`),
    placeholderData: keepPreviousData,
  });

  const settingsQuery = useSettings();
  const settings = settingsQuery.data?.settings || {};

  const generateMut = useMutation({
    mutationFn: () => post('/dues/generate', { month }),
    onSuccess: (res) => {
      invalidateMoneyQueries(qc);
      const count = Number(res?.created || 0);
      if (count > 0) {
        showToast(t('dues.generateSuccess', { count: fmtNum(count) }));
      } else {
        showToast(t('dues.generateNone'));
      }
    },
    onError: (err) => showToast(getApiErrorMessage(err, t), 'error'),
  });

  const waiveMut = useMutation({
    mutationFn: (item) => put(`/charges/${item.charge_id}`, { waived: !item.waived }),
    onSuccess: (_, item) => {
      invalidateMoneyQueries(qc, { partyId: item.party_id });
      setWaiveItem(null);
      showToast(t('money.updated'));
    },
    onError: (err) => {
      setWaiveItem(null);
      showToast(getApiErrorMessage(err, t), 'error');
    },
  });

  const resumeMut = useMutation({
    mutationFn: (item) => post(`/students/${item.student_id}/resume`, { resume_month: month }),
    onSuccess: (_, item) => {
      invalidateMoneyQueries(qc, { partyId: item.party_id });
      setResumeItem(null);
      showToast(t('money.updated'));
    },
    onError: (err) => {
      setResumeItem(null);
      showToast(getApiErrorMessage(err, t), 'error');
    },
  });

  const items = useMemo(() => duesQuery.data?.items || [], [duesQuery.data]);
  const totals = duesQuery.data?.totals || { expected: 0, collected: 0, outstanding: 0 };

  const statusCounts = useMemo(() => {
    const counts = { all: items.length };
    for (const s of STATUS_FILTERS) {
      if (s !== 'all') counts[s] = 0;
    }
    for (const item of items) {
      counts[item.status] = (counts[item.status] || 0) + 1;
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(
    () => (statusFilter === 'all' ? items : items.filter((i) => i.status === statusFilter)),
    [items, statusFilter],
  );

  const reminderCandidates = useMemo(
    () => items.filter((i) => i.status === 'unpaid' || i.status === 'partial'),
    [items],
  );

  const percent =
    totals.expected > 0
      ? Math.min(100, Math.max(0, Math.round((totals.collected / totals.expected) * 100)))
      : 0;

  return (
    <div>
      <Toast toast={toast} onDismiss={clearToast} />

      <PageHeader
        title={t('dues.title')}
        subtitle={t('dues.subtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => setRemindersOpen(true)}
              disabled={reminderCandidates.length === 0}
            >
              <i className="fa-brands fa-whatsapp text-emerald-400" />
              <span>
                {t('dues.sendReminders')} ({fmtNum(reminderCandidates.length)})
              </span>
            </Button>
            <Button onClick={() => generateMut.mutate()} loading={generateMut.isPending}>
              <i className="fa-solid fa-wand-magic-sparkles" />
              <span>{t('dues.generateBtn', { month: fmtMonth(month) })}</span>
            </Button>
          </div>
        }
      />

      {/* Month Picker */}
      <div className="flex items-center justify-between gap-2 mb-5 bg-shaolin-dark border border-shaolin-gold/15 rounded-xl p-2">
        <Button
          variant="ghost"
          onClick={() => setMonth((m) => prevMonth(m))}
          aria-label={t('dues.prevMonth')}
          className="px-3 shrink-0"
        >
          <i className="fa-solid fa-chevron-left" />
        </Button>

        <div className="flex items-center justify-center gap-2 min-w-0 flex-1">
          <span className="hidden sm:inline text-base font-bold text-shaolin-gold truncate">{fmtMonth(month)}</span>
          <input
            type="month"
            aria-label={t('money.month')}
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
            className="min-w-0 w-44 shrink bg-shaolin-black border border-white/15 rounded-lg px-2 py-1.5 text-sm sm:text-xs text-shaolin-gold sm:text-gray-300 focus:outline-none focus:border-shaolin-gold"
          />
        </div>

        <Button
          variant="ghost"
          onClick={() => setMonth((m) => nextMonth(m))}
          aria-label={t('dues.nextMonth')}
          className="px-3 shrink-0"
        >
          <i className="fa-solid fa-chevron-right" />
        </Button>
      </div>

      {/* Totals + Progress */}
      <Card className="mb-5 space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <div>
            <div className="text-xs text-gray-400">{t('dues.expected')}</div>
            <div className="text-base sm:text-xl font-bold text-white tabular-nums mt-0.5">
              {fmtMoney(totals.expected)}
            </div>
          </div>
          <div>
            <div className="text-xs text-gray-400">{t('dues.collected')}</div>
            <div className="text-base sm:text-xl font-bold text-emerald-400 tabular-nums mt-0.5">
              {fmtMoney(totals.collected)}
            </div>
          </div>
          <div>
            <div className="text-xs text-gray-400">{t('dues.outstanding')}</div>
            <div className="text-base sm:text-xl font-bold text-red-400 tabular-nums mt-0.5">
              {fmtMoney(totals.outstanding)}
            </div>
          </div>
        </div>

        <div>
          <div className="h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
          <div className="text-xs text-gray-400 mt-1 text-right tabular-nums">
            {t('dues.collectionRate', { percent: fmtNum(percent) })}
          </div>
        </div>
      </Card>

      {/* Status Filter Chips */}
      <div className="flex flex-wrap gap-2 mb-5">
        {STATUS_FILTERS.map((st) => {
          const label = st === 'all' ? t('money.all') : t(`money.paidStatus.${st}`);
          return (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`min-h-11 px-3 rounded-full text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                statusFilter === st
                  ? 'bg-shaolin-gold text-shaolin-black border-shaolin-gold font-semibold'
                  : 'bg-shaolin-dark text-gray-300 border-white/15 hover:border-shaolin-gold/40'
              }`}
            >
              {label} ({fmtNum(statusCounts[st] || 0)})
            </button>
          );
        })}
      </div>

      {/* Student Dues List */}
      {duesQuery.isLoading ? (
        <QueryLoading />
      ) : duesQuery.isError ? (
        <QueryError error={duesQuery.error} onRetry={duesQuery.refetch} />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-file-invoice-dollar"
          title={t('dues.emptyTitle')}
          description={t('dues.emptyDesc')}
        />
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const phone = item.guardian_phone || item.phone;
            const canRemind =
              (item.status === 'unpaid' || item.status === 'partial') && Boolean(phone);
            const waUrl = canRemind
              ? buildReminderWaUrl({
                  phone,
                  name: item.name,
                  amount: item.balance > 0 ? item.balance : item.amount,
                  settings,
                  lang,
                })
              : '';
            const displayedFee = item.charge_id ? item.amount : item.monthly_fee;

            return (
              <Card key={item.student_id} className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar photoUrl={item.photo_url} studentId={item.student_id} name={item.name} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link
                          to={`/admin/khata/${item.party_id}`}
                          className="font-semibold text-white hover:text-shaolin-gold truncate"
                        >
                          {item.name}
                        </Link>
                        <span className="text-xs text-gray-400 tabular-nums">
                          #{fmtNum(item.sn)}
                        </span>
                        <Badge tone={STATUS_TONES[item.status] || 'default'}>
                          {t(`money.paidStatus.${item.status}`)}
                        </Badge>
                      </div>
                      <div className="text-xs text-gray-400 mt-0.5 tabular-nums">
                        {t('dues.feeLabel', { amount: fmtMoney(displayedFee) })}
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-[11px] text-gray-400">{t('dues.balanceLabel')}</div>
                    <MoneyText amount={item.balance} lang={lang} className="text-base font-bold" />
                  </div>
                </div>

                {/* Actions */}
                <div className="flex flex-wrap gap-2 pt-2 border-t border-white/10">
                  <Button
                    onClick={() => setPayItem(item)}
                    className="text-xs px-3 bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-600"
                  >
                    <i className="fa-solid fa-hand-holding-dollar" />
                    {t('dues.recordPayment')}
                  </Button>

                  {item.charge_id && (
                    <>
                      <Button
                        variant="secondary"
                        onClick={() => setEditAmtItem(item)}
                        className="text-xs px-3"
                      >
                        <i className="fa-solid fa-pen" />
                        {t('dues.editAmount')}
                      </Button>

                      <Button
                        variant="secondary"
                        onClick={() => setWaiveItem(item)}
                        className="text-xs px-3"
                      >
                        {item.waived ? t('dues.unwaive') : t('dues.waive')}
                      </Button>
                    </>
                  )}

                  {item.paused ? (
                    <Button
                      variant="secondary"
                      onClick={() => setResumeItem(item)}
                      className="text-xs px-3"
                    >
                      <i className="fa-solid fa-play" />
                      {t('dues.resume')}
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() => setPauseItem(item)}
                      className="text-xs px-3"
                    >
                      <i className="fa-solid fa-pause" />
                      {t('dues.pause')}
                    </Button>
                  )}

                  {waUrl && (
                    <a
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 text-xs font-medium"
                    >
                      <i className="fa-brands fa-whatsapp text-sm" />
                      <span>{t('dues.remind')}</span>
                    </a>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Modals */}
      {payItem && (
        <RecordPaymentModal
          key={`pay-${payItem.student_id}-${month}`}
          open={Boolean(payItem)}
          onClose={() => setPayItem(null)}
          item={payItem}
          month={month}
          onSaved={(txn) => {
            showToast(t('statement.entryAdded'));
            if (txn?.id) {
              setReceiptTarget({
                txnId: txn.id,
                partyId: txn.party_id ?? payItem.party_id,
              });
            }
          }}
        />
      )}

      {editAmtItem && (
        <EditChargeAmountModal
          key={`edit-${editAmtItem.charge_id}`}
          open={Boolean(editAmtItem)}
          onClose={() => setEditAmtItem(null)}
          item={editAmtItem}
          onSaved={() => showToast(t('money.updated'))}
        />
      )}

      {pauseItem && (
        <PauseModal
          key={`pause-${pauseItem.student_id}`}
          open={Boolean(pauseItem)}
          onClose={() => setPauseItem(null)}
          item={pauseItem}
          month={month}
          onSaved={() => showToast(t('money.updated'))}
        />
      )}

      <ConfirmDialog
        open={Boolean(waiveItem)}
        onClose={() => setWaiveItem(null)}
        onConfirm={() => waiveItem && waiveMut.mutate(waiveItem)}
        title={waiveItem?.waived ? t('dues.unwaive') : t('dues.waive')}
        message={
          waiveItem
            ? waiveItem.waived
              ? t('dues.unwaiveConfirm', { name: waiveItem.name, month: fmtMonth(month) })
              : t('dues.waiveConfirm', {
                  name: waiveItem.name,
                  month: fmtMonth(month),
                  amount: fmtMoney(waiveItem.amount),
                })
            : ''
        }
        confirmLabel={t('common.confirm')}
        cancelLabel={t('common.cancel')}
        tone="primary"
        loading={waiveMut.isPending}
      />

      <ConfirmDialog
        open={Boolean(resumeItem)}
        onClose={() => setResumeItem(null)}
        onConfirm={() => resumeItem && resumeMut.mutate(resumeItem)}
        title={t('dues.resume')}
        message={
          resumeItem
            ? t('dues.resumeConfirm', { name: resumeItem.name, month: fmtMonth(month) })
            : ''
        }
        confirmLabel={t('dues.resume')}
        cancelLabel={t('common.cancel')}
        tone="primary"
        loading={resumeMut.isPending}
      />

      {remindersOpen && (
        <RemindersSheet
          key={`reminders-${month}`}
          open={remindersOpen}
          onClose={() => setRemindersOpen(false)}
          items={reminderCandidates}
          month={month}
          settings={settings}
          lang={lang}
        />
      )}

      <ReceiptModal
        txnId={receiptTarget?.txnId}
        partyId={receiptTarget?.partyId}
        onClose={() => setReceiptTarget(null)}
      />
    </div>
  );
}
