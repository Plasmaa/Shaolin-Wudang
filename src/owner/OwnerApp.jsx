import React, { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import Login from './Login.jsx';
import Tools from './Tools.jsx';

function useNoIndex() {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Owner tools | Shaolin & Wudang';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => {
      document.title = prevTitle;
      meta.remove();
    };
  }, []);
}

export default function OwnerApp() {
  useNoIndex();
  // undefined = checking, null = signed out, object = owner
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    let cancelled = false;
    api('GET', '/auth/me').then((res) => {
      if (cancelled) return;
      setUser(res.ok && res.data?.user?.role === 'owner' ? res.data.user : null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const signedOut = useCallback(() => setUser(null), []);

  if (user === undefined) {
    return (
      <div className="min-h-screen bg-shaolin-black text-shaolin-gold flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-shaolin-gold border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-shaolin-black text-white font-sans">
      {user ? <Tools user={user} onSignedOut={signedOut} /> : <Login onLoggedIn={setUser} />}
    </div>
  );
}
