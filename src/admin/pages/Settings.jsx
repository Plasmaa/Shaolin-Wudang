import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, post, put } from '../api.js';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  Textarea,
} from '../components/ui.jsx';
import { useLang, useT } from '../i18n/index.jsx';
import { fillTemplate } from '../lib/whatsapp.js';
import { logoutAndReset } from '../offline/runtime.js';
import { pendingCount } from '../offline/sync.js';

const EXPORT_TABLES = [
  { key: 'students', icon: 'fa-solid fa-users' },
  { key: 'attendance', icon: 'fa-solid fa-clipboard-user' },
  { key: 'charges', icon: 'fa-solid fa-file-invoice' },
  { key: 'txns', icon: 'fa-solid fa-money-bill-transfer' },
  { key: 'products', icon: 'fa-solid fa-box-open' },
  { key: 'sales', icon: 'fa-solid fa-receipt' },
];

function slugifyKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function StatusBanner({ message, tone = 'success' }) {
  if (!message) return null;
  const styles =
    tone === 'error'
      ? 'text-red-400 bg-red-500/10 border-red-500/30'
      : 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30';
  return (
    <div role="status" className={`text-sm border rounded-lg px-3 py-2 ${styles}`}>
      {message}
    </div>
  );
}

export default function Settings() {
  const t = useT();
  const { lang, toggleLang } = useLang();
  const queryClient = useQueryClient();

  // --- Queries ---
  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => get('/settings'),
  });

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => get('/categories'),
  });

  const serverSettings = settingsQuery.data?.settings || {};

  // --- School & fees form ---
  const [schoolDraft, setSchoolDraft] = useState(null);
  const [schoolFeedback, setSchoolFeedback] = useState(null);

  const schoolValues = schoolDraft ?? {
    school_name: serverSettings.school_name ?? '',
    school_address: serverSettings.school_address ?? '',
    school_phone: serverSettings.school_phone ?? '',
    default_monthly_fee: serverSettings.default_monthly_fee ?? '0',
    admission_fee: serverSettings.admission_fee ?? '0',
    whatsapp_country_code: serverSettings.whatsapp_country_code ?? '880',
  };

  const saveSchoolMutation = useMutation({
    mutationFn: (payload) => put('/settings', payload),
    onSuccess: (res) => {
      queryClient.setQueryData(['settings'], res);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setSchoolDraft(null);
      setSchoolFeedback({ tone: 'success', text: t('settings.school.saveSuccess') });
    },
    onError: () => {
      setSchoolFeedback({ tone: 'error', text: t('common.error') });
    },
  });

  function handleSchoolChange(field, value) {
    setSchoolFeedback(null);
    setSchoolDraft((prev) => ({ ...(prev ?? schoolValues), [field]: value }));
  }

  function handleSchoolSubmit(e) {
    e.preventDefault();
    setSchoolFeedback(null);
    const cleanMonthly = String(
      Math.max(0, Math.round(Number(schoolValues.default_monthly_fee) || 0)),
    );
    const cleanAdmission = String(
      Math.max(0, Math.round(Number(schoolValues.admission_fee) || 0)),
    );
    const cleanCode = String(schoolValues.whatsapp_country_code || '880').replace(/\D/g, '') || '880';
    saveSchoolMutation.mutate({
      school_name: String(schoolValues.school_name || '').trim(),
      school_address: String(schoolValues.school_address || '').trim(),
      school_phone: String(schoolValues.school_phone || '').trim(),
      default_monthly_fee: cleanMonthly,
      admission_fee: cleanAdmission,
      whatsapp_country_code: cleanCode,
    });
  }

  // --- Shop delivery charges form ---
  const [deliveryDraft, setDeliveryDraft] = useState(null);
  const [deliveryFeedback, setDeliveryFeedback] = useState(null);

  const deliveryValues = deliveryDraft ?? {
    delivery_charge_inside_dhaka: serverSettings.delivery_charge_inside_dhaka ?? '80',
    delivery_charge_outside_dhaka: serverSettings.delivery_charge_outside_dhaka ?? '140',
  };

  const saveDeliveryMutation = useMutation({
    mutationFn: (payload) => put('/settings', payload),
    onSuccess: (res) => {
      queryClient.setQueryData(['settings'], res);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setDeliveryDraft(null);
      setDeliveryFeedback({ tone: 'success', text: t('shop.delivery.saveSuccess') });
    },
    onError: () => {
      setDeliveryFeedback({ tone: 'error', text: t('common.error') });
    },
  });

  function handleDeliveryChange(field, value) {
    setDeliveryFeedback(null);
    setDeliveryDraft((prev) => ({ ...(prev ?? deliveryValues), [field]: value }));
  }

  function handleDeliverySubmit(e) {
    e.preventDefault();
    setDeliveryFeedback(null);
    const clampCharge = (raw, fallback) => {
      const n = Number(raw);
      if (!Number.isFinite(n)) return fallback;
      return String(Math.min(10000, Math.max(0, Math.round(n))));
    };
    saveDeliveryMutation.mutate({
      delivery_charge_inside_dhaka: clampCharge(deliveryValues.delivery_charge_inside_dhaka, '80'),
      delivery_charge_outside_dhaka: clampCharge(deliveryValues.delivery_charge_outside_dhaka, '140'),
    });
  }

  // --- Reminder templates form ---
  const [templateDraft, setTemplateDraft] = useState(null);
  const [templateFeedback, setTemplateFeedback] = useState(null);

  const templateValues = templateDraft ?? {
    reminder_template_en: serverSettings.reminder_template_en ?? '',
    reminder_template_bn: serverSettings.reminder_template_bn ?? '',
  };

  const saveTemplateMutation = useMutation({
    mutationFn: (payload) => put('/settings', payload),
    onSuccess: (res) => {
      queryClient.setQueryData(['settings'], res);
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setTemplateDraft(null);
      setTemplateFeedback({ tone: 'success', text: t('settings.templates.saveSuccess') });
    },
    onError: () => {
      setTemplateFeedback({ tone: 'error', text: t('common.error') });
    },
  });

  function handleTemplateChange(field, value) {
    setTemplateFeedback(null);
    setTemplateDraft((prev) => ({ ...(prev ?? templateValues), [field]: value }));
  }

  function handleTemplateSubmit(e) {
    e.preventDefault();
    setTemplateFeedback(null);
    saveTemplateMutation.mutate({
      reminder_template_en: templateValues.reminder_template_en,
      reminder_template_bn: templateValues.reminder_template_bn,
    });
  }

  const previewSchool =
    schoolValues.school_name || serverSettings.school_name || 'Shaolin & Wudang Kung-Fu School';
  const previewEn = fillTemplate(templateValues.reminder_template_en, {
    name: t('settings.templates.sampleNameEn'),
    amount: '1500',
    school: previewSchool,
  });
  const previewBn = fillTemplate(templateValues.reminder_template_bn, {
    name: t('settings.templates.sampleNameBn'),
    amount: '১৫০০',
    school: previewSchool,
  });

  // --- Categories CRUD ---
  const categories = categoriesQuery.data?.items || [];
  const inCategories = categories.filter((c) => c.direction === 'in');
  const outCategories = categories.filter((c) => c.direction === 'out');

  const [catFeedback, setCatFeedback] = useState(null);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState(null);
  const [catForm, setCatForm] = useState({
    direction: 'out',
    key: '',
    name_en: '',
    name_bn: '',
  });
  const [keyEdited, setKeyEdited] = useState(false);
  const [catModalErr, setCatModalErr] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);

  function openAddCategory() {
    setEditingCat(null);
    setCatForm({ direction: 'out', key: '', name_en: '', name_bn: '' });
    setKeyEdited(false);
    setCatModalErr('');
    setCatModalOpen(true);
  }

  function openEditCategory(cat) {
    setEditingCat(cat);
    setCatForm({
      direction: cat.direction,
      key: cat.key,
      name_en: cat.name_en,
      name_bn: cat.name_bn,
    });
    setKeyEdited(true);
    setCatModalErr('');
    setCatModalOpen(true);
  }

  const saveCategoryMutation = useMutation({
    mutationFn: (payload) =>
      editingCat ? put(`/categories/${editingCat.id}`, payload) : post('/categories', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      setCatModalOpen(false);
      setCatFeedback({ tone: 'success', text: t('settings.categories.saveSuccess') });
    },
    onError: (err) => {
      if (err.status === 409) {
        setCatModalErr(t('settings.categories.errDuplicate'));
      } else {
        setCatModalErr(t('common.error'));
      }
    },
  });

  const deleteCategoryMutation = useMutation({
    mutationFn: (id) => del(`/categories/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      setDeleteTarget(null);
      setCatFeedback({ tone: 'success', text: t('settings.categories.deleteSuccess') });
    },
    onError: (err) => {
      setDeleteTarget(null);
      if (err.code === 'system') {
        setCatFeedback({ tone: 'error', text: t('settings.categories.errSystem') });
      } else if (err.code === 'in_use' || err.status === 409) {
        setCatFeedback({ tone: 'error', text: t('settings.categories.errInUse') });
      } else {
        setCatFeedback({ tone: 'error', text: t('common.error') });
      }
    },
  });

  function handleCatSubmit(e) {
    e.preventDefault();
    setCatModalErr('');
    if (editingCat) {
      saveCategoryMutation.mutate({
        name_en: catForm.name_en.trim(),
        name_bn: catForm.name_bn.trim(),
      });
    } else {
      saveCategoryMutation.mutate({
        direction: catForm.direction,
        key: slugifyKey(catForm.key),
        name_en: catForm.name_en.trim(),
        name_bn: catForm.name_bn.trim(),
      });
    }
  }

  // --- Password form ---
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '' });
  const [pwFeedback, setPwFeedback] = useState(null);

  const changePasswordMutation = useMutation({
    mutationFn: (payload) => post('/auth/password', payload),
    onSuccess: () => {
      setPwForm({ current: '', next: '', confirm: '' });
      setPwFeedback({ tone: 'success', text: t('settings.password.saveSuccess') });
    },
    onError: (err) => {
      if (err.code === 'wrong_password') {
        setPwFeedback({ tone: 'error', text: t('settings.password.errWrongCurrent') });
      } else {
        setPwFeedback({ tone: 'error', text: t('common.error') });
      }
    },
  });

  function handlePasswordSubmit(e) {
    e.preventDefault();
    setPwFeedback(null);
    if (pwForm.next.length < 8) {
      setPwFeedback({ tone: 'error', text: t('settings.password.errTooShort') });
      return;
    }
    if (pwForm.next !== pwForm.confirm) {
      setPwFeedback({ tone: 'error', text: t('settings.password.errMismatch') });
      return;
    }
    changePasswordMutation.mutate({ current: pwForm.current, next: pwForm.next });
  }

  // --- Logout ---
  async function handleLogout() {
    const count = await pendingCount();
    if (count > 0 && !window.confirm(t('offline.logoutPendingMessage', { count }))) return;
    await logoutAndReset(queryClient);
  }

  const renderCategoryGroup = (title, items) => (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-400">{title}</h4>
      <div className="space-y-2">
        {items.map((cat) => {
          const isSystem = Boolean(cat.system);
          const displayName = lang === 'bn' ? cat.name_bn || cat.name_en : cat.name_en;
          const secondaryName = lang === 'bn' ? cat.name_en : cat.name_bn;
          return (
            <div
              key={cat.id}
              className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg bg-shaolin-black/60 border border-white/10"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-white truncate">{displayName}</span>
                  {isSystem && <Badge tone="gold">{t('settings.categories.systemBadge')}</Badge>}
                </div>
                <div className="text-xs text-gray-400 truncate">
                  {secondaryName} · <span className="font-mono">{cat.key}</span>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  variant="ghost"
                  onClick={() => openEditCategory(cat)}
                  aria-label={`${t('common.edit')} ${displayName}`}
                  className="px-2.5 min-w-11"
                >
                  <i className="fa-solid fa-pen" />
                </Button>
                <Button
                  variant="ghost"
                  disabled={isSystem}
                  title={isSystem ? t('settings.categories.systemHint') : t('common.delete')}
                  aria-label={`${t('common.delete')} ${displayName}`}
                  onClick={() => setDeleteTarget(cat)}
                  className="px-2.5 min-w-11 text-red-400 hover:text-red-300"
                >
                  <i className="fa-solid fa-trash" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="space-y-6 max-w-4xl">
      <PageHeader title={t('nav.settings')} subtitle={t('settings.subtitle')} />

      {/* 1. School & default fees */}
      <Card>
        <h2 className="text-base font-semibold text-shaolin-gold mb-4">
          {t('settings.school.title')}
        </h2>
        {settingsQuery.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : settingsQuery.isError ? (
          <div className="space-y-3">
            <p className="text-sm text-red-400">{t('common.error')}</p>
            <Button variant="secondary" onClick={() => settingsQuery.refetch()}>
              {t('dashboard.charts.retry')}
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSchoolSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={t('settings.school.schoolName')} className="sm:col-span-2">
                <Input
                  required
                  value={schoolValues.school_name}
                  onChange={(e) => handleSchoolChange('school_name', e.target.value)}
                />
              </Field>
              <Field label={t('receipt.schoolAddress')} className="sm:col-span-2">
                <Input
                  maxLength={200}
                  placeholder={t('receipt.schoolAddressPlaceholder')}
                  value={schoolValues.school_address}
                  onChange={(e) => handleSchoolChange('school_address', e.target.value)}
                />
              </Field>
              <Field label={t('receipt.schoolPhone')}>
                <Input
                  type="tel"
                  maxLength={40}
                  placeholder={t('receipt.schoolPhonePlaceholder')}
                  value={schoolValues.school_phone}
                  onChange={(e) => handleSchoolChange('school_phone', e.target.value)}
                />
              </Field>
              <Field label={t('settings.school.defaultMonthlyFee')}>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={schoolValues.default_monthly_fee}
                  onChange={(e) => handleSchoolChange('default_monthly_fee', e.target.value)}
                />
              </Field>
              <Field label={t('settings.school.admissionFee')}>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={schoolValues.admission_fee}
                  onChange={(e) => handleSchoolChange('admission_fee', e.target.value)}
                />
              </Field>
              <Field
                label={t('settings.school.whatsappCode')}
                hint={t('settings.school.whatsappHint')}
              >
                <Input
                  inputMode="numeric"
                  required
                  value={schoolValues.whatsapp_country_code}
                  onChange={(e) => handleSchoolChange('whatsapp_country_code', e.target.value)}
                />
              </Field>
            </div>

            <StatusBanner message={schoolFeedback?.text} tone={schoolFeedback?.tone} />

            <div className="flex justify-end">
              <Button type="submit" loading={saveSchoolMutation.isPending}>
                <i className="fa-solid fa-floppy-disk" />
                {t('common.save')}
              </Button>
            </div>
          </form>
        )}
      </Card>

      {/* 1b. Shop delivery charges */}
      <Card>
        <div className="mb-4">
          <h2 className="text-base font-semibold text-shaolin-gold">
            {t('shop.delivery.title')}
          </h2>
          <p className="text-xs text-gray-400 mt-0.5">{t('shop.delivery.subtitle')}</p>
        </div>

        {settingsQuery.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : settingsQuery.isError ? (
          <p className="text-sm text-red-400">{t('common.error')}</p>
        ) : (
          <form onSubmit={handleDeliverySubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={t('shop.delivery.insideDhaka')} hint={t('shop.delivery.rangeHint')}>
                <Input
                  type="number"
                  inputMode="numeric"
                  min="0"
                  max="10000"
                  step="1"
                  required
                  value={deliveryValues.delivery_charge_inside_dhaka}
                  onChange={(e) =>
                    handleDeliveryChange('delivery_charge_inside_dhaka', e.target.value)
                  }
                />
              </Field>
              <Field label={t('shop.delivery.outsideDhaka')} hint={t('shop.delivery.rangeHint')}>
                <Input
                  type="number"
                  inputMode="numeric"
                  min="0"
                  max="10000"
                  step="1"
                  required
                  value={deliveryValues.delivery_charge_outside_dhaka}
                  onChange={(e) =>
                    handleDeliveryChange('delivery_charge_outside_dhaka', e.target.value)
                  }
                />
              </Field>
            </div>

            <StatusBanner message={deliveryFeedback?.text} tone={deliveryFeedback?.tone} />

            <div className="flex justify-end">
              <Button type="submit" loading={saveDeliveryMutation.isPending}>
                <i className="fa-solid fa-floppy-disk" />
                {t('common.save')}
              </Button>
            </div>
          </form>
        )}
      </Card>

      {/* 2. Reminder templates */}
      <Card>
        <div className="mb-4">
          <h2 className="text-base font-semibold text-shaolin-gold">
            {t('settings.templates.title')}
          </h2>
          <p className="text-xs text-gray-400 mt-0.5">{t('settings.templates.hint')}</p>
        </div>

        {settingsQuery.isLoading ? (
          <div className="py-8 flex justify-center">
            <Spinner />
          </div>
        ) : settingsQuery.isError ? (
          <p className="text-sm text-red-400">{t('common.error')}</p>
        ) : (
          <form onSubmit={handleTemplateSubmit} className="space-y-5">
            <div className="space-y-2">
              <Field label={t('settings.templates.enLabel')}>
                <Textarea
                  rows={3}
                  value={templateValues.reminder_template_en}
                  onChange={(e) => handleTemplateChange('reminder_template_en', e.target.value)}
                />
              </Field>
              <div className="rounded-lg bg-shaolin-black/70 border border-white/10 px-3 py-2 text-xs">
                <div className="text-gray-400 mb-1">{t('settings.templates.preview')}</div>
                <div className="text-gray-200 whitespace-pre-wrap break-words">{previewEn}</div>
              </div>
            </div>

            <div className="space-y-2">
              <Field label={t('settings.templates.bnLabel')}>
                <Textarea
                  rows={3}
                  value={templateValues.reminder_template_bn}
                  onChange={(e) => handleTemplateChange('reminder_template_bn', e.target.value)}
                />
              </Field>
              <div className="rounded-lg bg-shaolin-black/70 border border-white/10 px-3 py-2 text-xs">
                <div className="text-gray-400 mb-1">{t('settings.templates.preview')}</div>
                <div className="text-gray-200 whitespace-pre-wrap break-words">{previewBn}</div>
              </div>
            </div>

            <StatusBanner message={templateFeedback?.text} tone={templateFeedback?.tone} />

            <div className="flex justify-end">
              <Button type="submit" loading={saveTemplateMutation.isPending}>
                <i className="fa-solid fa-floppy-disk" />
                {t('common.save')}
              </Button>
            </div>
          </form>
        )}
      </Card>

      {/* 3. Categories */}
      <Card>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-semibold text-shaolin-gold">
              {t('settings.categories.title')}
            </h2>
            <p className="text-xs text-gray-400 mt-0.5">{t('settings.categories.subtitle')}</p>
          </div>
          <Button onClick={openAddCategory}>
            <i className="fa-solid fa-plus" />
            {t('settings.categories.add')}
          </Button>
        </div>

        <div className="space-y-4">
          <StatusBanner message={catFeedback?.text} tone={catFeedback?.tone} />

          {categoriesQuery.isLoading ? (
            <div className="py-8 flex justify-center">
              <Spinner />
            </div>
          ) : categoriesQuery.isError ? (
            <div className="space-y-3">
              <p className="text-sm text-red-400">{t('common.error')}</p>
              <Button variant="secondary" onClick={() => categoriesQuery.refetch()}>
                {t('dashboard.charts.retry')}
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {renderCategoryGroup(t('settings.categories.incomeGroup'), inCategories)}
              {renderCategoryGroup(t('settings.categories.expenseGroup'), outCategories)}
            </div>
          )}
        </div>
      </Card>

      {/* 4. Change password */}
      <Card>
        <h2 className="text-base font-semibold text-shaolin-gold mb-4">
          {t('settings.password.title')}
        </h2>
        <form onSubmit={handlePasswordSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label={t('settings.password.current')}>
              <Input
                type="password"
                autoComplete="current-password"
                required
                value={pwForm.current}
                onChange={(e) => setPwForm((prev) => ({ ...prev, current: e.target.value }))}
              />
            </Field>
            <Field label={t('settings.password.next')} hint={t('settings.password.minLengthHint')}>
              <Input
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={pwForm.next}
                onChange={(e) => setPwForm((prev) => ({ ...prev, next: e.target.value }))}
              />
            </Field>
            <Field label={t('settings.password.confirm')}>
              <Input
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={pwForm.confirm}
                onChange={(e) => setPwForm((prev) => ({ ...prev, confirm: e.target.value }))}
              />
            </Field>
          </div>

          <StatusBanner message={pwFeedback?.text} tone={pwFeedback?.tone} />

          <div className="flex justify-end">
            <Button type="submit" loading={changePasswordMutation.isPending}>
              <i className="fa-solid fa-key" />
              {t('settings.password.submit')}
            </Button>
          </div>
        </form>
      </Card>

      {/* 5. Data export */}
      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-shaolin-gold">{t('settings.export.title')}</h2>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          {EXPORT_TABLES.map((tbl) => (
            <a
              key={tbl.key}
              href={`/api/export/${tbl.key}`}
              download
              className="inline-flex items-center justify-center sm:justify-start gap-2 min-h-11 px-3 py-2 rounded-lg text-sm font-medium bg-shaolin-black text-white border border-shaolin-gold/30 hover:border-shaolin-gold hover:bg-neutral-900 transition-colors"
            >
              <i className={`${tbl.icon} text-shaolin-gold shrink-0`} />
              <span className="truncate">{t(`settings.export.tables.${tbl.key}`)}</span>
              <i className="fa-solid fa-download text-xs text-gray-400 ml-auto shrink-0" />
            </a>
          ))}
        </div>

        <div className="flex items-start gap-2.5 rounded-lg bg-shaolin-gold/10 border border-shaolin-gold/25 px-3 py-2.5 text-xs text-gray-200">
          <i className="fa-solid fa-circle-info text-shaolin-gold mt-0.5 shrink-0" />
          <p>{t('settings.export.backupNote')}</p>
        </div>
      </Card>

      {/* 6. Language toggle & Logout */}
      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-shaolin-gold">
          {t('settings.account.title')}
        </h2>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-white">{t('common.language')}</div>
            <div className="text-xs text-gray-400">{t('settings.account.languageDesc')}</div>
          </div>
          <Button variant="secondary" onClick={toggleLang}>
            <i className="fa-solid fa-language" />
            {lang === 'en' ? t('common.bangla') : t('common.english')}
          </Button>
        </div>

        <div className="border-t border-white/10 pt-4 flex justify-end">
          <Button variant="danger" onClick={handleLogout} className="w-full sm:w-auto">
            <i className="fa-solid fa-right-from-bracket" />
            {t('nav.logout')}
          </Button>
        </div>
      </Card>

      {/* Category Add / Edit Modal */}
      <Modal
        open={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        title={editingCat ? t('settings.categories.edit') : t('settings.categories.add')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCatModalOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              form="category-form"
              loading={saveCategoryMutation.isPending}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <form id="category-form" onSubmit={handleCatSubmit} className="space-y-4">
          {!editingCat && (
            <>
              <Field label={t('settings.categories.direction')}>
                <Select
                  value={catForm.direction}
                  onChange={(e) => setCatForm((prev) => ({ ...prev, direction: e.target.value }))}
                >
                  <option value="in">{t('settings.categories.dirIn')}</option>
                  <option value="out">{t('settings.categories.dirOut')}</option>
                </Select>
              </Field>
              <Field label={t('settings.categories.key')} hint={t('settings.categories.keyHint')}>
                <Input
                  required
                  pattern="^[a-z0-9_]+$"
                  value={catForm.key}
                  onChange={(e) => {
                    setKeyEdited(true);
                    setCatForm((prev) => ({ ...prev, key: e.target.value }));
                  }}
                />
              </Field>
            </>
          )}

          <Field label={t('settings.categories.nameEn')}>
            <Input
              required
              value={catForm.name_en}
              onChange={(e) => {
                const val = e.target.value;
                setCatForm((prev) => ({
                  ...prev,
                  name_en: val,
                  key: !editingCat && !keyEdited ? slugifyKey(val) : prev.key,
                }));
              }}
            />
          </Field>

          <Field label={t('settings.categories.nameBn')}>
            <Input
              required
              value={catForm.name_bn}
              onChange={(e) => setCatForm((prev) => ({ ...prev, name_bn: e.target.value }))}
            />
          </Field>

          <StatusBanner message={catModalErr} tone="error" />
        </form>
      </Modal>

      {/* Category Delete Confirm */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteCategoryMutation.mutate(deleteTarget.id)}
        title={t('settings.categories.deleteTitle')}
        message={t('settings.categories.deleteConfirm', {
          name: deleteTarget
            ? lang === 'bn'
              ? deleteTarget.name_bn || deleteTarget.name_en
              : deleteTarget.name_en
            : '',
        })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleteCategoryMutation.isPending}
      />
    </div>
  );
}
