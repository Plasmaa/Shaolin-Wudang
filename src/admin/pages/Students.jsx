import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  MoneyText,
  PageHeader,
  Select,
  Spinner,
} from '../components/ui.jsx';
import BeltBadge from '../students/BeltBadge.jsx';

export default function Students() {
  const t = useT();
  const { lang } = useLang();
  const { fmtNum } = useFmt();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [status, setStatus] = useState('active');
  const [beltId, setBeltId] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(searchInput.trim()), 200);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const beltsQuery = useQuery({
    queryKey: ['belts'],
    queryFn: () => get('/belts'),
  });

  const studentsQuery = useQuery({
    queryKey: ['students', status, debouncedQ, beltId],
    queryFn: () => {
      const params = new URLSearchParams();
      params.set('status', status);
      if (debouncedQ) params.set('q', debouncedQ);
      if (beltId) params.set('belt_id', beltId);
      return get(`/students?${params.toString()}`);
    },
  });

  const belts = beltsQuery.data?.items || [];
  const students = studentsQuery.data?.items || [];
  const hasFilters = Boolean(debouncedQ || beltId || status !== 'active');

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('students.title')}
        actions={
          <Link to="/admin/students/new" className="hidden sm:inline-flex">
            <Button variant="primary">
              <i className="fa-solid fa-plus" />
              {t('students.addStudent')}
            </Button>
          </Link>
        }
      />

      {/* Search & Filters */}
      <Card className="space-y-3">
        <div className="relative">
          <i className="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm pointer-events-none" />
          <Input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t('students.searchPlaceholder')}
            className="pl-9"
          />
        </div>

        <div className="flex flex-col sm:flex-row gap-2 sm:items-center sm:justify-between">
          <div className="grid grid-cols-3 gap-1.5 bg-shaolin-black p-1 rounded-lg border border-white/10">
            {[
              { value: 'active', label: t('students.statusActive') },
              { value: 'left', label: t('students.statusLeft') },
              { value: 'all', label: t('students.statusAll') },
            ].map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStatus(opt.value)}
                className={`min-h-10 px-3 rounded-md text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
                  status === opt.value
                    ? 'bg-shaolin-gold text-shaolin-black font-semibold'
                    : 'text-gray-300 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <Select
            aria-label={t('students.filterBelt')}
            value={beltId}
            onChange={(e) => setBeltId(e.target.value)}
            className="sm:w-52"
          >
            <option value="">{t('students.allBelts')}</option>
            {belts.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {lang === 'bn' ? b.name_bn || b.name_en : b.name_en}
              </option>
            ))}
          </Select>
        </div>
      </Card>

      {/* Results */}
      {studentsQuery.isLoading ? (
        <div className="flex justify-center py-12">
          <Spinner size="lg" />
        </div>
      ) : studentsQuery.isError ? (
        <Card className="text-center py-8 space-y-3">
          <p className="text-sm text-red-400">{t('common.error')}</p>
          <Button variant="secondary" onClick={() => studentsQuery.refetch()}>
            {t('common.confirm')}
          </Button>
        </Card>
      ) : students.length === 0 ? (
        <EmptyState
          icon="fa-solid fa-users"
          title={t('students.emptyTitle')}
          description={hasFilters ? t('students.emptyFiltered') : t('students.emptyDesc')}
          action={
            !hasFilters && (
              <Link to="/admin/students/new">
                <Button variant="primary">
                  <i className="fa-solid fa-plus" />
                  {t('students.addStudent')}
                </Button>
              </Link>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {students.map((s) => (
            <Link key={s.id} to={`/admin/students/${s.id}`} className="block group">
              <Card className="h-full hover:border-shaolin-gold/45 transition-colors flex items-center gap-3">
                <Avatar photoUrl={s.photo_url} studentId={s.id} name={s.name} size="md" />

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-white truncate group-hover:text-shaolin-gold transition-colors">
                      {s.name}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                    <span className="text-xs text-gray-400 tabular-nums">
                      #{fmtNum(s.sn)}
                    </span>
                    {s.belt && <BeltBadge belt={s.belt} />}
                    {s.paused && <Badge tone="yellow">{t('students.paused')}</Badge>}
                    {s.status === 'left' && <Badge tone="red">{t('students.statusLeft')}</Badge>}
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <MoneyText amount={s.balance} lang={lang} className="text-sm" />
                  <div className="text-[11px] text-gray-500">
                    {s.balance > 0
                      ? t('students.balanceDue')
                      : s.balance < 0
                        ? t('students.balanceAdvance')
                        : t('students.balanceSettled')}
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {/* Mobile Floating Action Button */}
      <Link
        to="/admin/students/new"
        aria-label={t('students.addStudent')}
        className="sm:hidden fixed bottom-20 right-4 z-30 w-14 h-14 rounded-full bg-shaolin-gold text-shaolin-black shadow-lg shadow-black/50 flex items-center justify-center text-xl hover:bg-yellow-500 active:scale-95 transition-transform"
      >
        <i className="fa-solid fa-plus" />
      </Link>
    </div>
  );
}
