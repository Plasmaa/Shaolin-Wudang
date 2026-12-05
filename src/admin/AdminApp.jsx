import React, { Suspense, lazy, useEffect } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { get } from './api.js';
import { LangProvider, useT } from './i18n/index.jsx';
import { Button, Card, Spinner } from './components/ui.jsx';
import { db } from './offline/runtime.js';
import { clearAuthRequired, refreshSyncStatus, useSyncStatus } from './offline/status.js';
import { addPullListener, startSyncLoop, syncNow } from './offline/sync.js';
import Layout from './Layout.jsx';
import Login from './pages/Login.jsx';
import './appUpdate.js';

const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Attendance = lazy(() => import('./pages/Attendance.jsx'));
const Students = lazy(() => import('./pages/Students.jsx'));
const StudentForm = lazy(() => import('./pages/StudentForm.jsx'));
const StudentDetail = lazy(() => import('./pages/StudentDetail.jsx'));
const Belts = lazy(() => import('./pages/Belts.jsx'));
const Khata = lazy(() => import('./pages/Khata.jsx'));
const PartyStatement = lazy(() => import('./pages/PartyStatement.jsx'));
const Cashbook = lazy(() => import('./pages/Cashbook.jsx'));
const Products = lazy(() => import('./pages/Products.jsx'));
const Orders = lazy(() => import('./pages/Orders.jsx'));
const Trash = lazy(() => import('./pages/Trash.jsx'));
const Account = lazy(() => import('./pages/Account.jsx'));
const Dues = lazy(() => import('./pages/Dues.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const More = lazy(() => import('./pages/More.jsx'));
const Sync = lazy(() => import('./pages/Sync.jsx'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 30_000,
    },
  },
});

function AuthenticatedShell({ children }) {
  const t = useT();
  const location = useLocation();
  const { ready, syncing, authRequired } = useSyncStatus();

  useEffect(() => startSyncLoop(), []);

  if (!ready) {
    return (
      <div className="min-h-screen bg-shaolin-black text-white flex items-center justify-center p-4">
        <Card className="max-w-sm w-full text-center space-y-4 p-6">
          <div className="flex justify-center">
            <Spinner size="lg" />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-shaolin-gold">
              {t('offline.downloadingTitle')}
            </h1>
            <p className="text-xs text-gray-400">
              {syncing ? t('offline.downloadingDesc') : t('offline.downloadFailed')}
            </p>
          </div>
          {!syncing && (
            <Button onClick={() => syncNow()} className="w-full">
              <i className="fa-solid fa-rotate-right" />
              {t('offline.retry')}
            </Button>
          )}
        </Card>
      </div>
    );
  }

  return (
    <>
      {authRequired && (
        <div
          role="alert"
          className="relative z-40 bg-amber-500/15 border-b border-amber-500/40 text-amber-200 px-4 py-2.5 text-xs sm:text-sm flex items-center justify-between gap-3 md:pl-64"
        >
          <div className="flex items-center gap-2 min-w-0">
            <i className="fa-solid fa-triangle-exclamation text-amber-400 shrink-0" />
            <span>{t('offline.sessionExpiredBanner')}</span>
          </div>
          <Link
            to="/admin/login"
            state={{ from: location.pathname + location.search }}
            className="shrink-0 px-3 py-1.5 rounded-lg bg-shaolin-gold text-shaolin-black font-semibold text-xs hover:bg-yellow-500 transition-colors"
          >
            {t('offline.signInAgain')}
          </Link>
        </div>
      )}
      {children}
    </>
  );
}

function AuthGate({ children }) {
  const t = useT();
  const location = useLocation();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      await refreshSyncStatus(db);
      try {
        const res = await get('/auth/me');
        if (res?.user) {
          await db.meta.put({ key: 'user', value: res.user });
          clearAuthRequired();
        }
        return res;
      } catch (err) {
        if (err?.code === 'offline' || err?.offline) {
          const cached = await db.meta.get('user').catch(() => null);
          if (cached?.value) {
            return { user: cached.value, offline: true };
          }
          const offlineNoUser = new Error('offline_no_user');
          offlineNoUser.code = 'offline_no_user';
          throw offlineNoUser;
        }
        throw err;
      }
    },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-shaolin-black flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (isError && error?.code === 'offline_no_user') {
    return (
      <div className="min-h-screen bg-shaolin-black text-white flex items-center justify-center p-4">
        <Card className="max-w-sm w-full text-center space-y-4 p-6">
          <div className="w-12 h-12 mx-auto rounded-full bg-amber-500/15 text-amber-300 flex items-center justify-center text-xl">
            <i className="fa-solid fa-wifi" />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-shaolin-gold">
              {t('offline.firstSignInOfflineTitle')}
            </h1>
            <p className="text-sm text-gray-300">{t('offline.firstSignInOffline')}</p>
          </div>
          <Button onClick={() => refetch()} className="w-full">
            <i className="fa-solid fa-rotate-right" />
            {t('offline.retry')}
          </Button>
        </Card>
      </div>
    );
  }

  if (isError || !data?.user) {
    return (
      <Navigate
        to="/admin/login"
        state={{ from: location.pathname + location.search }}
        replace
      />
    );
  }

  return <AuthenticatedShell>{children}</AuthenticatedShell>;
}

export default function AdminApp() {
  useEffect(() => addPullListener(() => queryClient.invalidateQueries()), []);

  // Warm the page chunks after first paint so tab switches don't wait on the network.
  useEffect(() => {
    const id = setTimeout(() => {
      import('./pages/Attendance.jsx');
      import('./pages/Students.jsx');
      import('./pages/StudentDetail.jsx');
      import('./pages/Khata.jsx');
      import('./pages/PartyStatement.jsx');
      import('./pages/Dues.jsx');
      import('./pages/Orders.jsx');
      import('./pages/More.jsx');
      import('./pages/Sync.jsx');
    }, 2000);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/admin-manifest.webmanifest';
    document.head.appendChild(link);

    // Bangla font is only needed inside the admin panel (public site is English).
    const font = document.createElement('link');
    font.rel = 'stylesheet';
    font.href =
      'https://fonts.googleapis.com/css2?family=Noto+Sans+Bengali:wght@400;600;700&display=swap';
    document.head.appendChild(font);

    // Desktop browsers only open the native date picker from its tiny icon;
    // open it from a click anywhere on the field instead.
    const openPicker = (e) => {
      const el = e.target;
      if (
        el instanceof HTMLInputElement &&
        ['date', 'month', 'time', 'datetime-local'].includes(el.type) &&
        !el.disabled &&
        !el.readOnly &&
        typeof el.showPicker === 'function'
      ) {
        try {
          el.showPicker();
        } catch {
          // Picker already open or not allowed; the native behaviour still works.
        }
      }
    };
    document.addEventListener('click', openPicker);

    return () => {
      link.remove();
      font.remove();
      document.removeEventListener('click', openPicker);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <LangProvider>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <Routes>
            <Route path="login" element={<Login />} />
            <Route
              element={
                <AuthGate>
                  <Layout />
                </AuthGate>
              }
            >
              <Route index element={<Dashboard />} />
              <Route path="attendance" element={<Attendance />} />
              <Route path="students" element={<Students />} />
              <Route path="students/new" element={<StudentForm />} />
              <Route path="students/:id/edit" element={<StudentForm />} />
              <Route path="students/:id" element={<StudentDetail />} />
              <Route path="belts" element={<Belts />} />
              <Route path="khata" element={<Khata />} />
              <Route path="khata/:partyId" element={<PartyStatement />} />
              <Route path="cashbook" element={<Cashbook />} />
              <Route path="products" element={<Products />} />
              <Route path="orders" element={<Orders />} />
              <Route path="trash" element={<Trash />} />
              <Route path="account" element={<Account />} />
              <Route path="dues" element={<Dues />} />
              <Route path="settings" element={<Settings />} />
              <Route path="sync" element={<Sync />} />
              <Route path="more" element={<More />} />
              <Route path="*" element={<Navigate to="/admin" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </LangProvider>
    </QueryClientProvider>
  );
}
