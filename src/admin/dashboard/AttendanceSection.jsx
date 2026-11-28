import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { get } from '../api.js';
import { Avatar, Badge, Button, Card, Spinner } from '../components/ui.jsx';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { ChartCard, ChartTooltip } from './ChartCard.jsx';
import {
  CHART_COLORS,
  daysBetween,
  formatAxisPercent,
  formatPeriodTick,
} from './chartUtils.js';

function StudentRankRow({ student, tone, fmtNum, t }) {
  return (
    <Link
      to={`/admin/students/${student.student_id}`}
      className="flex items-center justify-between gap-3 px-3 py-2.5 min-h-11 rounded-lg bg-shaolin-black/60 border border-white/5 hover:border-shaolin-gold/40 transition-colors"
    >
      <div className="flex items-center gap-3 min-w-0">
        <Avatar photoUrl={student.photo_url} studentId={student.student_id} name={student.name} size="sm" />
        <div className="min-w-0">
          <div className="text-sm font-medium text-white truncate">{student.name}</div>
          <div className="text-xs text-gray-400">
            {t('dashboard.charts.presentAbsent', {
              present: fmtNum(student.present),
              absent: fmtNum(student.absent),
            })}
          </div>
        </div>
      </div>
      <Badge tone={tone} className="shrink-0 tabular-nums">
        {fmtNum(student.percent)}%
      </Badge>
    </Link>
  );
}

export default function AttendanceSection({ from, to, enabled = true }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtNum } = useFmt();

  const group = daysBetween(from, to) <= 62 ? 'day' : 'month';

  const query = useQuery({
    queryKey: ['analytics', 'attendance', from, to, group],
    queryFn: () =>
      get(
        `/analytics/attendance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&group=${group}`,
      ),
    enabled,
  });

  // Periods with no marks become gaps, not a misleading 0%.
  const series = (query.data?.series || []).map((s) =>
    Number(s.present) + Number(s.absent) > 0 ? s : { ...s, percent: null },
  );
  const ranking = query.data?.ranking || [];

  const totals = series.reduce(
    (acc, item) => {
      acc.present += Number(item.present || 0);
      acc.absent += Number(item.absent || 0);
      return acc;
    },
    { present: 0, absent: 0 },
  );
  const totalMarks = totals.present + totals.absent;
  const avgPercent = totalMarks > 0 ? Math.round((totals.present / totalMarks) * 100) : 0;

  const takeaway =
    series.length > 0 && totalMarks > 0
      ? t('dashboard.charts.attendanceTakeawayAvg', { percent: fmtNum(avgPercent) })
      : t('dashboard.charts.attendanceTakeawayEmpty');

  const topFive = ranking.slice(0, 5);
  const needsAttention = ranking
    .filter((s) => Number(s.percent) < 50 && Number(s.present) + Number(s.absent) > 0)
    .sort((a, b) => a.percent - b.percent);

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold text-white flex items-center gap-2">
        <i className="fa-solid fa-clipboard-user text-shaolin-gold" />
        <span>{t('dashboard.sections.attendance')}</span>
      </h2>

      <ChartCard
        title={t('dashboard.charts.attendanceTrend')}
        takeaway={takeaway}
        isLoading={query.isLoading}
        isError={query.isError}
        onRetry={() => query.refetch()}
        isEmpty={series.length === 0}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart data={series} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <defs>
              <linearGradient id="attGoldGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={CHART_COLORS.gold} stopOpacity={0.35} />
                <stop offset="95%" stopColor={CHART_COLORS.gold} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="period"
              tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
              tickLine={false}
              axisLine={{ stroke: CHART_COLORS.grid }}
              tickFormatter={(v) => formatPeriodTick(v, group, lang)}
              minTickGap={20}
            />
            <YAxis
              domain={[0, 100]}
              tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v) => formatAxisPercent(v, lang)}
              width={48}
            />
            <Tooltip
              content={
                <ChartTooltip
                  lang={lang}
                  valueType="percent"
                  formatLabel={(lbl) => formatPeriodTick(lbl, group, lang)}
                />
              }
            />
            <Area
              type="monotone"
              dataKey="percent"
              name={t('dashboard.charts.attendanceTrend')}
              stroke={CHART_COLORS.gold}
              strokeWidth={2}
              fill="url(#attGoldGrad)"
              activeDot={{ r: 4, fill: CHART_COLORS.gold }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="min-w-0">
          <div className="mb-3">
            <h3 className="text-sm sm:text-base font-semibold text-white">
              {t('dashboard.charts.topAttendees')}
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {t('dashboard.charts.topAttendeesSubtitle')}
            </p>
          </div>
          {query.isLoading ? (
            <div className="py-8 flex justify-center">
              <Spinner />
            </div>
          ) : query.isError ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-sm text-red-400">{t('common.error')}</p>
              <Button variant="secondary" onClick={() => query.refetch()} className="text-xs">
                {t('dashboard.charts.retry')}
              </Button>
            </div>
          ) : topFive.length === 0 ? (
            <p className="text-sm text-gray-400 py-4">{t('dashboard.charts.noRankingData')}</p>
          ) : (
            <div className="space-y-2">
              {topFive.map((s) => (
                <StudentRankRow
                  key={s.student_id}
                  student={s}
                  tone="gold"
                  fmtNum={fmtNum}
                  t={t}
                />
              ))}
            </div>
          )}
        </Card>

        <Card className="min-w-0">
          <div className="mb-3">
            <h3 className="text-sm sm:text-base font-semibold text-white">
              {t('dashboard.charts.needsAttention')}
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {t('dashboard.charts.needsAttentionSubtitle')}
            </p>
          </div>
          {query.isLoading ? (
            <div className="py-8 flex justify-center">
              <Spinner />
            </div>
          ) : query.isError ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-sm text-red-400">{t('common.error')}</p>
              <Button variant="secondary" onClick={() => query.refetch()} className="text-xs">
                {t('dashboard.charts.retry')}
              </Button>
            </div>
          ) : needsAttention.length === 0 ? (
            <p className="text-sm text-gray-400 py-4">{t('dashboard.charts.noNeedsAttention')}</p>
          ) : (
            <div className="space-y-2">
              {needsAttention.map((s) => (
                <StudentRankRow
                  key={s.student_id}
                  student={s}
                  tone="red"
                  fmtNum={fmtNum}
                  t={t}
                />
              ))}
            </div>
          )}
        </Card>
      </div>
    </section>
  );
}
