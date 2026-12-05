import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../api.js';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Spinner,
} from '../components/ui.jsx';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { AlertError, Toast, useToast } from '../money/components.jsx';
import { useIsOwner } from '../useRole.js';

function isOfflineErr(err) {
  return Boolean(err?.code === 'offline' || err?.offline);
}

function formatBackupDate(iso, lang) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Dhaka',
  }).format(dt);
}

function formatBytes(bytes, fmtNum, t) {
  const n = Number(bytes ?? 0);
  if (n < 1024) {
    return t('account.backups.sizeBytes', { n: fmtNum(n) });
  }
  if (n < 1024 * 1024) {
    return t('account.backups.sizeKb', { n: fmtNum(Math.round((n / 1024) * 10) / 10) });
  }
  return t('account.backups.sizeMb', {
    n: fmtNum(Math.round((n / (1024 * 1024)) * 100) / 100),
  });
}

function NetworkErrorBox({ error, onRetry, t }) {
  const offline = isOfflineErr(error);
  const forbidden = error?.status === 403 || error?.code === 'forbidden';
  return (
    <div className="rounded-lg border border-white/10 bg-shaolin-black/50 p-4 text-center space-y-2">
      <div className="text-sm font-medium text-amber-300">
        {forbidden
          ? t('account.ownerOnlyTitle')
          : offline
            ? t('account.needsInternet')
            : t('common.error')}
      </div>
      {offline && <p className="text-xs text-gray-400">{t('account.needsInternetDesc')}</p>}
      {!forbidden && onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          <i className="fa-solid fa-rotate-right" />
          {t('account.retry')}
        </Button>
      )}
    </div>
  );
}

export default function Account() {
  const t = useT();
  const { lang } = useLang();
  const { fmtNum } = useFmt();
  const isOwner = useIsOwner();
  const queryClient = useQueryClient();
  const { toast, showToast, clearToast } = useToast();

  const usersQuery = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => get('/admin-users'),
    enabled: isOwner,
  });

  const backupsQuery = useQuery({
    queryKey: ['backups'],
    queryFn: () => get('/backups'),
    enabled: isOwner,
  });

  const [resetTarget, setResetTarget] = useState(null);
  const [nextPw, setNextPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [resetErr, setResetErr] = useState('');

  const resetMutation = useMutation({
    mutationFn: ({ id, next }) => post(`/admin-users/${id}/password`, { next }),
    onSuccess: () => {
      setResetTarget(null);
      setNextPw('');
      setConfirmPw('');
      setResetErr('');
      showToast(t('account.users.resetSuccess'));
    },
    onError: (err) => {
      if (isOfflineErr(err)) {
        setResetErr(t('account.needsInternet'));
      } else {
        setResetErr(t('common.error'));
      }
    },
  });

  const backupMutation = useMutation({
    mutationFn: () => post('/backups', {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['backups'] });
      showToast(t('account.backups.createdToast'));
    },
    onError: (err) => {
      showToast(
        isOfflineErr(err) ? t('account.needsInternet') : t('common.error'),
        'error',
      );
    },
  });

  function openResetModal(user) {
    setResetTarget(user);
    setNextPw('');
    setConfirmPw('');
    setResetErr('');
  }

  function closeResetModal() {
    if (resetMutation.isPending) return;
    setResetTarget(null);
    setResetErr('');
  }

  function handleResetSubmit(e) {
    e.preventDefault();
    setResetErr('');
    if (nextPw.length < 8) {
      setResetErr(t('account.users.errTooShort'));
      return;
    }
    if (nextPw !== confirmPw) {
      setResetErr(t('account.users.errMismatch'));
      return;
    }
    resetMutation.mutate({ id: resetTarget.id, next: nextPw });
  }

  if (!isOwner) {
    return (
      <div className="space-y-6 max-w-4xl">
        <PageHeader title={t('nav.ownerTools')} />
        <EmptyState
          icon="fa-solid fa-user-shield"
          title={t('account.ownerOnlyTitle')}
          description={t('account.ownerOnlyDesc')}
        />
      </div>
    );
  }

  const users = usersQuery.data?.items || [];
  const backups = backupsQuery.data?.items || [];

  return (
    <div className="space-y-6 max-w-4xl">
      <Toast toast={toast} onDismiss={clearToast} />

      <PageHeader title={t('nav.ownerTools')} subtitle={t('account.subtitle')} />

      {/* Admin users */}
      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-shaolin-gold">
          {t('account.users.title')}
        </h2>

        {usersQuery.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : usersQuery.isError ? (
          <NetworkErrorBox
            error={usersQuery.error}
            onRetry={() => usersQuery.refetch()}
            t={t}
          />
        ) : users.length === 0 ? (
          <p className="text-sm text-gray-400">{t('account.users.empty')}</p>
        ) : (
          <div className="space-y-2">
            {users.map((u) => (
              <div
                key={u.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3 py-3 rounded-lg bg-shaolin-black/60 border border-white/10"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-sm font-medium text-white truncate">
                    {u.username}
                  </span>
                  <Badge tone={u.role === 'owner' ? 'gold' : 'default'}>
                    {t(`account.roles.${u.role}`)}
                  </Badge>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => openResetModal(u)}
                  className="w-full sm:w-auto shrink-0"
                >
                  <i className="fa-solid fa-key" />
                  {t('account.users.resetPassword')}
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Backups */}
      <Card className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-shaolin-gold">
              {t('account.backups.title')}
            </h2>
            <p className="text-xs text-gray-400">{t('account.backups.description')}</p>
          </div>
          <Button
            onClick={() => backupMutation.mutate()}
            loading={backupMutation.isPending}
            className="w-full sm:w-auto shrink-0"
          >
            <i className="fa-solid fa-database" />
            {backupMutation.isPending
              ? t('account.backups.creating')
              : t('account.backups.backupNow')}
          </Button>
        </div>

        {backupsQuery.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : backupsQuery.isError ? (
          <NetworkErrorBox
            error={backupsQuery.error}
            onRetry={() => backupsQuery.refetch()}
            t={t}
          />
        ) : backups.length === 0 ? (
          <p className="text-sm text-gray-400">{t('account.backups.empty')}</p>
        ) : (
          <div className="space-y-2">
            {backups.map((b) => (
              <div
                key={b.name}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3 py-3 rounded-lg bg-shaolin-black/60 border border-white/10"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-medium text-white truncate font-mono">
                    {b.name}
                  </div>
                  <div className="text-xs text-gray-400">
                    {formatBackupDate(b.uploaded, lang)} · {formatBytes(b.size, fmtNum, t)}
                  </div>
                </div>
                <a
                  href={`/api/backups/${b.name}`}
                  download
                  className="inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm font-medium bg-shaolin-dark text-white hover:bg-neutral-800 border border-shaolin-gold/30 transition-colors w-full sm:w-auto shrink-0"
                >
                  <i className="fa-solid fa-download text-shaolin-gold" />
                  <span>{t('account.backups.download')}</span>
                </a>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Reset password modal */}
      <Modal
        open={Boolean(resetTarget)}
        onClose={closeResetModal}
        title={t('account.users.resetTitle', { username: resetTarget?.username || '' })}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={closeResetModal}
              disabled={resetMutation.isPending}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              form="reset-user-password-form"
              loading={resetMutation.isPending}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="reset-user-password-form" onSubmit={handleResetSubmit} className="space-y-4">
          <p className="text-xs text-gray-400">{t('account.users.resetHint')}</p>

          <Field
            label={t('account.users.newPassword')}
            hint={t('account.users.minLengthHint')}
          >
            <Input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={nextPw}
              onChange={(e) => setNextPw(e.target.value)}
            />
          </Field>

          <Field label={t('account.users.confirmPassword')}>
            <Input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={confirmPw}
              onChange={(e) => setConfirmPw(e.target.value)}
            />
          </Field>

          <AlertError message={resetErr} />
        </form>
      </Modal>
    </div>
  );
}
