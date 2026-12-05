import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { Badge, Button, Card, Modal, PageHeader } from '../components/ui.jsx';
import { logoutAndReset } from '../offline/runtime.js';
import { useSyncStatus } from '../offline/status.js';
import { pendingCount, syncNow } from '../offline/sync.js';
import { useIsOwner } from '../useRole.js';

const MORE_ITEMS = [
  { to: '/admin/cashbook', key: 'nav.cashbook', icon: 'fa-solid fa-money-bill-transfer' },
  { to: '/admin/products', key: 'nav.products', icon: 'fa-solid fa-box-open' },
  { to: '/admin/orders', key: 'nav.orders', icon: 'fa-solid fa-bag-shopping', showOrderBadge: true },
  { to: '/admin/dues', key: 'nav.dues', icon: 'fa-solid fa-file-invoice-dollar' },
  { to: '/admin/belts', key: 'nav.belts', icon: 'fa-solid fa-award' },
  { to: '/admin/settings', key: 'nav.settings', icon: 'fa-solid fa-gear' },
  { to: '/admin/trash', key: 'nav.trash', icon: 'fa-solid fa-trash-can-arrow-up' },
  { to: '/admin/account', key: 'nav.ownerTools', icon: 'fa-solid fa-user-shield', ownerOnly: true },
  { to: '/admin/sync', key: 'nav.sync', icon: 'fa-solid fa-arrows-rotate', showPendingBadge: true },
];

export default function More() {
  const t = useT();
  const { fmtNum } = useFmt();
  const { lang, toggleLang } = useLang();
  const queryClient = useQueryClient();
  const { pending, failed } = useSyncStatus();
  const isOwner = useIsOwner();

  const ordersCountQuery = useQuery({
    queryKey: ['orders', 'new'],
    queryFn: () => get('/orders?status=new'),
  });
  const newOrdersCount = ordersCountQuery.data?.counts?.new ?? 0;

  const [logoutModalOpen, setLogoutModalOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);

  async function handleLogout() {
    const count = await pendingCount();
    if (count > 0) {
      setLogoutModalOpen(true);
      return;
    }
    await logoutAndReset(queryClient);
  }

  async function handleSyncBeforeLogout() {
    setLogoutBusy(true);
    try {
      await syncNow();
      const remaining = await pendingCount();
      if (remaining === 0) {
        await logoutAndReset(queryClient);
      }
    } finally {
      setLogoutBusy(false);
    }
  }

  async function handleForceLogout() {
    setLogoutBusy(true);
    try {
      await logoutAndReset(queryClient);
    } finally {
      setLogoutBusy(false);
    }
  }

  return (
    <div>
      <PageHeader title={t('nav.more')} />

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
        {MORE_ITEMS.filter((item) => !item.ownerOnly || isOwner).map((item) => (
          <Link key={item.to} to={item.to} className="block">
            <Card className="relative hover:border-shaolin-gold/50 transition-colors flex flex-col items-center justify-center text-center min-h-28 gap-2">
              {item.showPendingBadge && (pending > 0 || failed > 0) && (
                <Badge
                  tone={failed > 0 ? 'red' : 'yellow'}
                  className="absolute top-2.5 right-2.5 tabular-nums"
                >
                  {fmtNum(failed > 0 ? failed : pending)}
                </Badge>
              )}
              {item.showOrderBadge && newOrdersCount > 0 && (
                <Badge tone="gold" className="absolute top-2.5 right-2.5 tabular-nums">
                  {fmtNum(newOrdersCount)}
                </Badge>
              )}
              <div className="w-10 h-10 rounded-full bg-shaolin-gold/15 text-shaolin-gold flex items-center justify-center text-lg">
                <i className={item.icon} />
              </div>
              <span className="text-sm font-medium text-white">{t(item.key)}</span>
            </Card>
          </Link>
        ))}
      </div>

      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="text-sm font-medium text-gray-200">{t('common.language')}</div>
          <Button variant="secondary" onClick={toggleLang}>
            <i className="fa-solid fa-language" />
            {lang === 'en' ? t('common.bangla') : t('common.english')}
          </Button>
        </div>

        <div className="border-t border-white/10 pt-3">
          <Button variant="danger" onClick={handleLogout} className="w-full">
            <i className="fa-solid fa-right-from-bracket" />
            {t('nav.logout')}
          </Button>
        </div>
      </Card>

      <Modal
        open={logoutModalOpen}
        onClose={() => !logoutBusy && setLogoutModalOpen(false)}
        title={t('offline.logoutPendingTitle')}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setLogoutModalOpen(false)}
              disabled={logoutBusy}
            >
              {t('common.cancel')}
            </Button>
            <Button onClick={handleSyncBeforeLogout} loading={logoutBusy}>
              <i className="fa-solid fa-arrows-rotate" />
              {t('offline.syncNow')}
            </Button>
            <Button variant="danger" onClick={handleForceLogout} disabled={logoutBusy}>
              {t('offline.logoutAnyway')}
            </Button>
          </>
        }
      >
        <p className="text-sm text-gray-300">
          {t('offline.logoutPendingMessage', { count: fmtNum(pending) })}
        </p>
      </Modal>
    </div>
  );
}
