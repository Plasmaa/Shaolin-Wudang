import React, { useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get } from './api.js';
import { useFmt, useLang, useT } from './i18n/index.jsx';
import { Badge, Button, Modal } from './components/ui.jsx';
import AppUpdateBanner from './components/AppUpdateBanner.jsx';
import { logoutAndReset } from './offline/runtime.js';
import { useSyncStatus } from './offline/status.js';
import { pendingCount, syncNow } from './offline/sync.js';
import logoRound from '../assets/logo-round.webp';
import { useIsOwner } from './useRole.js';

const SIDEBAR_ITEMS = [
  { to: '/admin', key: 'nav.dashboard', icon: 'fa-solid fa-chart-line', end: true },
  { to: '/admin/attendance', key: 'nav.attendance', icon: 'fa-solid fa-clipboard-user' },
  { to: '/admin/students', key: 'nav.students', icon: 'fa-solid fa-users' },
  { to: '/admin/khata', key: 'nav.khata', icon: 'fa-solid fa-book' },
  { to: '/admin/cashbook', key: 'nav.cashbook', icon: 'fa-solid fa-money-bill-transfer' },
  { to: '/admin/products', key: 'nav.products', icon: 'fa-solid fa-box-open' },
  { to: '/admin/orders', key: 'nav.orders', icon: 'fa-solid fa-bag-shopping', showOrderBadge: true },
  { to: '/admin/dues', key: 'nav.dues', icon: 'fa-solid fa-file-invoice-dollar' },
  { to: '/admin/belts', key: 'nav.belts', icon: 'fa-solid fa-award' },
  { to: '/admin/settings', key: 'nav.settings', icon: 'fa-solid fa-gear' },
  { to: '/admin/trash', key: 'nav.trash', icon: 'fa-solid fa-trash-can-arrow-up' },
  { to: '/admin/account', key: 'nav.ownerTools', icon: 'fa-solid fa-user-shield', ownerOnly: true },
];

const MOBILE_TABS = [
  { to: '/admin', key: 'nav.dashboard', icon: 'fa-solid fa-chart-line', end: true },
  { to: '/admin/attendance', key: 'nav.attendance', icon: 'fa-solid fa-clipboard-user' },
  { to: '/admin/students', key: 'nav.students', icon: 'fa-solid fa-users' },
  { to: '/admin/khata', key: 'nav.khata', icon: 'fa-solid fa-book' },
  { to: '/admin/more', key: 'nav.more', icon: 'fa-solid fa-bars' },
];

function SyncPill({ compact = false }) {
  const t = useT();
  const { fmtNum } = useFmt();
  const { online, syncing, pending, failed } = useSyncStatus();

  let label = t('offline.pillSynced');
  let tone = 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';

  if (failed > 0) {
    label = t('offline.pillFailed', { count: fmtNum(failed) });
    tone = 'bg-red-500/15 text-red-300 border-red-500/40';
  } else if (syncing) {
    label = t('offline.pillSyncing');
    tone = 'bg-shaolin-gold/15 text-shaolin-gold border-shaolin-gold/40';
  } else if (!online) {
    label = t('offline.pillOfflinePending', { count: fmtNum(pending) });
    tone = 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  } else if (pending > 0) {
    label = t('offline.pillPending', { count: fmtNum(pending) });
    tone = 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }

  return (
    <Link
      to="/admin/sync"
      className={`inline-flex items-center justify-center gap-1.5 rounded-full border font-medium transition-colors ${tone} ${
        compact ? 'px-3 py-1 text-xs min-h-8 shadow-sm' : 'w-full px-3 min-h-10 text-xs'
      }`}
    >
      {syncing && <i className="fa-solid fa-arrows-rotate animate-spin text-[11px]" />}
      <span className="truncate">{label}</span>
    </Link>
  );
}

export default function Layout() {
  const t = useT();
  const { fmtNum } = useFmt();
  const { lang, toggleLang } = useLang();
  const queryClient = useQueryClient();
  const { pending } = useSyncStatus();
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
    <div className="min-h-screen bg-shaolin-black text-white">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:flex-col md:w-60 md:fixed md:inset-y-0 md:left-0 bg-shaolin-dark border-r border-shaolin-gold/20 z-30">
        <div className="px-4 py-4 border-b border-shaolin-gold/20 flex items-center gap-3">
          <img src={logoRound} alt="" width={44} height={44} className="w-11 h-11 rounded-full shrink-0" />
          <div className="min-w-0">
            <div className="text-sm font-bold text-shaolin-gold tracking-wide uppercase leading-tight">
              {t('app.title')}
            </div>
            <div className="text-xs text-gray-400">{t('app.subtitle')}</div>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {SIDEBAR_ITEMS.filter((item) => !item.ownerOnly || isOwner).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 min-h-11 rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-shaolin-gold/15 text-shaolin-gold border border-shaolin-gold/30'
                    : 'text-gray-300 hover:text-white hover:bg-white/5 border border-transparent'
                }`
              }
            >
              <i className={`${item.icon} w-5 text-center`} />
              <span className="flex-1 truncate">{t(item.key)}</span>
              {item.showOrderBadge && newOrdersCount > 0 && (
                <Badge tone="gold" className="tabular-nums">
                  {fmtNum(newOrdersCount)}
                </Badge>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="p-3 border-t border-shaolin-gold/20 space-y-2">
          <SyncPill />
          <Button variant="secondary" onClick={toggleLang} className="w-full justify-start">
            <i className="fa-solid fa-language w-5 text-center" />
            <span>{lang === 'en' ? t('common.bangla') : t('common.english')}</span>
          </Button>
          <Button
            variant="ghost"
            onClick={handleLogout}
            className="w-full justify-start text-red-400 hover:text-red-300"
          >
            <i className="fa-solid fa-right-from-bracket w-5 text-center" />
            <span>{t('nav.logout')}</span>
          </Button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="md:pl-60 min-h-screen">
        {/* Mobile top-right sync chip above content */}
        <div className="md:hidden flex justify-end px-4 pt-3 -mb-2">
          <SyncPill compact />
        </div>

        <main className="max-w-6xl mx-auto px-4 py-5 pb-24 md:py-7 md:pb-8">
          <AppUpdateBanner />
          <Outlet />
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-shaolin-dark border-t border-shaolin-gold/20 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex items-stretch">
          {MOBILE_TABS.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              end={tab.end}
              className={({ isActive }) =>
                `flex-1 min-h-14 py-1.5 flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                  isActive ? 'text-shaolin-gold' : 'text-gray-400 hover:text-white'
                }`
              }
            >
              <i className={`${tab.icon} text-base`} />
              <span className="truncate max-w-full px-1">{t(tab.key)}</span>
            </NavLink>
          ))}
        </div>
      </nav>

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
