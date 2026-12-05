import React, { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { newId } from '../../../shared/ids';
import { get, post, put } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  PageHeader,
} from '../components/ui.jsx';
import { waLink } from '../lib/whatsapp.js';
import {
  getApiErrorMessage,
  invalidateMoneyQueries,
  todayDhaka,
  useSettings,
} from '../money/helpers.js';
import { QueryError, QueryLoading, Toast, useToast } from '../money/components.jsx';
import { NewSaleModal } from './Products.jsx';

const ORDER_TABS = ['new', 'confirmed', 'completed', 'cancelled'];

const STATUS_TONES = {
  new: 'gold',
  confirmed: 'blue',
  completed: 'green',
  cancelled: 'red',
};

function formatOrderTime(raw, lang) {
  if (!raw) return '';
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return raw;
  return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Dhaka',
  }).format(dt);
}

export default function Orders() {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtNum } = useFmt();
  const qc = useQueryClient();
  const { toast, showToast, clearToast } = useToast();

  const [status, setStatus] = useState('new');
  const [cancelTarget, setCancelTarget] = useState(null);
  const [completeTarget, setCompleteTarget] = useState(null);

  const settingsQuery = useSettings();
  const countryCode = settingsQuery.data?.settings?.whatsapp_country_code || '880';

  const ordersQuery = useQuery({
    queryKey: ['orders', status],
    queryFn: () => get(`/orders?status=${status}`),
    placeholderData: keepPreviousData,
  });

  const productsQuery = useQuery({
    queryKey: ['products'],
    queryFn: () => get('/products?active=1'),
  });

  const statusMut = useMutation({
    mutationFn: ({ id, nextStatus, saleId }) => {
      const payload = { status: nextStatus };
      if (saleId != null) payload.sale_id = saleId;
      return put(`/orders/${id}`, payload);
    },
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ['orders'] });
      if (vars.nextStatus === 'confirmed') {
        showToast(t('orders.confirmedToast'));
      } else if (vars.nextStatus === 'cancelled') {
        setCancelTarget(null);
        showToast(t('orders.cancelledToast'));
      } else if (vars.nextStatus === 'completed') {
        invalidateMoneyQueries(qc);
        qc.invalidateQueries({ queryKey: ['products'] });
        qc.invalidateQueries({ queryKey: ['sales'] });
        showToast(t('orders.completedToast'));
      }
    },
    onError: (err, vars) => {
      if (vars.nextStatus === 'cancelled') {
        setCancelTarget(null);
      }
      if (vars.nextStatus === 'completed') {
        showToast(t('orders.completeLinkError'), 'error');
      } else {
        showToast(getApiErrorMessage(err, t), 'error');
      }
    },
  });

  const orders = ordersQuery.data?.items || [];
  const counts = ordersQuery.data?.counts || {
    new: 0,
    confirmed: 0,
    completed: 0,
    cancelled: 0,
  };
  const products = productsQuery.data?.items || [];

  async function handleCompleteSaved(order, sale, meta) {
    if (!sale?.id) return;
    try {
      const deliveryCharge = Number(order.delivery_charge) || 0;
      let deliveryTxnId = null;
      if (deliveryCharge > 0) {
        const { txn } = await post('/txns', {
          id: newId(),
          date: meta?.date || todayDhaka(),
          direction: 'in',
          amount: deliveryCharge,
          category: 'delivery',
          method: meta?.method || 'cash',
          note: `Delivery charge - online order #${order.id}`,
        });
        deliveryTxnId = txn?.id ?? null;
      }
      await put(`/orders/${order.id}`, {
        status: 'completed',
        sale_id: sale.id,
        delivery_txn_id: deliveryTxnId,
      });
      qc.invalidateQueries({ queryKey: ['orders'] });
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['sales'] });
      invalidateMoneyQueries(qc);
      showToast(t('orders.completedToast'));
    } catch {
      showToast(t('orders.completeLinkError'), 'error');
    }
  }

  return (
    <div>
      <Toast toast={toast} onDismiss={clearToast} />

      <PageHeader title={t('orders.title')} subtitle={t('orders.subtitle')} />

      {/* Status Tabs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-1 rounded-xl bg-shaolin-dark border border-white/10 mb-5">
        {ORDER_TABS.map((tabKey) => {
          const active = status === tabKey;
          const count = counts[tabKey] ?? 0;
          return (
            <button
              key={tabKey}
              type="button"
              onClick={() => setStatus(tabKey)}
              className={`min-h-11 px-3 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                active
                  ? 'bg-shaolin-gold text-shaolin-black font-semibold'
                  : 'text-gray-300 hover:text-white'
              }`}
            >
              <span>{t(`orders.tabs.${tabKey}`)}</span>
              <span
                className={`inline-flex items-center justify-center min-w-5 px-1.5 py-0.5 rounded-full text-[11px] tabular-nums ${
                  active ? 'bg-shaolin-black/20 text-shaolin-black' : 'bg-white/10 text-gray-300'
                }`}
              >
                {fmtNum(count)}
              </span>
            </button>
          );
        })}
      </div>

      {ordersQuery.isLoading ? (
        <QueryLoading />
      ) : ordersQuery.isError ? (
        <QueryError error={ordersQuery.error} onRetry={ordersQuery.refetch} />
      ) : orders.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-bag-shopping"
          title={t('orders.emptyTitle', { status: t(`orders.tabs.${status}`).toLowerCase() })}
          description={t('orders.emptyDesc')}
        />
      ) : (
        <div className="space-y-3">
          {orders.map((order) => {
            const whatsappHref = waLink(order.phone, '', countryCode);
            const busyThis =
              statusMut.isPending && statusMut.variables?.id === order.id;

            return (
              <Card key={order.id} className="space-y-3">
                {/* Top row: customer, time, status */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-bold text-white truncate">
                        {order.customer_name}
                      </h2>
                      <span className="text-xs text-gray-400 tabular-nums">
                        {t('orders.orderNumber', { id: String(order.id) })}
                      </span>
                    </div>
                    <div className="text-xs text-gray-400 mt-0.5">
                      {formatOrderTime(order.created_at, lang)}
                    </div>
                  </div>
                  <Badge tone={STATUS_TONES[order.status] || 'default'}>
                    {t(`orders.tabs.${order.status}`)}
                  </Badge>
                </div>

                {/* Phone + Call + WhatsApp */}
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={`tel:${order.phone}`}
                    className="inline-flex items-center gap-1.5 min-h-10 px-3 py-1.5 rounded-lg bg-shaolin-black border border-white/15 text-sm text-white hover:border-shaolin-gold transition-colors"
                  >
                    <i className="fa-solid fa-phone text-shaolin-gold text-xs" />
                    <span className="tabular-nums">{order.phone}</span>
                  </a>
                  {whatsappHref && (
                    <a
                      href={whatsappHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 min-h-10 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-sm font-medium text-emerald-300 hover:bg-emerald-500/25 transition-colors"
                    >
                      <i className="fa-brands fa-whatsapp" />
                      <span>{t('orders.whatsapp')}</span>
                    </a>
                  )}
                </div>

                {/* Fulfillment */}
                <div className="p-2.5 rounded-lg bg-shaolin-black border border-white/10 text-xs text-gray-200 flex items-start gap-2">
                  <i
                    className={`fa-solid ${
                      order.fulfillment === 'delivery' ? 'fa-truck' : 'fa-store'
                    } text-shaolin-gold mt-0.5 shrink-0`}
                  />
                  <div className="min-w-0">
                    {order.fulfillment === 'delivery' ? (
                      <>
                        <span className="font-semibold text-white">
                          {t('orders.delivery')}:{' '}
                        </span>
                        <span className="break-words text-gray-300">{order.address}</span>
                      </>
                    ) : (
                      <span className="font-semibold text-white">{t('orders.pickupAddress')}</span>
                    )}
                  </div>
                </div>

                {/* Items & Subtotal / Delivery */}
                <div className="text-xs sm:text-sm text-gray-200 space-y-1.5 pt-2 border-t border-white/10">
                  {(order.items || []).map((it) => (
                    <div key={it.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">
                        {it.name} × {fmtNum(it.qty)}
                      </span>
                      <span className="tabular-nums text-gray-300 shrink-0">
                        {fmtMoney(it.qty * it.unit_price)}
                      </span>
                    </div>
                  ))}
                  {order.note && (
                    <p className="text-xs text-gray-400 pt-1 break-words">
                      <i className="fa-regular fa-note-sticky mr-1.5" />
                      {order.note}
                    </p>
                  )}
                  <div className="pt-2 mt-2 border-t border-white/10 space-y-1 text-xs text-gray-300">
                    <div className="flex items-center justify-between gap-2">
                      <span>{t('orders.subtotal')}</span>
                      <span className="tabular-nums">{fmtMoney(order.subtotal ?? order.total)}</span>
                    </div>
                    {(order.fulfillment === 'delivery' || (order.delivery_charge ?? 0) > 0) && (
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          {order.delivery_zone
                            ? t('orders.deliveryFeeLine', {
                                zone: t(
                                  order.delivery_zone === 'inside_dhaka'
                                    ? 'orders.insideDhaka'
                                    : 'orders.outsideDhaka',
                                ),
                              })
                            : t('orders.deliveryFee')}
                        </span>
                        <span className="tabular-nums">{fmtMoney(order.delivery_charge ?? 0)}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Total & Actions */}
                <div className="pt-2.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="text-xs text-gray-400 mr-2">{t('money.total')}</span>
                    <span className="text-base font-bold text-shaolin-gold tabular-nums">
                      {fmtMoney(order.total)}
                    </span>
                  </div>

                  {(order.status === 'new' || order.status === 'confirmed') && (
                    <div className="flex flex-wrap gap-2">
                      {order.status === 'new' && (
                        <Button
                          onClick={() =>
                            statusMut.mutate({ id: order.id, nextStatus: 'confirmed' })
                          }
                          loading={
                            busyThis && statusMut.variables?.nextStatus === 'confirmed'
                          }
                          disabled={busyThis}
                        >
                          <i className="fa-solid fa-check" />
                          {t('orders.confirm')}
                        </Button>
                      )}
                      {order.status === 'confirmed' && (
                        <Button
                          onClick={() => setCompleteTarget(order)}
                          disabled={busyThis}
                        >
                          <i className="fa-solid fa-cash-register" />
                          {t('orders.complete')}
                        </Button>
                      )}
                      <Button
                        variant="danger"
                        onClick={() => setCancelTarget(order)}
                        disabled={busyThis}
                      >
                        <i className="fa-solid fa-xmark" />
                        {t('orders.cancelOrder')}
                      </Button>
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {completeTarget && (
        <NewSaleModal
          key={`complete-order-${completeTarget.id}`}
          open={Boolean(completeTarget)}
          onClose={() => setCompleteTarget(null)}
          products={products}
          initial={{
            items: (completeTarget.items || []).map((it) => ({
              product_id: it.product_id,
              qty: it.qty,
              unit_price: it.unit_price,
              name: it.name,
            })),
            party_id: null,
            paid: completeTarget.subtotal ?? completeTarget.total,
            note: `Online order #${completeTarget.id}`,
          }}
          onSaved={(sale, meta) => handleCompleteSaved(completeTarget, sale, meta)}
        />
      )}

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={() =>
          cancelTarget &&
          statusMut.mutate({ id: cancelTarget.id, nextStatus: 'cancelled' })
        }
        title={t('orders.cancelTitle')}
        message={
          cancelTarget
            ? t('orders.cancelMessage', {
                id: String(cancelTarget.id),
                name: cancelTarget.customer_name,
              })
            : ''
        }
        confirmLabel={t('orders.cancelOrder')}
        cancelLabel={t('common.back')}
        loading={statusMut.isPending && statusMut.variables?.nextStatus === 'cancelled'}
      />
    </div>
  );
}
