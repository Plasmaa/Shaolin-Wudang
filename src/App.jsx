import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Outlet } from 'react-router-dom';
import Header from './components/Header';
import Footer from './components/Footer';
import Home from './pages/Home';
import About from './pages/About';
import Shop from './pages/Shop';
import ShopProduct from './pages/ShopProduct';
import ShopCheckout from './pages/ShopCheckout';
import UpdatePrompt from './pwa/UpdatePrompt';

const AdminApp = lazy(() => import('./admin/AdminApp.jsx'));
const OwnerApp = lazy(() => import('./owner/OwnerApp.jsx'));

function PublicLayout() {
  return (
    <div className="min-h-screen bg-shaolin-black font-sans text-white">
      <Header />
      <Outlet />
      <Footer />
    </div>
  );
}

function AdminFallback() {
  return (
    <div className="min-h-screen bg-shaolin-black text-shaolin-gold flex items-center justify-center">
      <div className="w-8 h-8 border-2 border-shaolin-gold border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

function App() {
  return (
    <>
      <Router>
        <Routes>
          <Route element={<PublicLayout />}>
            <Route path="/" element={<Home />} />
            <Route path="/about" element={<About />} />
            <Route path="/shop" element={<Shop />} />
            <Route path="/shop/p/:id" element={<ShopProduct />} />
            <Route path="/shop/checkout" element={<ShopCheckout />} />
          </Route>
          <Route
            path="/admin/*"
            element={
              <Suspense fallback={<AdminFallback />}>
                <AdminApp />
              </Suspense>
            }
          />
          <Route
            path="/owner/*"
            element={
              <Suspense fallback={<AdminFallback />}>
                <OwnerApp />
              </Suspense>
            }
          />
        </Routes>
      </Router>
      <UpdatePrompt />
    </>
  );
}

export default App;
