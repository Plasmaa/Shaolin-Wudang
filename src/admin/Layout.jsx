import React from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { post } from './api.js';
import { useLang, useT } from './i18n/index.jsx';
import { Button } from './components/ui.jsx';

const SIDEBAR_ITEMS = [
  { to: '/admin', key: 'nav.dashboard', icon: 'fa-solid fa-chart-line', end: true },
  { to: '/admin/attendance', key: 'nav.attendance', icon: 'fa-solid fa-clipboard-user' },
  { to: '/admin/students', key: 'nav.students', icon: 'fa-solid fa-users' },
  { to: '/admin/khata', key: 'nav.khata', icon: 'fa-solid fa-book' },
  { to: '/admin/cashbook', key: 'nav.cashbook', icon: 'fa-solid fa-money-bill-transfer' },
  { to: '/admin/products', key: 'nav.products', icon: 'fa-solid fa-box-open' },
  { to: '/admin/dues', key: 'nav.dues', icon: 'fa-solid fa-file-invoice-dollar' },
  { to: '/admin/belts', key: 'nav.belts', icon: 'fa-solid fa-award' },
  { to: '/admin/settings', key: 'nav.settings', icon: 'fa-solid fa-gear' },
];

const MOBILE_TABS = [
  { to: '/admin', key: 'nav.dashboard', icon: 'fa-solid fa-chart-line', end: true },
  { to: '/admin/attendance', key: 'nav.attendance', icon: 'fa-solid fa-clipboard-user' },
  { to: '/admin/students', key: 'nav.students', icon: 'fa-solid fa-users' },
  { to: '/admin/khata', key: 'nav.khata', icon: 'fa-solid fa-book' },
  { to: '/admin/more', key: 'nav.more', icon: 'fa-solid fa-bars' },
];

export default function Layout() {
  const t = useT();
  const { lang, toggleLang } = useLang();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  async function handleLogout() {
    try {
      await post('/auth/logout');
    } catch {
      // Ignore logout network failure and clear auth state
    }
    queryClient.removeQueries({ queryKey: ['auth'] });
    navigate('/admin/login', { replace: true });
  }

  return (
    <div className="min-h-screen bg-shaolin-black text-white">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:flex-col md:w-60 md:fixed md:inset-y-0 md:left-0 bg-shaolin-dark border-r border-shaolin-gold/20 z-30">
        <div className="px-5 py-4 border-b border-shaolin-gold/20">
          <div className="text-base font-bold text-shaolin-gold tracking-wide uppercase">
            {t('app.title')}
          </div>
          <div className="text-xs text-gray-400">{t('app.subtitle')}</div>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {SIDEBAR_ITEMS.map((item) => (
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
              <span>{t(item.key)}</span>
            </NavLink>
          ))}
        </nav>

        <div className="p-3 border-t border-shaolin-gold/20 space-y-2">
          <Button variant="secondary" onClick={toggleLang} className="w-full justify-start">
            <i className="fa-solid fa-language w-5 text-center" />
            <span>{lang === 'en' ? t('common.bangla') : t('common.english')}</span>
          </Button>
          <Button variant="ghost" onClick={handleLogout} className="w-full justify-start text-red-400 hover:text-red-300">
            <i className="fa-solid fa-right-from-bracket w-5 text-center" />
            <span>{t('nav.logout')}</span>
          </Button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="md:pl-60 min-h-screen">
        <main className="max-w-6xl mx-auto px-4 py-5 pb-24 md:py-7 md:pb-8">
          <Outlet />
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-shaolin-dark/95 backdrop-blur border-t border-shaolin-gold/20 pb-[env(safe-area-inset-bottom)]"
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
    </div>
  );
}
