import React, { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, post, put } from '../api.js';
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
  PageHeader,
  Select,
  Textarea,
} from '../components/ui.jsx';
import {
  PAYMENT_METHODS,
  categoryLabel,
  currentMonthDhaka,
  getApiErrorMessage,
  invalidateMoneyQueries,
  monthRange,
  prevMonth,
  qs,
  todayDhaka,
  useCategories,
} from '../money/helpers.js';
import { AlertError, QueryError, QueryLoading, Toast, useToast } from '../money/components.jsx';

const PRESETS = ['today', 'this_month', 'last_month', 'custom'];

function getPresetRange(preset) {
  const today = todayDhaka();
  const curMonth = currentMonthDhaka();
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'last_month') return monthRange(prevMonth(curMonth));
  return monthRange(curMonth);
}

function TxnModal({ open, onClose, direction, entry, categories, parties, onSaved, onDeleted }) {
  const t = useT();
  const { lang } = useLang();
  const qc = useQueryClient();
  const isEdit = Boolean(entry);
  const activeDir = entry ? entry.direction : direction;

  const dirCategories = useMemo(
    () => (categories || []).filter((c) => c.direction === activeDir),
    [categories, activeDir],
  );

  const defaultCat = useMemo(() => {
    if (entry?.category) return entry.category;
    if (activeDir === 'in') return 'other_in';
    const firstNonSystem = dirCategories.find((c) => !c.system);
    return firstNonSystem?.key || dirCategories[0]?.key || 'other_out';
  }, [entry, activeDir, dirCategories]);

  const [category, setCategory] = useState(defaultCat);
  const [amount, setAmount] = useState(entry ? String(entry.amount) : '');
  const [method, setMethod] = useState(entry?.method || 'cash');
  const [date, setDate] = useState(entry?.date || todayDhaka());
  const [partyId, setPartyId] = useState(entry?.party_id ? String(entry.party_id) : '');
  const [note, setNote] = useState(entry?.note || '');
  const [errMsg, setErrMsg] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const saveMut = useMutation({
    mutationFn: (payload) =>
      isEdit ? put(`/txns/${entry.id}`, payload) : post('/txns', payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId: partyId || entry?.party_id });
      onSaved?.(isEdit ? t('money.updated') : t('money.saved'));
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  const deleteMut = useMutation({
    mutationFn: () => del(`/txns/${entry.id}`),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { partyId: entry?.party_id });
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
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrMsg(t('money.errors.validation'));
      return;
    }
    saveMut.mutate({
      date,
      direction: activeDir,
      amount: amt,
      category,
      method,
      party_id: partyId ? Number(partyId) : undefined,
      note: note.trim() || (isEdit ? '' : undefined),
    });
  }

  const title = isEdit
    ? t('cashbook.editTitle')
    : activeDir === 'in'
      ? t('cashbook.addIncome')
      : t('cashbook.addExpense');

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={title}
        footer={
          <div className="flex items-center justify-between w-full gap-2">
            {isEdit ? (
              <Button
                variant="danger"
                onClick={() => setConfirmDelete(true)}
                disabled={saveMut.isPending || deleteMut.isPending}
              >
                <i className="fa-solid fa-trash" />
                {t('common.delete')}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onClose} disabled={saveMut.isPending}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" form="cashbook-txn-form" loading={saveMut.isPending}>
                {t('common.save')}
              </Button>
            </div>
          </div>
        }
      >
        <form id="cashbook-txn-form" onSubmit={handleSubmit} className="space-y-4">
          {entry?.sale_id && (
            <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
              {t('statement.linkedToSaleHint')}
            </div>
          )}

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
              {dirCategories.map((c) => (
                <option key={c.key} value={c.key}>
                  {lang === 'bn' && c.name_bn ? c.name_bn : c.name_en}
                </option>
              ))}
            </Select>
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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

          <Field label={t('cashbook.partyOptional')}>
            <Select value={partyId} onChange={(e) => setPartyId(e.target.value)}>
              <option value="">{t('cashbook.noParty')}</option>
              {(parties || []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({t(`khata.kinds.${p.kind}`)})
                </option>
              ))}
            </Select>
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

      {isEdit && (
        <ConfirmDialog
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => deleteMut.mutate()}
          title={t('common.delete')}
          message={t('cashbook.deleteConfirm')}
          confirmLabel={t('common.delete')}
          cancelLabel={t('common.cancel')}
          loading={deleteMut.isPending}
        />
      )}
    </>
  );
}

export default function Cashbook() {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtDate } = useFmt();
  const { toast, showToast, clearToast } = useToast();

  const [preset, setPreset] = useState('this_month');
  const [customFrom, setCustomFrom] = useState(() => getPresetRange('this_month').from);
  const [customTo, setCustomTo] = useState(() => getPresetRange('this_month').to);
  const [direction, setDirection] = useState('');
  const [category, setCategory] = useState('');
  const [method, setMethod] = useState('');
  const [modalState, setModalState] = useState(null); // { mode: 'add', direction } | { mode: 'edit', entry }

  const activeRange = useMemo(
    () => (preset === 'custom' ? { from: customFrom, to: customTo } : getPresetRange(preset)),
    [preset, customFrom, customTo],
  );

  const categoriesQuery = useCategories();
  const partiesQuery = useQuery({
    queryKey: ['parties', 'all', ''],
    queryFn: () => get('/parties'),
    staleTime: 60_000,
  });

  const txnsQuery = useQuery({
    queryKey: ['txns', activeRange.from, activeRange.to, direction, category, method],
    queryFn: () =>
      get(
        `/txns${qs({
          from: activeRange.from,
          to: activeRange.to,
          direction,
          category,
          method,
        })}`,
      ),
    placeholderData: keepPreviousData,
  });

  const categories = useMemo(() => categoriesQuery.data?.items || [], [categoriesQuery.data]);
  const parties = partiesQuery.data?.items || [];
  const items = useMemo(() => txnsQuery.data?.items || [], [txnsQuery.data]);
  const totals = txnsQuery.data?.totals || { in: 0, out: 0, net: 0 };
  const openingBalance = Number(txnsQuery.data?.opening_balance || 0);
  const isFiltered = Boolean(direction || category || method);

  const filterCategories = useMemo(() => {
    if (!direction) return categories;
    return categories.filter((c) => c.direction === direction);
  }, [categories, direction]);

  const dayGroups = useMemo(() => {
    if (items.length === 0) return [];
    const asc = items
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

    let running = isFiltered ? 0 : openingBalance;
    const balanceById = new Map();
    for (const tx of asc) {
      running += tx.direction === 'in' ? Number(tx.amount) : -Number(tx.amount);
      balanceById.set(tx.id, running);
    }

    const groupsMap = new Map();
    for (const tx of items) {
      let grp = groupsMap.get(tx.date);
      if (!grp) {
        grp = {
          date: tx.date,
          inTotal: 0,
          outTotal: 0,
          closingBalance: balanceById.get(tx.id) ?? 0,
          txns: [],
        };
        groupsMap.set(tx.date, grp);
      }
      if (tx.direction === 'in') grp.inTotal += Number(tx.amount);
      else grp.outTotal += Number(tx.amount);
      grp.txns.push({ ...tx, runningBalance: balanceById.get(tx.id) ?? 0 });
    }
    return Array.from(groupsMap.values());
  }, [items, openingBalance, isFiltered]);

  function handlePresetClick(p) {
    setPreset(p);
    if (p !== 'custom') {
      const r = getPresetRange(p);
      setCustomFrom(r.from);
      setCustomTo(r.to);
    }
  }

  return (
    <div>
      <Toast toast={toast} onDismiss={clearToast} />

      <PageHeader
        title={t('cashbook.title')}
        subtitle={t('cashbook.subtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => setModalState({ mode: 'add', direction: 'in' })}
              className="bg-emerald-600 text-white hover:bg-emerald-500 border-emerald-600"
            >
              <i className="fa-solid fa-plus" />
              {t('cashbook.addIncome')}
            </Button>
            <Button
              variant="danger"
              onClick={() => setModalState({ mode: 'add', direction: 'out' })}
            >
              <i className="fa-solid fa-minus" />
              {t('cashbook.addExpense')}
            </Button>
          </div>
        }
      />

      {/* Date Range Presets */}
      <div className="space-y-3 mb-5">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => handlePresetClick(p)}
              className={`min-h-11 px-3.5 rounded-full text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                preset === p
                  ? 'bg-shaolin-gold text-shaolin-black border-shaolin-gold font-semibold'
                  : 'bg-shaolin-dark text-gray-300 border-white/15 hover:border-shaolin-gold/40'
              }`}
            >
              {t(`cashbook.presets.${p}`)}
            </button>
          ))}
        </div>

        {preset === 'custom' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('money.from')}>
              <Input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
            </Field>
            <Field label={t('money.to')}>
              <Input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
              />
            </Field>
          </div>
        )}

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <Select
            aria-label={t('cashbook.direction')}
            value={direction}
            onChange={(e) => {
              setDirection(e.target.value);
              setCategory('');
            }}
          >
            <option value="">{t('cashbook.directions.all')}</option>
            <option value="in">{t('cashbook.directions.in')}</option>
            <option value="out">{t('cashbook.directions.out')}</option>
          </Select>

          <Select
            aria-label={t('money.category')}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">
              {t('money.category')}: {t('money.all')}
            </option>
            {filterCategories.map((c) => (
              <option key={c.key} value={c.key}>
                {lang === 'bn' && c.name_bn ? c.name_bn : c.name_en}
              </option>
            ))}
          </Select>

          <Select
            aria-label={t('money.method')}
            value={method}
            onChange={(e) => setMethod(e.target.value)}
          >
            <option value="">
              {t('money.method')}: {t('money.all')}
            </option>
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {t(`paymentMethods.${m}`)}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <Card>
          <div className="text-xs text-gray-400">{t('cashbook.openingBalance')}</div>
          <div className="text-lg sm:text-xl font-bold text-white tabular-nums mt-1">
            {fmtMoney(openingBalance)}
          </div>
        </Card>
        <Card className="border-emerald-500/25 bg-emerald-500/5">
          <div className="text-xs text-gray-400">{t('cashbook.totalIn')}</div>
          <div className="text-lg sm:text-xl font-bold text-emerald-400 tabular-nums mt-1">
            {fmtMoney(totals.in)}
          </div>
        </Card>
        <Card className="border-red-500/25 bg-red-500/5">
          <div className="text-xs text-gray-400">{t('cashbook.totalOut')}</div>
          <div className="text-lg sm:text-xl font-bold text-red-400 tabular-nums mt-1">
            {fmtMoney(totals.out)}
          </div>
        </Card>
        <Card>
          <div className="text-xs text-gray-400">{t('cashbook.net')}</div>
          <div
            className={`text-lg sm:text-xl font-bold tabular-nums mt-1 ${
              totals.net >= 0 ? 'text-emerald-400' : 'text-red-400'
            }`}
          >
            {fmtMoney(totals.net)}
          </div>
        </Card>
      </div>

      {/* Day-grouped List */}
      {txnsQuery.isLoading ? (
        <QueryLoading />
      ) : txnsQuery.isError ? (
        <QueryError error={txnsQuery.error} onRetry={txnsQuery.refetch} />
      ) : dayGroups.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-money-bill-transfer"
          title={t('cashbook.emptyTitle')}
          description={t('cashbook.emptyDesc')}
        />
      ) : (
        <div className="space-y-4">
          {dayGroups.map((grp) => (
            <div
              key={grp.date}
              className="rounded-xl border border-shaolin-gold/15 bg-shaolin-dark overflow-hidden"
            >
              {/* Day Header */}
              <div className="px-4 py-2.5 bg-white/5 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-shaolin-gold text-sm">
                  {fmtDate(grp.date)}
                </span>
                <div className="flex flex-wrap items-center gap-3 tabular-nums">
                  {grp.inTotal > 0 && (
                    <span className="text-emerald-400">
                      {t('cashbook.dayIn')}: +{fmtMoney(grp.inTotal)}
                    </span>
                  )}
                  {grp.outTotal > 0 && (
                    <span className="text-red-400">
                      {t('cashbook.dayOut')}: -{fmtMoney(grp.outTotal)}
                    </span>
                  )}
                  <span className="text-gray-200 font-medium">
                    {t('cashbook.dayBal')}: {fmtMoney(grp.closingBalance)}
                  </span>
                </div>
              </div>

              {/* Day Transactions */}
              <div className="divide-y divide-white/10">
                {grp.txns.map((tx) => {
                  const isIn = tx.direction === 'in';
                  const catName = categoryLabel(categories, tx.category, lang, t);
                  return (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() => setModalState({ mode: 'edit', entry: tx })}
                      className="w-full text-left px-4 py-3 hover:bg-white/5 transition-colors flex items-center justify-between gap-3 cursor-pointer min-h-[60px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-white">{catName}</span>
                          <Badge tone="default">{t(`paymentMethods.${tx.method}`)}</Badge>
                          {tx.party_name && (
                            <span className="text-xs text-shaolin-gold truncate">
                              {tx.party_name}
                            </span>
                          )}
                        </div>
                        {tx.note && (
                          <p className="text-xs text-gray-400 mt-0.5 break-words">{tx.note}</p>
                        )}
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className={`text-sm sm:text-base font-bold tabular-nums ${
                            isIn ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {isIn ? '+' : '-'}
                          {fmtMoney(tx.amount)}
                        </div>
                        <div className="text-[11px] text-gray-400 tabular-nums mt-0.5">
                          {t('cashbook.dayBal')}: {fmtMoney(tx.runningBalance)}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {modalState && (
        <TxnModal
          key={modalState.entry ? `edit-${modalState.entry.id}` : `add-${modalState.direction}`}
          open={Boolean(modalState)}
          onClose={() => setModalState(null)}
          direction={modalState.direction}
          entry={modalState.entry}
          categories={categories}
          parties={parties}
          onSaved={(msg) => showToast(msg)}
          onDeleted={() => showToast(t('money.deleted'))}
        />
      )}
    </div>
  );
}
