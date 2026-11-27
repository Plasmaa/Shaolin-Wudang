import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../api.js';
import { useFmt, useT } from '../i18n/index.jsx';
import { Button, Card, EmptyState, Spinner } from '../components/ui.jsx';
import {
  currentMonthDhaka,
  endOfMonth,
  getMonthCalendar,
  shiftMonth,
} from '../students/dates.js';

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export default function StudentAttendanceTab({ studentId }) {
  const t = useT();
  const { fmtMonth, fmtNum } = useFmt();
  const [viewedMonth, setViewedMonth] = useState(() => currentMonthDhaka());

  const summaryQuery = useQuery({
    queryKey: ['attendance', 'student', String(studentId), 'summary'],
    queryFn: () => get(`/attendance/student/${studentId}`),
  });

  const monthFrom = `${viewedMonth}-01`;
  const monthTo = endOfMonth(viewedMonth);
  const monthQuery = useQuery({
    queryKey: ['attendance', 'student', String(studentId), 'month', viewedMonth],
    queryFn: () =>
      get(`/attendance/student/${studentId}?from=${monthFrom}&to=${monthTo}`),
  });

  const dayStatusMap = useMemo(() => {
    const map = {};
    for (const item of monthQuery.data?.items || []) {
      map[item.date] = item.status;
    }
    return map;
  }, [monthQuery.data]);

  const calendar = useMemo(() => getMonthCalendar(viewedMonth), [viewedMonth]);

  if (summaryQuery.isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Spinner size="lg" />
      </div>
    );
  }

  if (summaryQuery.isError) {
    return (
      <Card className="text-center py-8 space-y-3">
        <p className="text-sm text-red-400">{t('common.error')}</p>
        <Button variant="secondary" onClick={() => summaryQuery.refetch()}>
          {t('common.confirm')}
        </Button>
      </Card>
    );
  }

  const summary = summaryQuery.data?.summary || { present: 0, absent: 0, percent: 0 };
  const monthly = summaryQuery.data?.monthly || [];

  return (
    <div className="space-y-4">
      {/* Overall Summary */}
      <div className="grid grid-cols-3 gap-2.5">
        <Card className="text-center p-3">
          <div className="text-xs text-gray-400">{t('students.attendanceTab.presentDays')}</div>
          <div className="text-xl font-bold text-emerald-400 tabular-nums mt-0.5">
            {fmtNum(summary.present)}
          </div>
        </Card>
        <Card className="text-center p-3">
          <div className="text-xs text-gray-400">{t('students.attendanceTab.absentDays')}</div>
          <div className="text-xl font-bold text-red-400 tabular-nums mt-0.5">
            {fmtNum(summary.absent)}
          </div>
        </Card>
        <Card className="text-center p-3">
          <div className="text-xs text-gray-400">{t('students.attendanceTab.rate')}</div>
          <div className="text-xl font-bold text-shaolin-gold tabular-nums mt-0.5">
            {fmtNum(summary.percent)}%
          </div>
        </Card>
      </div>

      {/* Month Calendar Grid */}
      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="secondary"
            onClick={() => setViewedMonth((m) => shiftMonth(m, -1))}
            aria-label={t('students.attendanceTab.prevMonth')}
            className="px-3 min-w-11"
          >
            <i className="fa-solid fa-chevron-left" />
          </Button>
          <div className="font-semibold text-white text-sm sm:text-base text-center">
            {fmtMonth(viewedMonth)}
          </div>
          <Button
            variant="secondary"
            onClick={() => setViewedMonth((m) => shiftMonth(m, 1))}
            aria-label={t('students.attendanceTab.nextMonth')}
            className="px-3 min-w-11"
          >
            <i className="fa-solid fa-chevron-right" />
          </Button>
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-gray-400">
          {WEEKDAY_KEYS.map((wk) => (
            <div key={wk} className="py-1">
              {t(`students.attendanceTab.${wk}`)}
            </div>
          ))}
        </div>

        {monthQuery.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : (
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: calendar.firstWeekday }).map((_, i) => (
              <div key={`empty-${i}`} className="h-10" />
            ))}
            {Array.from({ length: calendar.daysInMonth }).map((_, idx) => {
              const day = idx + 1;
              const dateStr = `${viewedMonth}-${String(day).padStart(2, '0')}`;
              const st = dayStatusMap[dateStr];
              const cellStyle =
                st === 'P'
                  ? 'bg-emerald-500/25 text-emerald-300 border-emerald-500/50 font-semibold'
                  : st === 'A'
                    ? 'bg-red-500/25 text-red-300 border-red-500/50 font-semibold'
                    : 'bg-shaolin-black/60 text-gray-400 border-white/10';
              return (
                <div
                  key={dateStr}
                  title={
                    st === 'P'
                      ? `${dateStr}: ${t('attendance.presentLabel')}`
                      : st === 'A'
                        ? `${dateStr}: ${t('attendance.absentLabel')}`
                        : dateStr
                  }
                  className={`h-10 rounded-lg border flex flex-col items-center justify-center text-xs tabular-nums ${cellStyle}`}
                >
                  <span>{fmtNum(day)}</span>
                  {st && (
                    <span className="text-[9px] leading-none">
                      {st === 'P' ? t('attendance.presentShort') : t('attendance.absentShort')}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Monthly Table */}
      <Card className="space-y-3">
        <h3 className="text-sm font-semibold text-shaolin-gold">
          {t('students.attendanceTab.monthlyBreakdown')}
        </h3>

        {monthly.length === 0 ? (
          <EmptyState
            icon="fa-solid fa-calendar"
            title={t('students.attendanceTab.noRecords')}
          />
        ) : (
          <>
            {/* Mobile card rows */}
            <div className="space-y-2 sm:hidden">
              {monthly.map((row) => (
                <div
                  key={row.month}
                  className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg bg-shaolin-black border border-white/10 text-sm"
                >
                  <span className="font-medium text-white">{fmtMonth(row.month)}</span>
                  <div className="flex items-center gap-3 tabular-nums text-xs">
                    <span className="text-emerald-400">
                      {t('attendance.presentShort')}: {fmtNum(row.present)}
                    </span>
                    <span className="text-red-400">
                      {t('attendance.absentShort')}: {fmtNum(row.absent)}
                    </span>
                    <span className="text-shaolin-gold font-semibold">
                      {fmtNum(row.percent)}%
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="border-b border-white/10 text-gray-400 text-xs">
                    <th className="py-2 pr-3">{t('students.attendanceTab.month')}</th>
                    <th className="py-2 px-3 text-right">{t('students.attendanceTab.presentDays')}</th>
                    <th className="py-2 px-3 text-right">{t('students.attendanceTab.absentDays')}</th>
                    <th className="py-2 pl-3 text-right">{t('students.attendanceTab.rate')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {monthly.map((row) => (
                    <tr key={row.month}>
                      <td className="py-2 pr-3 text-white font-medium">{fmtMonth(row.month)}</td>
                      <td className="py-2 px-3 text-right text-emerald-400 tabular-nums">
                        {fmtNum(row.present)}
                      </td>
                      <td className="py-2 px-3 text-right text-red-400 tabular-nums">
                        {fmtNum(row.absent)}
                      </td>
                      <td className="py-2 pl-3 text-right text-shaolin-gold font-semibold tabular-nums">
                        {fmtNum(row.percent)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
