import React, { useState } from 'react';
import { api } from './api.js';

const inputCls =
  'w-full min-h-11 px-3 rounded-lg bg-shaolin-black border border-white/15 text-white placeholder-gray-500 focus:outline-none focus:border-shaolin-gold';

export default function Login({ onLoggedIn }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const res = await api('POST', '/auth/login', { username: username.trim(), password });
    if (!res.ok) {
      setBusy(false);
      if (res.status === 401) setError('Wrong username or password.');
      else if (res.status === 429) setError('Too many attempts. Please wait a few minutes and try again.');
      else if (res.status === 0) setError('No internet connection. Please try again.');
      else setError('Something went wrong. Please try again.');
      return;
    }
    const user = res.data?.user;
    if (user?.role !== 'owner') {
      await api('POST', '/auth/logout');
      setBusy(false);
      setPassword('');
      setError('This login is only for the owner account.');
      return;
    }
    setBusy(false);
    onLoggedIn(user);
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-xl bg-shaolin-dark border border-shaolin-gold/30 p-6 space-y-4"
      >
        <div className="text-center space-y-1">
          <div className="w-12 h-12 mx-auto rounded-full bg-shaolin-gold/15 text-shaolin-gold flex items-center justify-center text-xl">
            <i className="fa-solid fa-user-shield" />
          </div>
          <h1 className="text-xl font-bold text-shaolin-gold">Owner login</h1>
        </div>

        <label className="block space-y-1">
          <span className="text-sm text-gray-300">Username</span>
          <input
            className={inputCls}
            type="text"
            autoComplete="username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-sm text-gray-300">Password</span>
          <input
            className={inputCls}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>

        {error && (
          <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-300">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full min-h-11 rounded-lg bg-shaolin-gold text-shaolin-black font-semibold disabled:opacity-60"
        >
          {busy ? 'Signing in...' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
