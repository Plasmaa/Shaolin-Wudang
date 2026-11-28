import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { todayDhaka } from '../../../shared/dates';
import { get } from '../api.js';
import { Button, Card, Input, PageHeader, Spinner } from '../components/ui.jsx';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { getPresetRange } from '../dashboard/chartUtils.js';
import AttendanceSection from '../dashboard/AttendanceSection.jsx';
import StudentsSection from '../dashboard/StudentsSection.jsx';
import FinanceSection from '../dashboard/FinanceSection.jsx';
import ProductsSection from '../dashboard/ProductsSection.jsx';

const QUICK_ACTIONS = [
  {
    to: '/admin/attendance',
    key: 'dashboard.quickActions.takeAttendance',
    icon: 'fa-solid fa-clipboard-check',
  },
  {
    to: '/admin/students/new',
    key: 'dashboard.quickActions.addStudent',
    icon: 'fa-solid fa-user-plus',
  },
  {
    to: '/admin/khata',
    key: 'dashboard.quickActions.recordPayment',
    icon: 'fa-solid fa-hand-holding-dollar',
  },
  {
    to: '/admin/products',
    key: 'dashboard.quickActions.newSale',
    icon: 'fa-solid fa-cart-plus',
  },
];

const RANGE_PRESETS = [
  { id: 'this_month', key: 'dashboard.range.thisMonth' },
  { id: 'last_3_months', key: 'dashboard.range.last3Months' },
  { id: 'this_year', key: 'dashboard.range.thisYear' },
  { id: 'last_12_months', key: 'dashboard.range.last12Months' },
  { id: 'custom', key: 'dashboard.range.custom' },
];

function KpiTile({ label, value, sub, to, valueClass = 'text-white', icon }) {
  const inner = (
    <Card className="h-full min-w-0 flex flex-col justify-between gap-2 hover:border-shaolin-gold/40 transition-colors">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs text-gray-400 leading-snug">{label}</span>
        {icon && <i className={`${icon} text-shaolin-gold/80 text-sm shrink-0`} />}
      </div>
      <div className={`text-lg sm:text-xl font-bold tabular-nums truncate ${valueClass}`}>
        {value}
      </div>
      {sub && <div className="text-xs text-gray-400 truncate">{sub}</div>}
    </Card>
  );

  if (!to) return inner;
  return (
    <Link to={to} className="block min-w-0 min-h-11">
      {inner}
    </Link>
  );
}

export default function Dashboard() {
  const t = useT();
  const { lang } = useLang();
  const { fmtDate, fmtMoney, fmtNum } = useFmt();
  const queryClient = useQueryClient();

  const defaultRange = useMemo(() => getPresetRange('last_12_months'), []);
  const [preset, setPreset] = useState('last_12_months');
  const [customRange, setCustomRange] = useState(defaultRange);
  const [sectionCachedAt, setSectionCachedAt] = useState(null);

  const activeRange = useMemo(() => {
    if (preset === 'custom') return customRange;
    return getPresetRange(preset);
  }, [preset, customRange]);

  const rangeValid = Boolean(
    activeRange.from && activeRange.to && activeRange.from <= activeRange.to,
  );

  const summaryQuery = useQuery({
    queryKey: ['analytics', 'summary'],
    queryFn: () => get('/analytics/summary'),
  });

  useEffect(() => {
    const readCachedAt = () => {
      const queries = queryClient.getQueryCache().findAll({ queryKey: ['analytics'] });
      let latest = null;
      for (const q of queries) {
        const at = q.state.data?.__cachedAt;
        if (typeof at === 'number' && (latest === null || at > latest)) {
          latest = at;
        }
      }
      setSectionCachedAt(latest);
    };
    readCachedAt();
    return queryClient.getQueryCache().subscribe(readCachedAt);
  }, [queryClient]);

  const cachedAt = summaryQuery.data?.__cachedAt ?? sectionCachedAt;
  const cachedTimeLabel = useMemo(() => {
    if (!cachedAt) return '';
    const datePart = fmtDate(todayDhaka(cachedAt));
    const timePart = new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Dhaka',
    }).format(new Date(cachedAt));
    return `${datePart}, ${timePart}`;
  }, [cachedAt, fmtDate, lang]);

  const summary = summaryQuery.data;
  const today = summary?.today || { present: 0, total: 0, percent: 0 };
  const month = summary?.month || { income: 0, expense: 0, profit: 0 };

  function handlePresetClick(id) {
    if (id === 'custom' && preset !== 'custom') {
      setCustomRange(activeRange);
    }
    setPreset(id);
  }

  return (
    <div className="space-y-6">
      <PageHeader title={t('nav.dashboard')} subtitle={t('dashboard.subtitle')} />

      {cachedAt && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-xs text-amber-200"
        >
          <i className="fa-solid fa-clock-rotate-left text-amber-300 shrink-0" />
          <span>{t('offline.cachedDataFrom', { time: cachedTimeLabel })}</span>
        </div>
      )}

      {/* Quick Actions */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {QUICK_ACTIONS.map((action) => (
          <Link
            key={action.to}
            to={action.to}
            className="flex items-center justify-center sm:justify-start gap-2.5 px-3 py-2.5 min-h-11 rounded-xl bg-shaolin-dark border border-shaolin-gold/25 hover:border-shaolin-gold text-white text-xs sm:text-sm font-medium transition-colors"
          >
            <i className={`${action.icon} text-shaolin-gold shrink-0`} />
            <span className="truncate">{t(action.key)}</span>
          </Link>
        ))}
      </div>

      {/* KPI Tiles (Summary = always now) */}
      {summaryQuery.isLoading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, idx) => (
            <Card key={idx} className="h-24 flex items-center justify-center">
              <Spinner size="sm" />
            </Card>
          ))}
        </div>
      ) : summaryQuery.isError ? (
        <Card className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-sm text-red-400">{t('common.error')}</p>
          <Button variant="secondary" onClick={() => summaryQuery.refetch()}>
            <i className="fa-solid fa-rotate-right" />
            {t('dashboard.charts.retry')}
          </Button>
        </Card>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <KpiTile
            label={t('dashboard.kpi.activeStudents')}
            value={fmtNum(summary?.active_students ?? 0)}
            sub={t('dashboard.kpi.pausedCount', {
              count: fmtNum(summary?.paused_students ?? 0),
            })}
            to="/admin/students"
            icon="fa-solid fa-users"
          />
          <KpiTile
            label={t('dashboard.kpi.todayAttendance')}
            value={`${fmtNum(today.present)}/${fmtNum(today.total)} (${fmtNum(today.percent)}%)`}
            to="/admin/attendance"
            valueClass="text-shaolin-gold"
            icon="fa-solid fa-clipboard-user"
          />
          <KpiTile
            label={t('dashboard.kpi.monthIncome')}
            value={fmtMoney(month.income)}
            to="/admin/cashbook"
            valueClass="text-emerald-400"
            icon="fa-solid fa-arrow-trend-up"
          />
          <KpiTile
            label={t('dashboard.kpi.monthExpense')}
            value={fmtMoney(month.expense)}
            to="/admin/cashbook"
            valueClass="text-red-400"
            icon="fa-solid fa-arrow-trend-down"
          />
          <KpiTile
            label={t('dashboard.kpi.monthProfit')}
            value={fmtMoney(month.profit)}
            to="/admin/cashbook"
            valueClass={Number(month.profit) >= 0 ? 'text-shaolin-gold' : 'text-red-400'}
            icon="fa-solid fa-scale-balanced"
          />
          <KpiTile
            label={t('dashboard.kpi.outstandingDues')}
            value={fmtMoney(summary?.outstanding ?? 0)}
            sub={t('dashboard.kpi.viewDues')}
            to="/admin/dues"
            valueClass={Number(summary?.outstanding) > 0 ? 'text-red-400' : 'text-emerald-400'}
            icon="fa-solid fa-file-invoice-dollar"
          />
          <KpiTile
            label={t('dashboard.kpi.lowStock')}
            value={fmtNum(summary?.low_stock ?? 0)}
            sub={
              Number(summary?.low_stock ?? 0) > 0
                ? t('dashboard.kpi.viewProducts')
                : t('dashboard.kpi.allStocked')
            }
            to="/admin/products"
            valueClass={Number(summary?.low_stock ?? 0) > 0 ? 'text-amber-300' : 'text-white'}
            icon="fa-solid fa-boxes-stacked"
          />
        </div>
      )}

      {/* Range Filter Chips */}
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-gray-400 mr-1">
            {t('dashboard.range.label')}:
          </span>
          {RANGE_PRESETS.map((item) => {
            const active = preset === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handlePresetClick(item.id)}
                className={`min-h-11 px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                  active
                    ? 'bg-shaolin-gold text-shaolin-black border-shaolin-gold font-semibold'
                    : 'bg-shaolin-black text-gray-300 border-white/15 hover:border-shaolin-gold/40 hover:text-white'
                }`}
              >
                {t(item.key)}
              </button>
            );
          })}
        </div>

        {preset === 'custom' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="block space-y-1">
              <span className="text-xs text-gray-400">{t('dashboard.range.from')}</span>
              <Input
                type="date"
                value={customRange.from}
                onChange={(e) =>
                  setCustomRange((prev) => ({ ...prev, from: e.target.value }))
                }
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-gray-400">{t('dashboard.range.to')}</span>
              <Input
                type="date"
                value={customRange.to}
                onChange={(e) =>
                  setCustomRange((prev) => ({ ...prev, to: e.target.value }))
                }
              />
            </label>
            {!rangeValid && (
              <p className="sm:col-span-2 text-xs text-red-400">
                {t('dashboard.range.invalidRange')}
              </p>
            )}
          </div>
        )}
      </Card>

      {/* Analytics Sections */}
      {rangeValid && (
        <div className="space-y-8">
          <AttendanceSection from={activeRange.from} to={activeRange.to} enabled={rangeValid} />
          <StudentsSection from={activeRange.from} to={activeRange.to} enabled={rangeValid} />
          <FinanceSection from={activeRange.from} to={activeRange.to} enabled={rangeValid} />
          <ProductsSection from={activeRange.from} to={activeRange.to} enabled={rangeValid} />
        </div>
      )}
    </div>
  );
}
