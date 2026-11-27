import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, post } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import {
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Spinner,
} from '../components/ui.jsx';
import { todayDhaka } from '../students/dates.js';

export default function StudentBeltsTab({ student, promotions = [] }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtDate } = useFmt();
  const queryClient = useQueryClient();

  const [promoteOpen, setPromoteOpen] = useState(false);
  const [beltId, setBeltId] = useState('');
  const [date, setDate] = useState(() => todayDhaka());
  const [note, setNote] = useState('');
  const [chargeFee, setChargeFee] = useState(false);
  const [feeAmount, setFeeAmount] = useState('0');
  const [formError, setFormError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);

  const beltsQuery = useQuery({
    queryKey: ['belts'],
    queryFn: () => get('/belts'),
  });

  const belts = useMemo(() => beltsQuery.data?.items || [], [beltsQuery.data]);

  const promoteMutation = useMutation({
    mutationFn: (payload) => post(`/students/${student.id}/promote`, payload),
    onSuccess: () => {
      setPromoteOpen(false);
      queryClient.invalidateQueries({ queryKey: ['student', String(student.id)] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['belts'] });
      queryClient.invalidateQueries({ queryKey: ['party', String(student.party_id)] });
      queryClient.invalidateQueries({ queryKey: ['parties'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => {
      setFormError(err?.message || t('common.error'));
    },
  });

  const deletePromoMutation = useMutation({
    mutationFn: (promoId) => del(`/promotions/${promoId}`),
    onSuccess: () => {
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: ['student', String(student.id)] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['belts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
  });

  function openPromoteModal() {
    let defaultBelt = belts[0];
    if (student.belt?.id && belts.length > 0) {
      const idx = belts.findIndex((b) => b.id === student.belt.id);
      if (idx >= 0 && idx + 1 < belts.length) {
        defaultBelt = belts[idx + 1];
      } else if (idx >= 0) {
        defaultBelt = belts[idx];
      }
    }
    const fee = Number(defaultBelt?.grading_fee ?? 0);
    setBeltId(defaultBelt ? String(defaultBelt.id) : '');
    setDate(todayDhaka());
    setNote('');
    setChargeFee(fee > 0);
    setFeeAmount(String(fee));
    setFormError('');
    setPromoteOpen(true);
  }

  function handleBeltSelect(nextId) {
    setBeltId(nextId);
    const chosen = belts.find((b) => String(b.id) === String(nextId));
    const fee = Number(chosen?.grading_fee ?? 0);
    setFeeAmount(String(fee));
    setChargeFee(fee > 0);
  }

  function handlePromoteSubmit(e) {
    e.preventDefault();
    if (!beltId) return;
    setFormError('');
    promoteMutation.mutate({
      belt_id: Number(beltId),
      date,
      note: note.trim() || undefined,
      charge_fee: chargeFee,
      fee_amount: chargeFee ? Number(feeAmount || 0) : undefined,
    });
  }

  const orderedPromotions = useMemo(() => {
    return [...promotions].sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return (b.id ?? 0) - (a.id ?? 0);
    });
  }, [promotions]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-shaolin-gold">
          {t('students.beltsTab.history')}
        </h3>
        <Button variant="primary" onClick={openPromoteModal} disabled={belts.length === 0}>
          <i className="fa-solid fa-award" />
          {t('students.beltsTab.promote')}
        </Button>
      </div>

      {beltsQuery.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : orderedPromotions.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-award"
          title={t('students.beltsTab.noPromotions')}
        />
      ) : (
        <div className="space-y-2.5">
          {orderedPromotions.map((promo) => {
            const name = lang === 'bn' ? promo.name_bn || promo.name_en : promo.name_en;
            return (
              <Card key={promo.id} className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    aria-hidden="true"
                    className="w-8 h-8 rounded-full border border-white/25 shrink-0"
                    style={{ backgroundColor: promo.color_hex || '#ffffff' }}
                  />
                  <div className="min-w-0">
                    <div className="font-semibold text-white truncate">{name}</div>
                    <div className="text-xs text-gray-400">{fmtDate(promo.date)}</div>
                    {promo.note && <div className="text-xs text-gray-300 mt-0.5">{promo.note}</div>}
                  </div>
                </div>

                <Button
                  variant="ghost"
                  onClick={() => setDeleteTarget(promo)}
                  aria-label={t('common.delete')}
                  className="px-3 min-w-11 text-red-400 hover:text-red-300 shrink-0"
                >
                  <i className="fa-solid fa-trash" />
                </Button>
              </Card>
            );
          })}
        </div>
      )}

      {/* Promote Modal */}
      <Modal
        open={promoteOpen}
        onClose={() => setPromoteOpen(false)}
        title={t('students.beltsTab.promoteTitle')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPromoteOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="promote-form" loading={promoteMutation.isPending}>
              {t('students.beltsTab.promote')}
            </Button>
          </>
        }
      >
        <form id="promote-form" onSubmit={handlePromoteSubmit} className="space-y-4">
          <Field label={t('students.beltsTab.selectBelt')}>
            <Select required value={beltId} onChange={(e) => handleBeltSelect(e.target.value)}>
              {belts.map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {lang === 'bn' ? b.name_bn || b.name_en : b.name_en}
                </option>
              ))}
            </Select>
          </Field>

          <Field label={t('students.beltsTab.date')}>
            <Input
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>

          <Field label={t('students.beltsTab.note')}>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>

          <label className="flex items-center gap-3 min-h-11 px-3 py-2 rounded-lg bg-shaolin-black border border-white/10 cursor-pointer">
            <input
              type="checkbox"
              checked={chargeFee}
              onChange={(e) => setChargeFee(e.target.checked)}
              className="w-5 h-5 accent-shaolin-gold"
            />
            <span className="text-sm text-gray-200">{t('students.beltsTab.chargeFee')}</span>
          </label>

          {chargeFee && (
            <Field label={t('students.beltsTab.feeAmount')}>
              <Input
                type="number"
                min="0"
                step="1"
                required
                value={feeAmount}
                onChange={(e) => setFeeAmount(e.target.value)}
              />
            </Field>
          )}

          {formError && <p className="text-sm text-red-400">{formError}</p>}
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deletePromoMutation.mutate(deleteTarget.id)}
        title={t('students.beltsTab.deletePromoTitle')}
        message={t('students.beltsTab.deletePromoMsg')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deletePromoMutation.isPending}
      />
    </div>
  );
}
