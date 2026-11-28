import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, put } from '../api.js';
import { useFmt, useT } from '../i18n/index.jsx';
import {
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Input,
  PageHeader,
  Spinner,
} from '../components/ui.jsx';
import { addDays, todayDhaka } from '../students/dates.js';

function nextStatus(current) {
  if (current === null || current === undefined) return 'P';
  if (current === 'P') return 'A';
  return null;
}

export default function Attendance() {
  const t = useT();
  const { fmtDate, fmtNum } = useFmt();
  const queryClient = useQueryClient();

  const today = todayDhaka();
  const [date, setDate] = useState(today);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState({ date: today, map: {} });
  const [pendingDate, setPendingDate] = useState(null);
  const [justSavedDate, setJustSavedDate] = useState(null);
  const [saveError, setSaveError] = useState('');

  const overrides = useMemo(
    () => (draft.date === date ? draft.map : {}),
    [draft, date],
  );

  const attendanceQuery = useQuery({
    queryKey: ['attendance', date],
    queryFn: () => get(`/attendance?date=${encodeURIComponent(date)}`),
  });

  const saveMutation = useMutation({
    mutationFn: (payload) => put('/attendance', payload),
    onSuccess: (res, variables) => {
      setDraft({ date: variables.date, map: {} });
      setSaveError('');
      setJustSavedDate(variables.date);
      queryClient.invalidateQueries({ queryKey: ['attendance', variables.date] });
      queryClient.invalidateQueries({ queryKey: ['attendance', 'student'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => {
      setSaveError(err?.message || t('common.error'));
    },
  });

  const items = useMemo(() => attendanceQuery.data?.items || [], [attendanceQuery.data]);
  const hasUnsaved = Object.keys(overrides).length > 0;

  const effectiveItems = useMemo(
    () =>
      items.map((item) => {
        const eff = Object.prototype.hasOwnProperty.call(overrides, item.student_id)
          ? overrides[item.student_id]
          : (item.status ?? null);
        return { ...item, effectiveStatus: eff };
      }),
    [items, overrides],
  );

  const summary = useMemo(() => {
    const total = effectiveItems.length;
    let present = 0;
    let absent = 0;
    for (const item of effectiveItems) {
      if (item.effectiveStatus === 'P') present += 1;
      else if (item.effectiveStatus === 'A') absent += 1;
    }
    const percent = total > 0 ? Math.round((present / total) * 100) : 0;
    return { present, absent, total, percent };
  }, [effectiveItems]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return effectiveItems;
    return effectiveItems.filter((item) => {
      const name = String(item.name || '').toLowerCase();
      const sn = String(item.sn ?? '');
      const reg = String(item.reg_no || '').toLowerCase();
      return name.includes(q) || sn.includes(q) || reg.includes(q);
    });
  }, [effectiveItems, search]);

  function handleCycle(item) {
    setJustSavedDate(null);
    setSaveError('');
    const current = Object.prototype.hasOwnProperty.call(overrides, item.student_id)
      ? overrides[item.student_id]
      : (item.status ?? null);
    const next = nextStatus(current);
    const serverStatus = item.status ?? null;

    setDraft((prev) => {
      const base = prev.date === date ? { ...prev.map } : {};
      if (next === serverStatus) {
        delete base[item.student_id];
      } else {
        base[item.student_id] = next;
      }
      return { date, map: base };
    });
  }

  function handleMarkAllPresent() {
    setJustSavedDate(null);
    setSaveError('');
    setDraft((prev) => {
      const base = prev.date === date ? { ...prev.map } : {};
      for (const item of items) {
        const current = Object.prototype.hasOwnProperty.call(base, item.student_id)
          ? base[item.student_id]
          : (item.status ?? null);
        if (current === null) {
          const serverStatus = item.status ?? null;
          if (serverStatus === 'P') {
            delete base[item.student_id];
          } else {
            base[item.student_id] = 'P';
          }
        }
      }
      return { date, map: base };
    });
  }

  function handleSave() {
    if (!hasUnsaved || saveMutation.isPending) return;
    const marks = Object.entries(overrides).map(([id, status]) => ({
      student_id: Number(id),
      status,
    }));
    saveMutation.mutate({ date, marks });
  }

  function requestDateChange(nextDate) {
    if (!nextDate || nextDate === date) return;
    if (hasUnsaved) {
      setPendingDate(nextDate);
      return;
    }
    setJustSavedDate(null);
    setSaveError('');
    setDraft({ date: nextDate, map: {} });
    setDate(nextDate);
  }

  function confirmDateDiscard() {
    if (!pendingDate) return;
    const target = pendingDate;
    setPendingDate(null);
    setJustSavedDate(null);
    setSaveError('');
    setDraft({ date: target, map: {} });
    setDate(target);
  }

  const hasUnmarked = effectiveItems.some((item) => item.effectiveStatus === null);

  return (
    <div className="space-y-4">
      <PageHeader title={t('attendance.title')} subtitle={fmtDate(date)} />

      {/* Sticky Controls Header */}
      <div className="sticky top-0 z-20 bg-shaolin-dark border border-shaolin-gold/25 rounded-xl p-3 space-y-3 shadow-lg shadow-black/40">
        {/* Date navigation + live counter */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-1 min-w-[220px]">
            <Button
              variant="secondary"
              onClick={() => requestDateChange(addDays(date, -1))}
              aria-label={t('attendance.prevDay')}
              className="px-3 min-w-11 shrink-0"
            >
              <i className="fa-solid fa-chevron-left" />
            </Button>
            <Input
              type="date"
              aria-label={t('attendance.date')}
              value={date}
              onChange={(e) => requestDateChange(e.target.value)}
              className="flex-1 min-w-0 text-center"
            />
            <Button
              variant="secondary"
              onClick={() => requestDateChange(addDays(date, 1))}
              aria-label={t('attendance.nextDay')}
              className="px-3 min-w-11 shrink-0"
            >
              <i className="fa-solid fa-chevron-right" />
            </Button>
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {date !== today && (
              <Button
                variant="ghost"
                onClick={() => requestDateChange(today)}
                className="px-2.5 text-xs text-shaolin-gold"
              >
                {t('attendance.today')}
              </Button>
            )}
            <div
              className="px-3 py-2 rounded-lg bg-shaolin-black border border-shaolin-gold/30 text-sm font-bold text-shaolin-gold tabular-nums whitespace-nowrap"
              aria-live="polite"
            >
              {fmtNum(summary.present)} / {fmtNum(summary.total)} [{fmtNum(summary.percent)}%]
            </div>
          </div>
        </div>

        {/* Search + Actions */}
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1 min-w-0">
            <i className="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none" />
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('attendance.searchPlaceholder')}
              className="pl-9"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={handleMarkAllPresent}
              disabled={items.length === 0 || !hasUnmarked}
              className="flex-1 sm:flex-initial text-xs sm:text-sm"
            >
              <i className="fa-solid fa-check-double" />
              <span>{t('attendance.markAllPresent')}</span>
            </Button>
            <Button
              variant="primary"
              onClick={handleSave}
              disabled={!hasUnsaved}
              loading={saveMutation.isPending}
              className="flex-1 sm:flex-initial"
            >
              <i className="fa-solid fa-floppy-disk" />
              <span>
                {saveMutation.isPending ? t('attendance.saving') : t('attendance.saveAttendance')}
              </span>
            </Button>
          </div>
        </div>

        {/* Status banner */}
        {(hasUnsaved || justSavedDate === date || saveError) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            {saveError ? (
              <span className="text-red-400">{saveError}</span>
            ) : hasUnsaved ? (
              <Badge tone="yellow">
                <i className="fa-solid fa-circle-dot mr-1.5" />
                {t('attendance.unsavedChanges')}
              </Badge>
            ) : (
              <Badge tone="green">
                <i className="fa-solid fa-check mr-1.5" />
                {t('attendance.saved')}
              </Badge>
            )}
          </div>
        )}
      </div>

      {/* Content */}
      {attendanceQuery.isLoading ? (
        <div className="flex justify-center py-12">
          <Spinner size="lg" />
        </div>
      ) : attendanceQuery.isError ? (
        <Card className="text-center py-8 space-y-3">
          <p className="text-sm text-red-400">{t('common.error')}</p>
          <Button variant="secondary" onClick={() => attendanceQuery.refetch()}>
            {t('common.confirm')}
          </Button>
        </Card>
      ) : items.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-clipboard-user"
          title={t('attendance.emptyTitle')}
          description={t('attendance.emptyDesc')}
        />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-magnifying-glass"
          title={t('attendance.noMatches')}
        />
      ) : (
        <div className="space-y-2">
          {filteredItems.map((item) => {
            const st = item.effectiveStatus;
            const rowClasses =
              st === 'P'
                ? 'bg-emerald-500/12 border-emerald-500/45 hover:bg-emerald-500/18'
                : st === 'A'
                  ? 'bg-red-500/12 border-red-500/45 hover:bg-red-500/18'
                  : 'bg-shaolin-dark border-white/10 hover:border-white/25';

            const toggleClasses =
              st === 'P'
                ? 'bg-emerald-500 text-black border-emerald-400'
                : st === 'A'
                  ? 'bg-red-600 text-white border-red-500'
                  : 'bg-shaolin-black text-gray-400 border-white/15';

            const toggleText =
              st === 'P'
                ? t('attendance.presentShort')
                : st === 'A'
                  ? t('attendance.absentShort')
                  : t('attendance.unmarkedShort');

            const statusAria =
              st === 'P'
                ? t('attendance.presentLabel')
                : st === 'A'
                  ? t('attendance.absentLabel')
                  : t('attendance.unmarkedLabel');

            const genderLabel =
              item.gender === 'male'
                ? t('students.genderMale')
                : item.gender === 'female'
                  ? t('students.genderFemale')
                  : item.gender === 'other'
                    ? t('students.genderOther')
                    : null;

            return (
              <button
                key={item.student_id}
                type="button"
                onClick={() => handleCycle(item)}
                aria-label={`${item.name} — ${statusAria}`}
                className={`w-full text-left flex items-center gap-3 p-3 rounded-xl border transition-colors cursor-pointer select-none ${rowClasses}`}
              >
                <Avatar photoUrl={item.photo_url} studentId={item.student_id} name={item.name} size="md" />

                <div className="flex-1 min-w-0">
                  <div className="font-bold text-white text-sm sm:text-base truncate">
                    {item.name}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-gray-400 mt-0.5">
                    <span className="tabular-nums">
                      {t('attendance.snPrefix')} #{fmtNum(item.sn)}
                    </span>
                    {item.reg_no && (
                      <span>
                        {t('attendance.regPrefix')}: {item.reg_no}
                      </span>
                    )}
                    {genderLabel && <span>{genderLabel}</span>}
                    {item.admission_date && (
                      <span>
                        {t('attendance.admittedLabel')}: {fmtDate(item.admission_date)}
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className={`min-w-14 h-12 px-2 rounded-xl border font-bold text-base flex items-center justify-center shrink-0 transition-colors ${toggleClasses}`}
                >
                  {toggleText}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDate)}
        onClose={() => setPendingDate(null)}
        onConfirm={confirmDateDiscard}
        title={t('attendance.discardTitle')}
        message={t('attendance.discardMessage')}
        confirmLabel={t('attendance.discardConfirm')}
        cancelLabel={t('common.cancel')}
      />
    </div>
  );
}
