import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { post } from '../api.js';
import { useLang, useT } from '../i18n/index.jsx';
import { Button, Card, PageHeader } from '../components/ui.jsx';

const MORE_ITEMS = [
  { to: '/admin/cashbook', key: 'nav.cashbook', icon: 'fa-solid fa-money-bill-transfer' },
  { to: '/admin/products', key: 'nav.products', icon: 'fa-solid fa-box-open' },
  { to: '/admin/dues', key: 'nav.dues', icon: 'fa-solid fa-file-invoice-dollar' },
  { to: '/admin/belts', key: 'nav.belts', icon: 'fa-solid fa-award' },
  { to: '/admin/settings', key: 'nav.settings', icon: 'fa-solid fa-gear' },
];

export default function More() {
  const t = useT();
  const { lang, toggleLang } = useLang();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  async function handleLogout() {
    try {
      await post('/auth/logout');
    } catch {
      // Ignore errors on logout and clear local session state
    }
    queryClient.removeQueries({ queryKey: ['auth'] });
    navigate('/admin/login', { replace: true });
  }

  return (
    <div>
      <PageHeader title={t('nav.more')} />

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
        {MORE_ITEMS.map((item) => (
          <Link key={item.to} to={item.to} className="block">
            <Card className="hover:border-shaolin-gold/50 transition-colors flex flex-col items-center justify-center text-center min-h-28 gap-2">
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
    </div>
  );
}
