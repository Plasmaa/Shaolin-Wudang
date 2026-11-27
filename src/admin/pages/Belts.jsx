import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
  Spinner,
} from '../components/ui.jsx';

const EMPTY_BELT = {
  name_en: '',
  name_bn: '',
  color_hex: '#f5f5f5',
  grading_fee: '0',
};

export default function Belts() {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtNum } = useFmt();
  const queryClient = useQueryClient();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingBelt, setEditingBelt] = useState(null);
  const [form, setForm] = useState(EMPTY_BELT);
  const [formError, setFormError] = useState('');

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');

  const beltsQuery = useQuery({
    queryKey: ['belts'],
    queryFn: () => get('/belts'),
  });

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }) => (id ? put(`/belts/${id}`, payload) : post('/belts', payload)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['belts'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      setModalOpen(false);
    },
    onError: (err) => {
      setFormError(err?.message || t('common.error'));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => del(`/belts/${id}`),
    onSuccess: () => {
      setDeleteTarget(null);
      setDeleteError('');
      queryClient.invalidateQueries({ queryKey: ['belts'] });
    },
    onError: (err) => {
      setDeleteTarget(null);
      if (err?.code === 'in_use' || err?.status === 409) {
        setDeleteError(t('belts.inUseError'));
      } else {
        setDeleteError(err?.message || t('common.error'));
      }
    },
  });

  const reorderMutation = useMutation({
    mutationFn: (ids) => put('/belts/order', { ids }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['belts'] });
    },
  });

  const belts = beltsQuery.data?.items || [];

  function openAdd() {
    setEditingBelt(null);
    setForm(EMPTY_BELT);
    setFormError('');
    setModalOpen(true);
  }

  function openEdit(belt) {
    setEditingBelt(belt);
    setForm({
      name_en: belt.name_en || '',
      name_bn: belt.name_bn || '',
      color_hex: belt.color_hex || '#ffffff',
      grading_fee: String(belt.grading_fee ?? 0),
    });
    setFormError('');
    setModalOpen(true);
  }

  function handleSave(e) {
    e.preventDefault();
    setFormError('');
    saveMutation.mutate({
      id: editingBelt?.id,
      payload: {
        name_en: form.name_en.trim(),
        name_bn: form.name_bn.trim(),
        color_hex: form.color_hex || '#ffffff',
        grading_fee: Number(form.grading_fee || 0),
      },
    });
  }

  function moveBelt(index, delta) {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= belts.length || reorderMutation.isPending) return;
    const ids = belts.map((b) => b.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(nextIndex, 0, moved);
    reorderMutation.mutate(ids);
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('belts.title')}
        subtitle={t('belts.subtitle')}
        actions={
          <Button variant="primary" onClick={openAdd}>
            <i className="fa-solid fa-plus" />
            {t('belts.addBelt')}
          </Button>
        }
      />

      {deleteError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3"
        >
          <span>{deleteError}</span>
          <button
            type="button"
            onClick={() => setDeleteError('')}
            className="text-red-300 hover:text-white min-h-8 min-w-8 cursor-pointer"
            aria-label={t('common.close')}
          >
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
      )}

      {beltsQuery.isLoading ? (
        <div className="flex justify-center py-12">
          <Spinner size="lg" />
        </div>
      ) : beltsQuery.isError ? (
        <Card className="text-center py-8 space-y-3">
          <p className="text-sm text-red-400">{t('common.error')}</p>
          <Button variant="secondary" onClick={() => beltsQuery.refetch()}>
            {t('common.confirm')}
          </Button>
        </Card>
      ) : belts.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-award"
          title={t('belts.emptyTitle')}
          description={t('belts.emptyDesc')}
          action={
            <Button variant="primary" onClick={openAdd}>
              <i className="fa-solid fa-plus" />
              {t('belts.addBelt')}
            </Button>
          }
        />
      ) : (
        <div className="space-y-2.5">
          {belts.map((belt, idx) => {
            const primaryName = lang === 'bn' ? belt.name_bn || belt.name_en : belt.name_en;
            const secondaryName = lang === 'bn' ? belt.name_en : belt.name_bn;
            return (
              <Card key={belt.id} className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span
                    aria-hidden="true"
                    className="w-9 h-9 rounded-full border border-white/25 shrink-0"
                    style={{ backgroundColor: belt.color_hex || '#ffffff' }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white truncate">{primaryName}</span>
                      {secondaryName && secondaryName !== primaryName && (
                        <span className="text-xs text-gray-400 truncate">({secondaryName})</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <Badge tone="gold">{fmtMoney(belt.grading_fee)}</Badge>
                      <Badge tone="default">
                        {t('belts.studentsCount', { count: fmtNum(belt.student_count ?? 0) })}
                      </Badge>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 ml-auto shrink-0">
                  <Button
                    variant="secondary"
                    onClick={() => moveBelt(idx, -1)}
                    disabled={idx === 0 || reorderMutation.isPending}
                    aria-label={t('belts.moveUp')}
                    className="px-2.5 min-w-11"
                  >
                    <i className="fa-solid fa-arrow-up" />
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => moveBelt(idx, 1)}
                    disabled={idx === belts.length - 1 || reorderMutation.isPending}
                    aria-label={t('belts.moveDown')}
                    className="px-2.5 min-w-11"
                  >
                    <i className="fa-solid fa-arrow-down" />
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => openEdit(belt)}
                    aria-label={t('common.edit')}
                    className="px-3 min-w-11"
                  >
                    <i className="fa-solid fa-pen" />
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setDeleteError('');
                      setDeleteTarget(belt);
                    }}
                    aria-label={t('common.delete')}
                    className="px-3 min-w-11 text-red-400 hover:text-red-300"
                  >
                    <i className="fa-solid fa-trash" />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add / Edit Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingBelt ? t('belts.editBelt') : t('belts.addBelt')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" form="belt-form" loading={saveMutation.isPending}>
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="belt-form" onSubmit={handleSave} className="space-y-4">
          <Field label={t('belts.nameEn')}>
            <Input
              required
              value={form.name_en}
              onChange={(e) => setForm((f) => ({ ...f, name_en: e.target.value }))}
            />
          </Field>

          <Field label={t('belts.nameBn')}>
            <Input
              required
              value={form.name_bn}
              onChange={(e) => setForm((f) => ({ ...f, name_bn: e.target.value }))}
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label={t('belts.color')}>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.color_hex}
                  onChange={(e) => setForm((f) => ({ ...f, color_hex: e.target.value }))}
                  className="h-11 w-14 rounded-lg bg-shaolin-black border border-white/15 p-1 cursor-pointer"
                />
                <Input
                  value={form.color_hex}
                  onChange={(e) => setForm((f) => ({ ...f, color_hex: e.target.value }))}
                  pattern="^#[0-9a-fA-F]{6}$"
                  className="font-mono"
                />
              </div>
            </Field>

            <Field label={t('belts.gradingFee')}>
              <Input
                type="number"
                min="0"
                step="1"
                required
                value={form.grading_fee}
                onChange={(e) => setForm((f) => ({ ...f, grading_fee: e.target.value }))}
              />
            </Field>
          </div>

          {formError && <p className="text-sm text-red-400">{formError}</p>}
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        title={t('belts.deleteTitle')}
        message={t('belts.deleteMsg', {
          name: deleteTarget
            ? lang === 'bn'
              ? deleteTarget.name_bn || deleteTarget.name_en
              : deleteTarget.name_en
            : '',
        })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleteMutation.isPending}
      />
    </div>
  );
}
