import React from 'react';
import { Button, Card, Spinner } from '../components/ui.jsx';
import { fmtMoney, fmtNum, useT } from '../i18n/index.jsx';

export function ChartCard({
  title,
  takeaway,
  isLoading,
  isError,
  onRetry,
  isEmpty,
  emptyText,
  children,
  className = '',
}) {
  const t = useT();

  return (
    <Card className={`min-w-0 flex flex-col ${className}`}>
      <div className="mb-3">
        <h3 className="text-sm sm:text-base font-semibold text-white">{title}</h3>
        {takeaway && !isLoading && !isError && (
          <p className="text-xs text-gray-400 mt-0.5 truncate" title={takeaway}>
            {takeaway}
          </p>
        )}
      </div>

      {isLoading ? (
        <div className="h-[220px] md:h-[280px] flex items-center justify-center">
          <Spinner />
        </div>
      ) : isError ? (
        <div className="h-[220px] md:h-[280px] flex flex-col items-center justify-center gap-2 text-center px-4">
          <p className="text-sm text-red-400">{t('common.error')}</p>
          {onRetry && (
            <Button variant="secondary" onClick={onRetry} className="min-h-11 text-xs">
              <i className="fa-solid fa-rotate-right" />
              {t('dashboard.charts.retry')}
            </Button>
          )}
        </div>
      ) : isEmpty ? (
        <div className="h-[220px] md:h-[280px] flex flex-col items-center justify-center text-center px-4 border border-dashed border-white/10 rounded-lg bg-shaolin-black/40">
          <i className="fa-solid fa-chart-simple text-gray-500 text-lg mb-2" />
          <p className="text-xs sm:text-sm text-gray-400">
            {emptyText || t('dashboard.charts.noChartData')}
          </p>
        </div>
      ) : (
        <div className="w-full h-[220px] md:h-[280px] min-w-0">{children}</div>
      )}
    </Card>
  );
}

export function ChartTooltip({
  active,
  payload,
  label,
  lang = 'en',
  valueType = 'num',
  formatLabel,
}) {
  if (!active || !payload || payload.length === 0) return null;

  const displayLabel = formatLabel ? formatLabel(label, payload[0]?.payload) : label;

  const formatVal = (val, item) => {
    if (valueType === 'money') return fmtMoney(val, lang);
    if (valueType === 'percent' || item?.unit === '%') return `${fmtNum(val, lang)}%`;
    return fmtNum(val, lang);
  };

  return (
    <div className="bg-[#0f0f0f] border border-shaolin-gold/35 rounded-lg px-3 py-2 text-xs shadow-xl max-w-xs">
      {displayLabel !== undefined && displayLabel !== '' && (
        <div className="font-semibold text-shaolin-gold mb-1">{displayLabel}</div>
      )}
      <div className="space-y-1">
        {payload.map((entry, idx) => (
          <div key={`${entry.dataKey}-${idx}`} className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-gray-300 truncate">
              <span
                className="w-2.5 h-2.5 rounded-xs shrink-0"
                style={{ backgroundColor: entry.color || entry.payload?.color_hex || '#d4af37' }}
              />
              <span className="truncate">{entry.name || entry.dataKey}</span>
            </span>
            <span className="font-semibold text-white tabular-nums shrink-0">
              {formatVal(entry.value, entry)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
