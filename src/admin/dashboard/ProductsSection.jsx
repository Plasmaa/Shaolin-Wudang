import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../api.js';
import { Button, Card, Spinner } from '../components/ui.jsx';
import { useFmt, useLang, useT } from '../i18n/index.jsx';

export default function ProductsSection({ from, to, enabled = true }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtNum } = useFmt();

  const query = useQuery({
    queryKey: ['analytics', 'products', from, to],
    queryFn: () =>
      get(`/analytics/products?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    enabled,
  });

  const items = query.data?.items || [];

  const getProductName = (item) =>
    lang === 'bn' ? item.name_bn || item.name_en : item.name_en;

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold text-white flex items-center gap-2">
        <i className="fa-solid fa-box-open text-shaolin-gold" />
        <span>{t('dashboard.sections.products')}</span>
      </h2>

      <Card className="min-w-0">
        <div className="mb-3">
          <h3 className="text-sm sm:text-base font-semibold text-white">
            {t('dashboard.charts.productsTitle')}
          </h3>
          <p className="text-xs text-gray-400 mt-0.5">
            {t('dashboard.charts.productsSubtitle')}
          </p>
        </div>

        {query.isLoading ? (
          <div className="py-10 flex justify-center">
            <Spinner />
          </div>
        ) : query.isError ? (
          <div className="py-6 text-center space-y-2">
            <p className="text-sm text-red-400">{t('common.error')}</p>
            <Button variant="secondary" onClick={() => query.refetch()} className="text-xs">
              {t('dashboard.charts.retry')}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-gray-400 py-4">{t('dashboard.charts.noProductSales')}</p>
        ) : (
          <>
            {/* Mobile card list */}
            <div className="md:hidden space-y-2.5">
              {items.map((item) => (
                <div
                  key={item.product_id}
                  className="p-3 rounded-lg bg-shaolin-black/60 border border-white/10 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-white truncate">
                      {getProductName(item)}
                    </span>
                    <span className="text-xs text-shaolin-gold font-medium tabular-nums shrink-0">
                      {t('dashboard.charts.qtyCol')}: {fmtNum(item.qty)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <div className="text-gray-400">{t('dashboard.charts.revenueCol')}</div>
                      <div className="text-white font-medium tabular-nums">
                        {fmtMoney(item.revenue)}
                      </div>
                    </div>
                    <div>
                      <div className="text-gray-400">{t('dashboard.charts.costCol')}</div>
                      <div className="text-gray-300 font-medium tabular-nums">
                        {fmtMoney(item.cost)}
                      </div>
                    </div>
                    <div>
                      <div className="text-gray-400">{t('dashboard.charts.marginCol')}</div>
                      <div
                        className={`font-semibold tabular-nums ${
                          Number(item.margin) >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {fmtMoney(item.margin)}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="border-b border-white/10 text-xs text-gray-400 uppercase">
                    <th className="py-2.5 pr-4 font-medium">{t('dashboard.charts.productCol')}</th>
                    <th className="py-2.5 px-3 text-right font-medium">
                      {t('dashboard.charts.qtyCol')}
                    </th>
                    <th className="py-2.5 px-3 text-right font-medium">
                      {t('dashboard.charts.revenueCol')}
                    </th>
                    <th className="py-2.5 px-3 text-right font-medium">
                      {t('dashboard.charts.costCol')}
                    </th>
                    <th className="py-2.5 pl-3 text-right font-medium">
                      {t('dashboard.charts.marginCol')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {items.map((item) => (
                    <tr key={item.product_id} className="hover:bg-white/[0.02]">
                      <td className="py-2.5 pr-4 font-medium text-white">
                        {getProductName(item)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-gray-200 tabular-nums">
                        {fmtNum(item.qty)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-white tabular-nums">
                        {fmtMoney(item.revenue)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-gray-300 tabular-nums">
                        {fmtMoney(item.cost)}
                      </td>
                      <td
                        className={`py-2.5 pl-3 text-right font-semibold tabular-nums ${
                          Number(item.margin) >= 0 ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {fmtMoney(item.margin)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>
    </section>
  );
}
