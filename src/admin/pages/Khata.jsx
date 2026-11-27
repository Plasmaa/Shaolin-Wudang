import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  MoneyText,
  PageHeader,
} from '../components/ui.jsx';
import { getApiErrorMessage, invalidateMoneyQueries, qs } from '../money/helpers.js';
import { AlertError, QueryError, QueryLoading, Toast, useToast } from '../money/components.jsx';

const KINDS = ['all', 'student', 'customer', 'other'];

function AddPersonModal({ open, onClose, onCreated }) {
  const t = useT();
  const qc = useQueryClient();
  const [kind, setKind] = useState('customer');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const mutation = useMutation({
    mutationFn: (payload) => post('/parties', payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc);
      onCreated?.();
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    if (!name.trim()) return;
    mutation.mutate({
      kind,
      name: name.trim(),
      phone: phone.trim() || undefined,
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('khata.addPersonTitle')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="add-person-form" loading={mutation.isPending}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="add-person-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <span className="block text-sm font-medium text-gray-200 mb-1.5">
            {t('khata.kindLabel')}
          </span>
          <div className="grid grid-cols-2 gap-2">
            {['customer', 'other'].map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={`min-h-11 px-3 py-2 rounded-lg text-sm font-medium border transition-colors cursor-pointer ${
                  kind === k
                    ? 'bg-shaolin-gold/15 text-shaolin-gold border-shaolin-gold'
                    : 'bg-shaolin-black text-gray-300 border-white/15 hover:border-white/30'
                }`}
              >
                {t(`khata.kinds.${k}`)}
              </button>
            ))}
          </div>
        </div>

        <Field label={t('money.name')}>
          <Input
            required
            placeholder={t('khata.namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>

        <Field label={`${t('money.phone')} (${t('money.optional')})`}>
          <Input
            type="tel"
            placeholder={t('khata.phonePlaceholder')}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>

        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

export default function Khata() {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtDate } = useFmt();
  const { toast, showToast, clearToast } = useToast();

  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [addOpen, setAddOpen] = useState(false);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedQ(search.trim()), 200);
    return () => clearTimeout(id);
  }, [search]);

  const query = useQuery({
    queryKey: ['parties', kind, debouncedQ],
    queryFn: () =>
      get(
        `/parties${qs({
          kind: kind === 'all' ? '' : kind,
          q: debouncedQ,
        })}`,
      ),
    placeholderData: keepPreviousData,
  });

  const items = query.data?.items || [];
  const totals = query.data?.totals || { receivable: 0, advance: 0 };

  return (
    <div>
      <Toast toast={toast} onDismiss={clearToast} />

      <PageHeader
        title={t('khata.title')}
        subtitle={t('khata.subtitle')}
        actions={
          <Button onClick={() => setAddOpen(true)}>
            <i className="fa-solid fa-user-plus" />
            {t('khata.addPerson')}
          </Button>
        }
      />

      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 mb-5">
        <Card className="border-red-500/25 bg-red-500/5">
          <div className="text-xs font-medium text-gray-400">{t('khata.youWillGet')}</div>
          <div className="text-xl sm:text-2xl font-bold text-red-400 tabular-nums mt-1">
            {fmtMoney(totals.receivable)}
          </div>
        </Card>
        <Card className="border-emerald-500/25 bg-emerald-500/5">
          <div className="text-xs font-medium text-gray-400">{t('khata.youWillGive')}</div>
          <div className="text-xl sm:text-2xl font-bold text-emerald-400 tabular-nums mt-1">
            {fmtMoney(totals.advance)}
          </div>
        </Card>
      </div>

      {/* Search & Kind Filters */}
      <div className="space-y-3 mb-5">
        <div className="relative">
          <i className="fa-solid fa-magnifying-glass absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-500 text-sm" />
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('khata.searchPlaceholder')}
            className="pl-9"
          />
        </div>

        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`min-h-11 px-3.5 rounded-full text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                kind === k
                  ? 'bg-shaolin-gold text-shaolin-black border-shaolin-gold font-semibold'
                  : 'bg-shaolin-dark text-gray-300 border-white/15 hover:border-shaolin-gold/40'
              }`}
            >
              {t(`khata.kinds.${k}`)}
            </button>
          ))}
        </div>
      </div>

      {/* Party List */}
      {query.isLoading ? (
        <QueryLoading />
      ) : query.isError ? (
        <QueryError error={query.error} onRetry={query.refetch} />
      ) : items.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-book-open"
          title={t('khata.emptyTitle')}
          description={t('khata.emptyDesc')}
          action={
            <Button onClick={() => setAddOpen(true)}>
              <i className="fa-solid fa-user-plus" />
              {t('khata.addPerson')}
            </Button>
          }
        />
      ) : (
        <div className="space-y-2.5">
          {items.map((party) => {
            const bal = Number(party.balance || 0);
            const balLabel =
              bal > 0
                ? t('khata.youWillGet')
                : bal < 0
                  ? t('khata.youWillGive')
                  : t('khata.settled');

            return (
              <Link
                key={party.id}
                to={`/admin/khata/${party.id}`}
                className="flex items-center justify-between gap-3 p-3.5 sm:p-4 rounded-xl bg-shaolin-dark border border-shaolin-gold/15 hover:border-shaolin-gold/40 transition-colors min-h-[68px]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={party.name} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-white truncate">{party.name}</span>
                      <Badge tone={party.kind === 'student' ? 'gold' : 'default'}>
                        {t(`khata.kinds.${party.kind}`)}
                      </Badge>
                    </div>
                    <div className="text-xs text-gray-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {party.phone && <span className="tabular-nums">{party.phone}</span>}
                      <span>
                        {party.last_activity
                          ? t('khata.lastActivity', { date: fmtDate(party.last_activity) })
                          : t('khata.noActivity')}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <MoneyText amount={bal} lang={lang} className="text-base font-bold" />
                  <div className="text-[11px] text-gray-400 mt-0.5">{balLabel}</div>
                </div>
              </Link>
            );
          })}
        </div>
      )}

      {addOpen && (
        <AddPersonModal
          open={addOpen}
          onClose={() => setAddOpen(false)}
          onCreated={() => showToast(t('khata.personAdded'))}
        />
      )}
    </div>
  );
}
