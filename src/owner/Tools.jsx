import React, { useCallback, useEffect, useState } from 'react';
import { api, errorMessage, formatBytes, formatDate } from './api.js';

const cardCls = 'rounded-xl bg-shaolin-dark border border-shaolin-gold/30 p-4 sm:p-5 space-y-4';
const rowCls =
  'flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3 py-3 rounded-lg bg-shaolin-black/60 border border-white/10';
const btnCls =
  'inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm font-medium bg-shaolin-dark text-white hover:bg-neutral-800 border border-shaolin-gold/30 transition-colors w-full sm:w-auto shrink-0 disabled:opacity-60';
const inputCls =
  'w-full min-h-11 px-3 rounded-lg bg-shaolin-black border border-white/15 text-white focus:outline-none focus:border-shaolin-gold';

function Alert({ children, tone = 'error' }) {
  if (!children) return null;
  const cls =
    tone === 'ok'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
      : 'border-red-500/40 bg-red-500/10 text-red-300';
  return (
    <div role="alert" className={`rounded-lg border px-3 py-2 text-sm ${cls}`}>
      {children}
    </div>
  );
}

function ResetModal({ target, onClose, onDone, onExpired }) {
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (next.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (next !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    const res = await api('POST', `/admin-users/${target.id}/password`, { next });
    setBusy(false);
    if (res.status === 401) return onExpired();
    if (!res.ok) {
      setError(errorMessage(res));
      return;
    }
    onDone('Password changed; that user was signed out.');
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4"
      onClick={() => !busy && onClose()}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl bg-shaolin-dark border border-shaolin-gold/30 p-5 space-y-4"
      >
        <h3 className="text-lg font-semibold text-shaolin-gold">
          Reset password for {target.username}
        </h3>
        <p className="text-xs text-gray-400">
          The new password takes effect immediately and that user is signed out everywhere.
        </p>
        <label className="block space-y-1">
          <span className="text-sm text-gray-300">New password (at least 8 characters)</span>
          <input
            className={inputCls}
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-sm text-gray-300">Confirm new password</span>
          <input
            className={inputCls}
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </label>
        <Alert>{error}</Alert>
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls.replace('w-full sm:w-auto', '')} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 px-4 rounded-lg bg-shaolin-gold text-shaolin-black font-semibold disabled:opacity-60"
          >
            {busy ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function Tools({ user, onSignedOut }) {
  const [users, setUsers] = useState({ loading: true, items: [], error: '' });
  const [backups, setBackups] = useState({ loading: true, items: [], error: '' });
  const [resetTarget, setResetTarget] = useState(null);
  const [notice, setNotice] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupError, setBackupError] = useState('');

  const loadUsers = useCallback(async () => {
    const res = await api('GET', '/admin-users');
    if (res.status === 401) return onSignedOut();
    setUsers(
      res.ok
        ? { loading: false, items: res.data?.items || [], error: '' }
        : { loading: false, items: [], error: errorMessage(res) },
    );
  }, [onSignedOut]);

  const loadBackups = useCallback(async () => {
    const res = await api('GET', '/backups');
    if (res.status === 401) return onSignedOut();
    setBackups(
      res.ok
        ? { loading: false, items: res.data?.items || [], error: '' }
        : { loading: false, items: [], error: errorMessage(res) },
    );
  }, [onSignedOut]);

  // Initial fetch; state is only set after the awaited response.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    loadUsers();
    loadBackups();
  }, [loadUsers, loadBackups]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function logout() {
    await api('POST', '/auth/logout');
    onSignedOut();
  }

  async function backupNow() {
    setBackupBusy(true);
    setBackupError('');
    setNotice('');
    const res = await api('POST', '/backups', {});
    setBackupBusy(false);
    if (res.status === 401) return onSignedOut();
    if (!res.ok) {
      setBackupError(errorMessage(res));
      return;
    }
    setNotice('Backup created.');
    loadBackups();
  }

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-shaolin-gold">Owner tools</h1>
          <p className="text-sm text-gray-400">
            Signed in as <span className="text-white font-medium">{user.username}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* Same session cookie: the owner sees the full admin panel (all of sir's data). */}
          <a href="/admin" className={btnCls}>
            <i className="fa-solid fa-table-columns text-shaolin-gold" />
            Open admin panel
          </a>
          <button type="button" onClick={logout} className={btnCls}>
            <i className="fa-solid fa-right-from-bracket text-shaolin-gold" />
            Logout
          </button>
        </div>
      </header>

      <Alert tone="ok">{notice}</Alert>

      <section className={cardCls}>
        <h2 className="text-base font-semibold text-shaolin-gold">Admin users</h2>
        {users.loading ? (
          <p className="text-sm text-gray-400">Loading...</p>
        ) : users.error ? (
          <div className="space-y-2">
            <Alert>{users.error}</Alert>
            <button type="button" className={btnCls} onClick={() => {
                setUsers((s) => ({ ...s, loading: true, error: '' }));
                loadUsers();
              }}>
              <i className="fa-solid fa-rotate-right" /> Retry
            </button>
          </div>
        ) : users.items.length === 0 ? (
          <p className="text-sm text-gray-400">No users found.</p>
        ) : (
          <div className="space-y-2">
            {users.items.map((u) => (
              <div key={u.id} className={rowCls}>
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-sm font-medium text-white truncate">{u.username}</span>
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full border ${
                      u.role === 'owner'
                        ? 'bg-shaolin-gold/15 text-shaolin-gold border-shaolin-gold/40'
                        : 'bg-white/5 text-gray-300 border-white/15'
                    }`}
                  >
                    {u.role === 'owner' ? 'Owner' : 'Admin'}
                  </span>
                </div>
                <button
                  type="button"
                  className={btnCls}
                  onClick={() => {
                    setNotice('');
                    setResetTarget(u);
                  }}
                >
                  <i className="fa-solid fa-key text-shaolin-gold" />
                  Reset password
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className={cardCls}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-shaolin-gold">Backups</h2>
            <p className="text-xs text-gray-400">
              A full copy of the database is saved every night at 3:00 AM and kept forever.
            </p>
          </div>
          <button type="button" className={btnCls} onClick={backupNow} disabled={backupBusy}>
            <i className="fa-solid fa-database text-shaolin-gold" />
            {backupBusy ? 'Backing up...' : 'Back up now'}
          </button>
        </div>
        <Alert>{backupError}</Alert>
        {backups.loading ? (
          <p className="text-sm text-gray-400">Loading...</p>
        ) : backups.error ? (
          <div className="space-y-2">
            <Alert>{backups.error}</Alert>
            <button type="button" className={btnCls} onClick={() => {
                setBackups((s) => ({ ...s, loading: true, error: '' }));
                loadBackups();
              }}>
              <i className="fa-solid fa-rotate-right" /> Retry
            </button>
          </div>
        ) : backups.items.length === 0 ? (
          <p className="text-sm text-gray-400">No backups yet.</p>
        ) : (
          <div className="space-y-2">
            {backups.items.map((b) => (
              <div key={b.name} className={rowCls}>
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-medium text-white truncate font-mono">{b.name}</div>
                  <div className="text-xs text-gray-400">
                    {formatDate(b.uploaded)} · {formatBytes(b.size)}
                  </div>
                </div>
                <a href={`/api/backups/${encodeURIComponent(b.name)}`} download className={btnCls}>
                  <i className="fa-solid fa-download text-shaolin-gold" />
                  <span>Download</span>
                </a>
              </div>
            ))}
          </div>
        )}
      </section>

      {resetTarget && (
        <ResetModal
          target={resetTarget}
          onClose={() => setResetTarget(null)}
          onExpired={onSignedOut}
          onDone={(msg) => {
            setResetTarget(null);
            setNotice(msg);
          }}
        />
      )}
    </div>
  );
}
