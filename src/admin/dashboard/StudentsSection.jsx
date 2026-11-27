import React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { get } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { ChartCard, ChartTooltip } from './ChartCard.jsx';
import {
  CHART_COLORS,
  formatAxisNum,
  formatShortMonth,
  truncateLabel,
} from './chartUtils.js';

export default function StudentsSection({ from, to, enabled = true }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtNum } = useFmt();

  const query = useQuery({
    queryKey: ['analytics', 'students', from, to],
    queryFn: () =>
      get(`/analytics/students?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    enabled,
  });

  const admissions = query.data?.admissions || [];
  const rawBelts = query.data?.belts || [];
  const status = query.data?.status || { active: 0, left: 0, paused: 0 };

  const totalAdmissions = admissions.reduce((sum, item) => sum + Number(item.count || 0), 0);

  const beltData = rawBelts.map((b) => ({
    ...b,
    label:
      b.belt_id == null
        ? t('dashboard.charts.noBelt')
        : lang === 'bn'
          ? b.name_bn || b.name_en
          : b.name_en,
    fill: b.color_hex || CHART_COLORS.noBelt,
  }));
  const totalBeltStudents = beltData.reduce((sum, b) => sum + Number(b.count || 0), 0);

  const statusData = [
    {
      key: 'active',
      label: t('dashboard.charts.statusActive'),
      count: Number(status.active || 0),
      fill: CHART_COLORS.income,
    },
    {
      key: 'paused',
      label: t('dashboard.charts.statusPaused'),
      count: Number(status.paused || 0),
      fill: CHART_COLORS.gold,
    },
    {
      key: 'left',
      label: t('dashboard.charts.statusLeft'),
      count: Number(status.left || 0),
      fill: CHART_COLORS.noBelt,
    },
  ];
  const hasStatusData = statusData.some((s) => s.count > 0);

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold text-white flex items-center gap-2">
        <i className="fa-solid fa-users text-shaolin-gold" />
        <span>{t('dashboard.sections.students')}</span>
      </h2>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title={t('dashboard.charts.admissionsTitle')}
          takeaway={t('dashboard.charts.admissionsTakeaway', { count: fmtNum(totalAdmissions) })}
          isLoading={query.isLoading}
          isError={query.isError}
          onRetry={() => query.refetch()}
          isEmpty={admissions.length === 0}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart data={admissions} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="month"
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: CHART_COLORS.grid }}
                tickFormatter={(v) => formatShortMonth(v, lang)}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => formatAxisNum(v, lang)}
                width={42}
              />
              <Tooltip
                content={
                  <ChartTooltip
                    lang={lang}
                    valueType="num"
                    formatLabel={(lbl) => formatShortMonth(lbl, lang)}
                  />
                }
              />
              <Bar
                dataKey="count"
                name={t('dashboard.charts.admissionsTitle')}
                fill={CHART_COLORS.gold}
                radius={[4, 4, 0, 0]}
                maxBarSize={36}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t('dashboard.charts.beltsTitle')}
          takeaway={t('dashboard.charts.beltsTakeaway', { count: fmtNum(totalBeltStudents) })}
          isLoading={query.isLoading}
          isError={query.isError}
          onRetry={() => query.refetch()}
          isEmpty={beltData.length === 0}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart
              data={beltData}
              layout="vertical"
              margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
            >
              <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" horizontal={false} />
              <XAxis
                type="number"
                allowDecimals={false}
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: CHART_COLORS.grid }}
                tickFormatter={(v) => formatAxisNum(v, lang)}
              />
              <YAxis
                type="category"
                dataKey="label"
                width={84}
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => truncateLabel(v, 11)}
              />
              <Tooltip
                content={
                  <ChartTooltip
                    lang={lang}
                    valueType="num"
                    formatLabel={(_, row) => row?.label}
                  />
                }
              />
              <Bar
                dataKey="count"
                name={t('dashboard.sections.students')}
                radius={[0, 4, 4, 0]}
                maxBarSize={22}
              >
                {beltData.map((entry, idx) => (
                  <Cell
                    key={`belt-${entry.belt_id ?? 'none'}-${idx}`}
                    fill={entry.fill}
                    stroke={CHART_COLORS.beltStroke}
                    strokeWidth={1}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t('dashboard.charts.statusTitle')}
          takeaway={t('dashboard.charts.statusTakeaway', {
            active: fmtNum(status.active || 0),
            paused: fmtNum(status.paused || 0),
            left: fmtNum(status.left || 0),
          })}
          isLoading={query.isLoading}
          isError={query.isError}
          onRetry={() => query.refetch()}
          isEmpty={!hasStatusData}
          className="lg:col-span-2"
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart
              data={statusData}
              layout="vertical"
              margin={{ top: 8, right: 20, left: 4, bottom: 8 }}
            >
              <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" horizontal={false} />
              <XAxis
                type="number"
                allowDecimals={false}
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: CHART_COLORS.grid }}
                tickFormatter={(v) => formatAxisNum(v, lang)}
              />
              <YAxis
                type="category"
                dataKey="label"
                width={84}
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip content={<ChartTooltip lang={lang} valueType="num" />} />
              <Bar
                dataKey="count"
                name={t('dashboard.sections.students')}
                radius={[0, 4, 4, 0]}
                maxBarSize={28}
              >
                {statusData.map((entry) => (
                  <Cell key={entry.key} fill={entry.fill} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>
    </section>
  );
}
