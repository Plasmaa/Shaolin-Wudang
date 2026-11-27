import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { get } from '../api.js';
import { Button, Card, MoneyText, Spinner } from '../components/ui.jsx';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { ChartCard, ChartTooltip } from './ChartCard.jsx';
import {
  CHART_COLORS,
  formatAxisMoney,
  formatShortMonth,
  truncateLabel,
} from './chartUtils.js';

export default function FinanceSection({ from, to, enabled = true }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtNum } = useFmt();

  const financeQuery = useQuery({
    queryKey: ['analytics', 'finance', from, to],
    queryFn: () =>
      get(`/analytics/finance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    enabled,
  });

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => get('/categories'),
  });

  const categoryNameMap = useMemo(() => {
    const map = new Map();
    for (const c of categoriesQuery.data?.items || []) {
      map.set(c.key, lang === 'bn' ? c.name_bn || c.name_en : c.name_en);
    }
    return map;
  }, [categoriesQuery.data, lang]);

  const monthly = financeQuery.data?.monthly || [];
  const totalProfit = monthly.reduce((sum, m) => sum + Number(m.profit || 0), 0);

  const incomeByCat = useMemo(
    () =>
      (financeQuery.data?.income_by_category || [])
        .map((item) => ({
          ...item,
          label: categoryNameMap.get(item.category) || item.category,
        }))
        .sort((a, b) => Number(b.amount) - Number(a.amount)),
    [financeQuery.data, categoryNameMap],
  );

  const expenseByCat = useMemo(
    () =>
      (financeQuery.data?.expense_by_category || [])
        .map((item) => ({
          ...item,
          label: categoryNameMap.get(item.category) || item.category,
        }))
        .sort((a, b) => Number(b.amount) - Number(a.amount)),
    [financeQuery.data, categoryNameMap],
  );

  const byMethod = useMemo(
    () =>
      (financeQuery.data?.by_method || []).map((item) => ({
        ...item,
        label: t(`paymentMethods.${item.method}`),
      })),
    [financeQuery.data, t],
  );

  const totalMethodIn = byMethod.reduce((sum, m) => sum + Number(m.in || 0), 0);
  const totalMethodOut = byMethod.reduce((sum, m) => sum + Number(m.out || 0), 0);

  const topDebtors = financeQuery.data?.top_debtors || [];

  const isLoading = financeQuery.isLoading;
  const isError = financeQuery.isError;
  const retry = () => financeQuery.refetch();

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold text-white flex items-center gap-2">
        <i className="fa-solid fa-coins text-shaolin-gold" />
        <span>{t('dashboard.sections.finance')}</span>
      </h2>

      <ChartCard
        title={t('dashboard.charts.financeMonthlyTitle')}
        takeaway={t('dashboard.charts.financeMonthlyTakeaway', { profit: fmtMoney(totalProfit) })}
        isLoading={isLoading}
        isError={isError}
        onRetry={retry}
        isEmpty={monthly.length === 0}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <ComposedChart data={monthly} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
            <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="month"
              tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
              tickLine={false}
              axisLine={{ stroke: CHART_COLORS.grid }}
              tickFormatter={(v) => formatShortMonth(v, lang)}
            />
            <YAxis
              tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v) => formatAxisMoney(v, lang)}
              width={66}
            />
            <Tooltip
              content={
                <ChartTooltip
                  lang={lang}
                  valueType="money"
                  formatLabel={(lbl) => formatShortMonth(lbl, lang)}
                />
              }
            />
            <Legend wrapperStyle={{ fontSize: '12px', color: CHART_COLORS.axis }} />
            <Bar
              dataKey="income"
              name={t('dashboard.charts.income')}
              fill={CHART_COLORS.income}
              radius={[4, 4, 0, 0]}
              maxBarSize={24}
            />
            <Bar
              dataKey="expense"
              name={t('dashboard.charts.expense')}
              fill={CHART_COLORS.expense}
              radius={[4, 4, 0, 0]}
              maxBarSize={24}
            />
            <Line
              type="monotone"
              dataKey="profit"
              name={t('dashboard.charts.profit')}
              stroke={CHART_COLORS.profit}
              strokeWidth={2}
              dot={{ r: 3, fill: CHART_COLORS.profit }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </ChartCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard
          title={t('dashboard.charts.incomeByCategoryTitle')}
          takeaway={
            incomeByCat[0]
              ? t('dashboard.charts.incomeByCategoryTakeaway', {
                  category: incomeByCat[0].label,
                  amount: fmtMoney(incomeByCat[0].amount),
                })
              : undefined
          }
          isLoading={isLoading}
          isError={isError}
          onRetry={retry}
          isEmpty={incomeByCat.length === 0}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart
              data={incomeByCat}
              layout="vertical"
              margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
            >
              <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" horizontal={false} />
              <XAxis
                type="number"
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: CHART_COLORS.grid }}
                tickFormatter={(v) => formatAxisMoney(v, lang)}
              />
              <YAxis
                type="category"
                dataKey="label"
                width={96}
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => truncateLabel(v, 13)}
              />
              <Tooltip
                content={
                  <ChartTooltip
                    lang={lang}
                    valueType="money"
                    formatLabel={(_, row) => row?.label}
                  />
                }
              />
              <Bar
                dataKey="amount"
                name={t('dashboard.charts.income')}
                fill={CHART_COLORS.income}
                radius={[0, 4, 4, 0]}
                maxBarSize={22}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t('dashboard.charts.expenseByCategoryTitle')}
          takeaway={
            expenseByCat[0]
              ? t('dashboard.charts.expenseByCategoryTakeaway', {
                  category: expenseByCat[0].label,
                  amount: fmtMoney(expenseByCat[0].amount),
                })
              : undefined
          }
          isLoading={isLoading}
          isError={isError}
          onRetry={retry}
          isEmpty={expenseByCat.length === 0}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart
              data={expenseByCat}
              layout="vertical"
              margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
            >
              <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" horizontal={false} />
              <XAxis
                type="number"
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: CHART_COLORS.grid }}
                tickFormatter={(v) => formatAxisMoney(v, lang)}
              />
              <YAxis
                type="category"
                dataKey="label"
                width={96}
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => truncateLabel(v, 13)}
              />
              <Tooltip
                content={
                  <ChartTooltip
                    lang={lang}
                    valueType="money"
                    formatLabel={(_, row) => row?.label}
                  />
                }
              />
              <Bar
                dataKey="amount"
                name={t('dashboard.charts.expense')}
                fill={CHART_COLORS.expense}
                radius={[0, 4, 4, 0]}
                maxBarSize={22}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t('dashboard.charts.methodSplitTitle')}
          takeaway={t('dashboard.charts.methodSplitTakeaway', {
            inAmt: fmtMoney(totalMethodIn),
            outAmt: fmtMoney(totalMethodOut),
          })}
          isLoading={isLoading}
          isError={isError}
          onRetry={retry}
          isEmpty={byMethod.length === 0}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart data={byMethod} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
              <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: CHART_COLORS.grid }}
              />
              <YAxis
                tick={{ fill: CHART_COLORS.axis, fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => formatAxisMoney(v, lang)}
                width={66}
              />
              <Tooltip content={<ChartTooltip lang={lang} valueType="money" />} />
              <Legend wrapperStyle={{ fontSize: '12px', color: CHART_COLORS.axis }} />
              <Bar
                dataKey="in"
                name={t('dashboard.charts.cashIn')}
                fill={CHART_COLORS.income}
                radius={[4, 4, 0, 0]}
                maxBarSize={28}
              />
              <Bar
                dataKey="out"
                name={t('dashboard.charts.cashOut')}
                fill={CHART_COLORS.expense}
                radius={[4, 4, 0, 0]}
                maxBarSize={28}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card className="min-w-0">
          <div className="mb-3">
            <h3 className="text-sm sm:text-base font-semibold text-white">
              {t('dashboard.charts.topDebtors')}
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {t('dashboard.charts.topDebtorsSubtitle')}
            </p>
          </div>
          {isLoading ? (
            <div className="py-10 flex justify-center">
              <Spinner />
            </div>
          ) : isError ? (
            <div className="py-6 text-center space-y-2">
              <p className="text-sm text-red-400">{t('common.error')}</p>
              <Button variant="secondary" onClick={retry} className="text-xs">
                {t('dashboard.charts.retry')}
              </Button>
            </div>
          ) : topDebtors.length === 0 ? (
            <p className="text-sm text-gray-400 py-4">{t('dashboard.charts.noDebtors')}</p>
          ) : (
            <div className="space-y-2">
              {topDebtors.map((d, idx) => (
                <Link
                  key={d.party_id}
                  to={`/admin/khata/${d.party_id}`}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 min-h-11 rounded-lg bg-shaolin-black/60 border border-white/5 hover:border-shaolin-gold/40 transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-6 h-6 rounded-full bg-shaolin-gold/15 text-shaolin-gold text-xs font-semibold flex items-center justify-center shrink-0 tabular-nums">
                      {fmtNum(idx + 1)}
                    </span>
                    <span className="text-sm font-medium text-white truncate">{d.name}</span>
                  </div>
                  <MoneyText amount={d.balance} lang={lang} className="text-sm shrink-0" />
                </Link>
              ))}
            </div>
          )}
        </Card>
      </div>
    </section>
  );
}
