import React, { Suspense, lazy, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { get } from './api.js';
import { LangProvider } from './i18n/index.jsx';
import { Spinner } from './components/ui.jsx';
import Layout from './Layout.jsx';
import Login from './pages/Login.jsx';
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
const Dues = lazy(() => import('./pages/Dues.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const More = lazy(() => import('./pages/More.jsx'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 30_000,
    },
  },
});

function AuthGate({ children }) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: () => get('/auth/me'),
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-shaolin-black flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (isError || !data?.user) {
    return <Navigate to="/admin/login" replace />;
  }

  return children;
}

export default function AdminApp() {
  // Warm the page chunks after first paint so tab switches don't wait on the network.
  useEffect(() => {
    const id = setTimeout(() => {
      import('./pages/Attendance.jsx');
      import('./pages/Students.jsx');
      import('./pages/StudentDetail.jsx');
      import('./pages/Khata.jsx');
      import('./pages/PartyStatement.jsx');
      import('./pages/Dues.jsx');
      import('./pages/More.jsx');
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
        <Suspense fallback={<div className="flex min-h-screen items-center justify-center"><Spinner /></div>}>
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
            <Route path="dues" element={<Dues />} />
            <Route path="settings" element={<Settings />} />
            <Route path="more" element={<More />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Route>
        </Routes>
        </Suspense>
      </LangProvider>
    </QueryClientProvider>
  );
}
