import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { post } from '../api.js';
import { useLang, useT } from '../i18n/index.jsx';
import { Button, Card, Field, Input } from '../components/ui.jsx';
import { db } from '../offline/runtime.js';
import { clearAuthRequired } from '../offline/status.js';
import { syncNow } from '../offline/sync.js';
import logoRound from '../../assets/logo-round.webp';

export default function Login() {
  const t = useT();
  const { lang, toggleLang } = useLang();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setErrorMsg('');
    setSubmitting(true);
    try {
      const prevUser = await db.meta.get('user').catch(() => null);
      const res = await post('/auth/login', { username, password });
      if (res?.user) {
        await db.meta.put({ key: 'user', value: res.user });
      }
      clearAuthRequired();
      queryClient.setQueryData(['auth', 'me'], res);
      if (prevUser?.value) {
        syncNow();
      }
      const returnTo = location.state?.from;
      navigate(returnTo && returnTo !== '/admin/login' ? returnTo : '/admin', { replace: true });
    } catch (err) {
      if (err.code === 'offline' || err.offline) {
        setErrorMsg(t('offline.loginOffline'));
      } else if (err.code === 'too_many_attempts' || err.status === 429) {
        setErrorMsg(t('auth.tooManyAttempts'));
      } else if (err.code === 'invalid_credentials' || err.status === 401) {
        setErrorMsg(t('auth.invalidCredentials'));
      } else {
        setErrorMsg(t('common.error'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-shaolin-black text-white flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="flex justify-end mb-4">
          <Button variant="secondary" onClick={toggleLang} className="text-xs px-3 min-h-9">
            <i className="fa-solid fa-language" />
            {lang === 'en' ? 'বাংলা' : 'English'}
          </Button>
        </div>

        <Card className="p-6 sm:p-7">
          <div className="text-center mb-6">
            <img
              src={logoRound}
              alt=""
              width={96}
              height={96}
              className="w-24 h-24 mx-auto mb-3 rounded-full"
            />
            <h1 className="text-xl font-bold text-shaolin-gold">{t('auth.title')}</h1>
            <p className="text-xs text-gray-400 mt-1">{t('auth.subtitle')}</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label={t('auth.username')}>
              <Input
                name="username"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </Field>

            <Field label={t('auth.password')}>
              <Input
                type="password"
                name="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>

            {errorMsg && (
              <div
                role="alert"
                className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2"
              >
                {errorMsg}
              </div>
            )}

            <Button type="submit" loading={submitting} className="w-full">
              {submitting ? t('auth.signingIn') : t('auth.signIn')}
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
