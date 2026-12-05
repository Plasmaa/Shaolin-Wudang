import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, post, put } from '../api.js';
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
  Select,
  Textarea,
} from '../components/ui.jsx';
import {
  CHARGE_CATEGORIES,
  PAYMENT_METHODS,
  buildReminderWaUrl,
  categoryLabel,
  currentMonthDhaka,
  getApiErrorMessage,
  invalidateMoneyQueries,
  todayDhaka,
  useCategories,
  useSettings,
} from '../money/helpers.js';
import { AlertError, QueryError, QueryLoading, Toast, useToast } from '../money/components.jsx';
import ReceiptModal from '../components/ReceiptModal.jsx';

function EditPartyModal({ open, onClose, party, onUpdated, onDeleted }) {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState(party.name || '');
  const [phone, setPhone] = useState(party.phone || '');
  const [errMsg, setErrMsg] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const updateMut = useMutation({
    mutationFn: (body) => put(`/parties/${party.id}`, body),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId: party.id });
      onUpdated?.();
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  const deleteMut = useMutation({
    mutationFn: () => del(`/parties/${party.id}`),
    onSuccess: () => {
      invalidateMoneyQueries(qc);
      onDeleted?.();
    },
    onError: (err) => {
      setConfirmDelete(false);
      setErrMsg(getApiErrorMessage(err, t));
    },
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    if (!name.trim()) return;
    updateMut.mutate({ name: name.trim(), phone: phone.trim() || '' });
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={t('statement.editParty')}
        footer={
          <div className="flex items-center justify-between w-full gap-2">
            <Button
              variant="danger"
              onClick={() => setConfirmDelete(true)}
              disabled={updateMut.isPending || deleteMut.isPending}
            >
              <i className="fa-solid fa-trash" />
              {t('common.delete')}
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onClose} disabled={updateMut.isPending}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form="edit-party-form" loading={updateMut.isPending}>
                {t('common.save')}
              </Button>
            </div>
          </div>
        }
      >
        <form id="edit-party-form" onSubmit={handleSubmit} className="space-y-4">
          <Field label={t('money.name')}>
            <Input required value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('money.phone')}>
            <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <AlertError message={errMsg} />
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteMut.mutate()}
        title={t('statement.deleteParty')}
        message={t('statement.deletePartyConfirm', { name: party.name })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleteMut.isPending}
      />
    </>
  );
}

function YouGaveModal({ open, onClose, party, onSaved }) {
  const t = useT();
  const qc = useQueryClient();
  const [mode, setMode] = useState('credit'); // 'credit' (POST /charges) | 'cash' (POST /txns out)
  const [category, setCategory] = useState('other');
  const [month, setMonth] = useState(currentMonthDhaka());
  const [method, setMethod] = useState('cash');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayDhaka());
  const [note, setNote] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const mutation = useMutation({
    mutationFn: (payload) =>
      mode === 'credit' ? post('/charges', payload) : post('/txns', payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId: party.id });
      onSaved?.();
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    const amt = Math.round(Number(amount));
    if (!Number.isFinite(amt) || (mode === 'credit' ? amt < 0 : amt <= 0)) {
      setErrMsg(t('money.errors.validation'));
      return;
    }

    if (mode === 'credit') {
      mutation.mutate({
        party_id: party.id,
        date,
        amount: amt,
        category,
        month: category === 'tuition' ? month : undefined,
        note: note.trim() || undefined,
      });
    } else {
      mutation.mutate({
        party_id: party.id,
        date,
        direction: 'out',
        amount: amt,
        category: 'given',
        method,
        note: note.trim() || undefined,
      });
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('statement.youGaveTitle')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            type="submit"
            form="you-gave-form"
            loading={mutation.isPending}
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="you-gave-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <span className="block text-sm font-medium text-gray-200 mb-1.5">
            {t('statement.giveModeLabel')}
          </span>
          <div className="grid grid-cols-2 gap-2">
            {[
              { id: 'credit', label: t('statement.creditDue') },
              { id: 'cash', label: t('statement.cashGiven') },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setMode(opt.id);
                  setErrMsg('');
                }}
                className={`min-h-11 px-3 py-2 rounded-lg text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                  mode === opt.id
                    ? 'bg-red-500/20 text-red-300 border-red-500'
                    : 'bg-shaolin-black text-gray-300 border-white/15 hover:border-white/30'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-400 mt-1.5">
            {mode === 'credit' ? t('statement.creditDueHint') : t('statement.cashGivenHint')}
          </p>
        </div>

        <Field label={t('money.amount')}>
          <Input
            type="number"
            inputMode="numeric"
            min={mode === 'credit' ? 0 : 1}
            step="1"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0"
          />
        </Field>

        {mode === 'credit' ? (
          <>
            <Field label={t('money.category')}>
              <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                {CHARGE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`money.chargeCategories.${c}`)}
                  </option>
                ))}
              </Select>
            </Field>

            {category === 'tuition' && (
              <Field label={t('money.month')}>
                <Input
                  type="month"
                  required
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                />
              </Field>
            )}
          </>
        ) : (
          <Field label={t('money.method')}>
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`paymentMethods.${m}`)}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <Field label={t('money.date')}>
          <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>

        <Field label={t('money.note')}>
          <Textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('money.notePlaceholder')}
          />
        </Field>

        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

function YouGotModal({ open, onClose, party, categories, onSaved }) {
  const t = useT();
  const { lang } = useLang();
  const qc = useQueryClient();
  const inCategories = (categories || []).filter((c) => c.direction === 'in');
  const defaultCat = party.kind === 'student' ? 'tuition' : 'payment';

  const [category, setCategory] = useState(defaultCat);
  const [method, setMethod] = useState('cash');
  const [amount, setAmount] = useState(party.balance > 0 ? String(party.balance) : '');
  const [date, setDate] = useState(todayDhaka());
  const [note, setNote] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const mutation = useMutation({
    mutationFn: (payload) => post('/txns', payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId: party.id });
      onSaved?.();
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
      party_id: party.id,
      date,
      direction: 'in',
      amount: amt,
      category,
      method,
      note: note.trim() || undefined,
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('statement.youGotTitle')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form="you-got-form"
            loading={mutation.isPending}
            className="bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-600"
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="you-got-form" onSubmit={handleSubmit} className="space-y-4">
        <Field label={t('money.amount')}>
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            step="1"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0"
          />
        </Field>

        <Field label={t('money.category')}>
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            {inCategories.length > 0 ? (
              inCategories.map((c) => (
                <option key={c.key} value={c.key}>
                  {lang === 'bn' && c.name_bn ? c.name_bn : c.name_en}
                </option>
              ))
            ) : (
              <>
                <option value="payment">{t('money.chargeCategories.other')}</option>
                <option value="tuition">{t('money.chargeCategories.tuition')}</option>
              </>
            )}
          </Select>
        </Field>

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

        <Field label={t('money.note')}>
          <Textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('money.notePlaceholder')}
          />
        </Field>

        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

function EditEntryModal({ open, onClose, entry, partyId, isStudent, onOpenReceipt, onSaved, onDeleted }) {
  const t = useT();
  const qc = useQueryClient();
  const isCharge = entry.type === 'charge';

  const [amount, setAmount] = useState(String(entry.amount ?? ''));
  const [date, setDate] = useState(entry.date || todayDhaka());
  const [method, setMethod] = useState(entry.method || 'cash');
  const [waived, setWaived] = useState(Boolean(entry.waived));
  const [note, setNote] = useState(entry.note || '');
  const [errMsg, setErrMsg] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const updateMut = useMutation({
    mutationFn: (payload) =>
      isCharge ? put(`/charges/${entry.id}`, payload) : put(`/txns/${entry.id}`, payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId });
      onSaved?.();
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  const deleteMut = useMutation({
    mutationFn: () =>
      isCharge ? del(`/charges/${entry.id}`) : del(`/txns/${entry.id}`),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId });
      onDeleted?.();
      onClose();
    },
    onError: (err) => {
      setConfirmDelete(false);
      setErrMsg(getApiErrorMessage(err, t));
    },
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    const amt = Math.round(Number(amount));
    if (!Number.isFinite(amt) || (isCharge ? amt < 0 : amt <= 0)) {
      setErrMsg(t('money.errors.validation'));
      return;
    }

    if (isCharge) {
      updateMut.mutate({
        amount: amt,
        date,
        note: note.trim(),
        waived,
      });
    } else {
      updateMut.mutate({
        amount: amt,
        date,
        method,
        note: note.trim(),
      });
    }
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={isCharge ? t('statement.editCharge') : t('statement.editTxn')}
        footer={
          <div className="flex items-center justify-between w-full gap-2">
            <Button
              variant="danger"
              onClick={() => setConfirmDelete(true)}
              disabled={updateMut.isPending || deleteMut.isPending}
            >
              <i className="fa-solid fa-trash" />
              {t('common.delete')}
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onClose} disabled={updateMut.isPending}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form="edit-entry-form" loading={updateMut.isPending}>
                {t('common.save')}
              </Button>
            </div>
          </div>
        }
      >
        <form id="edit-entry-form" onSubmit={handleSubmit} className="space-y-4">
          {!isCharge && entry.effect === 'credit' && isStudent && (
            <Button
              variant="secondary"
              onClick={() => onOpenReceipt?.(entry.id)}
              className="w-full border-shaolin-gold/40 text-shaolin-gold"
            >
              <i className="fa-solid fa-receipt" />
              {t('receipt.viewReceipt')}
            </Button>
          )}

          {entry.sale_id && (
            <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
              {t('statement.linkedToSaleHint')}
            </div>
          )}

          <Field label={t('money.amount')}>
            <Input
              type="number"
              inputMode="numeric"
              min={isCharge ? 0 : 1}
              step="1"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>

          {!isCharge && (
            <Field label={t('money.method')}>
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`paymentMethods.${m}`)}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <Field label={t('money.date')}>
            <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>

          {isCharge && (
            <label className="flex items-center gap-3 min-h-11 px-3 py-2 rounded-lg bg-shaolin-black border border-white/15 cursor-pointer">
              <input
                type="checkbox"
                checked={waived}
                onChange={(e) => setWaived(e.target.checked)}
                className="w-4 h-4 accent-shaolin-gold"
              />
              <span className="text-sm text-gray-200">{t('statement.waiveToggle')}</span>
            </label>
          )}

          <Field label={t('money.note')}>
            <Textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('money.notePlaceholder')}
            />
          </Field>

          <AlertError message={errMsg} />
        </form>
      </Modal>

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteMut.mutate()}
        title={t('statement.deleteEntry')}
        message={t('statement.deleteEntryConfirm')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleteMut.isPending}
      />
    </>
  );
}

export default function PartyStatement() {
  const { partyId } = useParams();
  const navigate = useNavigate();
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtDate, fmtMonth } = useFmt();
  const { toast, showToast, clearToast } = useToast();

  const bottomRef = useRef(null);
  const [editPartyOpen, setEditPartyOpen] = useState(false);
  const [gaveOpen, setGaveOpen] = useState(false);
  const [gotOpen, setGotOpen] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState(null);
  const [receiptTxnId, setReceiptTxnId] = useState(null);

  const statementQuery = useQuery({
    queryKey: ['party', String(partyId)],
    queryFn: () => get(`/parties/${partyId}/statement`),
    enabled: Boolean(partyId),
  });

  const categoriesQuery = useCategories();
  const settingsQuery = useSettings();

  const party = statementQuery.data?.party;
  const entries = statementQuery.data?.entries || [];
  const categories = categoriesQuery.data?.items || [];
  const settings = settingsQuery.data?.settings || {};

  useEffect(() => {
    if (entries.length > 0 && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [entries.length, partyId]);

  if (statementQuery.isLoading) {
    return <QueryLoading />;
  }

  if (statementQuery.isError || !party) {
    return (
      <div className="space-y-4">
        <Link
          to="/admin/khata"
          className="inline-flex items-center gap-2 text-sm text-gray-300 hover:text-shaolin-gold min-h-11"
        >
          <i className="fa-solid fa-arrow-left" />
          {t('statement.backToKhata')}
        </Link>
        <QueryError error={statementQuery.error} onRetry={statementQuery.refetch} />
      </div>
    );
  }

  const bal = Number(party.balance || 0);
  const waUrl =
    bal > 0 && party.phone
      ? buildReminderWaUrl({
          phone: party.phone,
          name: party.name,
          amount: bal,
          settings,
          lang,
        })
      : '';

  return (
    <div className="pb-24 md:pb-24">
      <Toast toast={toast} onDismiss={clearToast} />

      {/* Top Navigation Row */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <Link
          to="/admin/khata"
          className="inline-flex items-center gap-2 text-sm text-gray-300 hover:text-shaolin-gold min-h-11 px-1"
        >
          <i className="fa-solid fa-arrow-left" />
          <span>{t('statement.backToKhata')}</span>
        </Link>
        <div className="flex items-center gap-1.5">
          {party.kind === 'student' && party.student_id && (
            <Link
              to={`/admin/students/${party.student_id}`}
              className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg bg-shaolin-dark border border-shaolin-gold/30 text-xs font-medium text-shaolin-gold hover:bg-neutral-800"
            >
              <i className="fa-solid fa-user-graduate" />
              <span>{t('statement.viewStudent')}</span>
            </Link>
          )}
          <Button
            variant="secondary"
            onClick={() => setEditPartyOpen(true)}
            aria-label={t('statement.editParty')}
            className="px-3"
          >
            <i className="fa-solid fa-pen" />
          </Button>
        </div>
      </div>

      {/* Party Header Card */}
      <Card className="mb-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Avatar name={party.name} size="lg" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg sm:text-xl font-bold text-white truncate">{party.name}</h1>
                <Badge tone={party.kind === 'student' ? 'gold' : 'default'}>
                  {t(`khata.kinds.${party.kind}`)}
                </Badge>
              </div>
              {party.phone ? (
                <div className="text-sm text-gray-400 tabular-nums mt-0.5">{party.phone}</div>
              ) : (
                <div className="text-xs text-gray-500 mt-0.5">{t('money.noPhone')}</div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-white/10">
            <div className="sm:text-right">
              <div className="text-xs text-gray-400">
                {bal > 0
                  ? t('khata.youWillGet')
                  : bal < 0
                    ? t('khata.youWillGive')
                    : t('khata.settled')}
              </div>
              <MoneyText amount={bal} lang={lang} className="text-xl font-bold" />
            </div>

            <div className="flex items-center gap-2">
              {party.phone && (
                <a
                  href={`tel:${party.phone}`}
                  className="inline-flex items-center justify-center gap-1.5 min-h-11 min-w-11 px-3 rounded-lg bg-shaolin-black border border-white/15 text-gray-200 hover:border-shaolin-gold text-sm"
                  aria-label={t('statement.call')}
                >
                  <i className="fa-solid fa-phone" />
                  <span className="hidden sm:inline">{t('statement.call')}</span>
                </a>
              )}
              {waUrl && (
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 min-h-11 px-3 rounded-lg bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 text-sm font-medium"
                >
                  <i className="fa-brands fa-whatsapp text-base" />
                  <span>{t('statement.remind')}</span>
                </a>
              )}
            </div>
          </div>
        </div>
      </Card>

      {/* Entries Timeline (oldest -> newest) */}
      {entries.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-receipt"
          title={t('statement.emptyTitle')}
          description={t('statement.emptyDesc')}
        />
      ) : (
        <div className="space-y-3">
          {entries.map((entry) => {
            const isDebit = entry.effect === 'debit';
            const isWaived = Boolean(entry.waived);
            const catLabel = categoryLabel(categories, entry.category, lang, t);
            const paidTone =
              entry.paid_status === 'paid'
                ? 'green'
                : entry.paid_status === 'partial'
                  ? 'yellow'
                  : 'red';

            return (
              <div
                key={`${entry.type}-${entry.id}`}
                className={`flex ${isDebit ? 'justify-start' : 'justify-end'}`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedEntry(entry)}
                  className={`w-full max-w-[90%] sm:max-w-[75%] text-left p-3.5 rounded-xl border transition-colors cursor-pointer min-h-11 ${
                    isDebit
                      ? 'bg-red-500/5 border-red-500/25 hover:border-red-400/50'
                      : 'bg-emerald-500/5 border-emerald-500/25 hover:border-emerald-400/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-medium text-white">{catLabel}</span>
                        {entry.month && (
                          <Badge tone="gold">{fmtMonth(entry.month)}</Badge>
                        )}
                        {entry.type === 'txn' && entry.method && (
                          <Badge tone="default">{t(`paymentMethods.${entry.method}`)}</Badge>
                        )}
                        {entry.type === 'charge' && isWaived && (
                          <Badge tone="default">{t('money.paidStatus.waived')}</Badge>
                        )}
                        {entry.type === 'charge' && !isWaived && entry.paid_status && (
                          <Badge tone={paidTone}>
                            {t(`money.paidStatus.${entry.paid_status}`)}
                          </Badge>
                        )}
                      </div>
                      {entry.note && (
                        <p className="text-xs text-gray-300 mt-1 break-words">{entry.note}</p>
                      )}
                    </div>

                    <div
                      className={`text-base sm:text-lg font-bold tabular-nums shrink-0 ${
                        isDebit ? 'text-red-400' : 'text-emerald-400'
                      } ${isWaived ? 'line-through opacity-60' : ''}`}
                    >
                      {isDebit ? '-' : '+'}
                      {fmtMoney(entry.amount)}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-white/10 text-[11px] text-gray-400">
                    <span>{fmtDate(entry.date)}</span>
                    <span className="tabular-nums">
                      {t('statement.runningBalance', {
                        amount: fmtMoney(entry.running_balance),
                      })}
                    </span>
                  </div>
                </button>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>
      )}

      {/* Fixed Bottom Action Bar */}
      <div className="fixed bottom-14 md:bottom-0 left-0 right-0 md:left-60 z-30 bg-shaolin-dark border-t border-shaolin-gold/20 px-4 py-2.5">
        <div className="max-w-6xl mx-auto grid grid-cols-2 gap-3">
          <Button
            variant="danger"
            onClick={() => setGaveOpen(true)}
            className="w-full min-h-12 text-sm sm:text-base"
          >
            <i className="fa-solid fa-arrow-up-right-from-square" />
            {t('statement.youGave')}
          </Button>
          <Button
            onClick={() => setGotOpen(true)}
            className="w-full min-h-12 text-sm sm:text-base bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-600 font-semibold"
          >
            <i className="fa-solid fa-arrow-down-left" />
            {t('statement.youGot')}
          </Button>
        </div>
      </div>

      {/* Modals */}
      {editPartyOpen && (
        <EditPartyModal
          key={`party-${party.id}`}
          open={editPartyOpen}
          onClose={() => setEditPartyOpen(false)}
          party={party}
          onUpdated={() => showToast(t('money.updated'))}
          onDeleted={() => navigate('/admin/khata', { replace: true })}
        />
      )}

      {gaveOpen && (
        <YouGaveModal
          key={`gave-${party.id}`}
          open={gaveOpen}
          onClose={() => setGaveOpen(false)}
          party={party}
          onSaved={() => showToast(t('statement.entryAdded'))}
        />
      )}

      {gotOpen && (
        <YouGotModal
          key={`got-${party.id}`}
          open={gotOpen}
          onClose={() => setGotOpen(false)}
          party={party}
          categories={categories}
          onSaved={() => showToast(t('statement.entryAdded'))}
        />
      )}

      {selectedEntry && (
        <EditEntryModal
          key={`entry-${selectedEntry.type}-${selectedEntry.id}`}
          open={Boolean(selectedEntry)}
          onClose={() => setSelectedEntry(null)}
          entry={selectedEntry}
          partyId={party.id}
          isStudent={party.kind === 'student'}
          onOpenReceipt={(entryId) => {
            setSelectedEntry(null);
            setReceiptTxnId(entryId);
          }}
          onSaved={() => showToast(t('money.updated'))}
          onDeleted={() => showToast(t('money.deleted'))}
        />
      )}

      <ReceiptModal
        txnId={receiptTxnId}
        partyId={party.id}
        onClose={() => setReceiptTxnId(null)}
      />
    </div>
  );
}
