import React, { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, put } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { fillTemplate, waLink } from '../lib/whatsapp.js';
import {
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Modal,
  MoneyText,
  Spinner,
} from '../components/ui.jsx';
import BeltBadge from '../students/BeltBadge.jsx';
import StudentAttendanceTab from '../students/StudentAttendanceTab.jsx';
import StudentBeltsTab from '../students/StudentBeltsTab.jsx';
import StudentDocuments from '../students/StudentDocuments.jsx';
import StudentFeesTab from '../students/StudentFeesTab.jsx';

export default function StudentDetail() {
  const t = useT();
  const { lang } = useLang();
  const { fmtDate, fmtMoney, fmtNum } = useFmt();
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState('profile');
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [hasRecordsModalOpen, setHasRecordsModalOpen] = useState(false);
  const [actionError, setActionError] = useState('');

  const studentQuery = useQuery({
    queryKey: ['student', id],
    queryFn: () => get(`/students/${id}`),
  });

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => get('/settings'),
  });

  const statusMutation = useMutation({
    mutationFn: (nextStatus) => put(`/students/${id}`, { status: nextStatus }),
    onSuccess: () => {
      setStatusDialogOpen(false);
      setHasRecordsModalOpen(false);
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['student', id] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['dues'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => {
      setStatusDialogOpen(false);
      setActionError(err?.message || t('common.error'));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => del(`/students/${id}`),
    onSuccess: () => {
      setDeleteDialogOpen(false);
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['parties'] });
      queryClient.invalidateQueries({ queryKey: ['belts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      navigate('/admin/students', { replace: true });
    },
    onError: (err) => {
      setDeleteDialogOpen(false);
      if (err?.code === 'has_records' || err?.status === 409) {
        setHasRecordsModalOpen(true);
      } else {
        setActionError(err?.message || t('common.error'));
      }
    },
  });

  if (studentQuery.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spinner size="lg" />
      </div>
    );
  }

  if (studentQuery.isError || !studentQuery.data?.student) {
    return (
      <Card className="text-center py-10 space-y-3">
        <p className="text-sm text-red-400">{t('students.notFound')}</p>
        <Link to="/admin/students">
          <Button variant="secondary">{t('common.back')}</Button>
        </Link>
      </Card>
    );
  }

  const { student, pauses = [], promotions = [] } = studentQuery.data;
  const settings = settingsQuery.data?.settings || {};

  const contactPhone = student.guardian_phone || student.phone || '';
  const countryCode = settings.whatsapp_country_code || '880';
  const schoolName = settings.school_name || 'Shaolin & Wudang Kung-Fu School';
  const tpl =
    lang === 'bn'
      ? settings.reminder_template_bn || settings.reminder_template_en
      : settings.reminder_template_en || settings.reminder_template_bn;
  const waText =
    student.balance > 0 && tpl
      ? fillTemplate(tpl, {
          name: student.name,
          amount: fmtNum(student.balance),
          school: schoolName,
        })
      : '';
  const whatsappUrl = contactPhone ? waLink(contactPhone, waText, countryCode) : '';

  const isActive = student.status === 'active';
  const genderLabel =
    student.gender === 'male'
      ? t('students.genderMale')
      : student.gender === 'female'
        ? t('students.genderFemale')
        : student.gender === 'other'
          ? t('students.genderOther')
          : '—';

  const TABS = [
    { id: 'profile', label: t('students.tabs.profile'), icon: 'fa-solid fa-user' },
    { id: 'attendance', label: t('students.tabs.attendance'), icon: 'fa-solid fa-calendar-check' },
    { id: 'belts', label: t('students.tabs.belts'), icon: 'fa-solid fa-award' },
    { id: 'fees', label: t('students.tabs.fees'), icon: 'fa-solid fa-coins' },
  ];

  const profileRows = [
    { label: t('students.sn'), value: `#${fmtNum(student.sn)}` },
    { label: t('students.regNo'), value: student.reg_no || '—' },
    { label: t('students.gender'), value: genderLabel },
    { label: t('students.dob'), value: student.dob ? fmtDate(student.dob) : '—' },
    { label: t('students.phone'), value: student.phone || '—' },
    { label: t('students.guardianName'), value: student.guardian_name || '—' },
    { label: t('students.guardianPhone'), value: student.guardian_phone || '—' },
    { label: t('students.admissionDate'), value: fmtDate(student.admission_date) },
    { label: t('students.monthlyFee'), value: fmtMoney(student.monthly_fee) },
    { label: t('students.address'), value: student.address || '—' },
    { label: t('students.notes'), value: student.notes || '—' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Link to="/admin/students">
          <Button variant="ghost" className="px-2.5">
            <i className="fa-solid fa-arrow-left" />
            <span>{t('common.back')}</span>
          </Button>
        </Link>
        <Link to={`/admin/students/${student.id}/edit`}>
          <Button variant="secondary">
            <i className="fa-solid fa-pen" />
            <span>{t('common.edit')}</span>
          </Button>
        </Link>
      </div>

      {/* Student Header Card */}
      <Card className="space-y-4">
        <div className="flex items-start gap-3.5 sm:gap-4">
          <Avatar
            photoUrl={student.photo_url}
            studentId={student.id}
            name={student.name}
            size="lg"
            className="w-16 h-16 sm:w-20 sm:h-20 text-xl"
          />

          <div className="flex-1 min-w-0">
            <h1 className="text-lg sm:text-2xl font-bold text-white break-words">
              {student.name}
            </h1>

            <div className="flex flex-wrap items-center gap-1.5 mt-1 text-xs text-gray-300">
              <span className="tabular-nums font-medium">
                {t('attendance.snPrefix')} #{fmtNum(student.sn)}
              </span>
              {student.reg_no && (
                <span>
                  • {t('attendance.regPrefix')}: {student.reg_no}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              {student.belt && <BeltBadge belt={student.belt} />}
              <Badge tone={isActive ? 'green' : 'red'}>
                {isActive ? t('students.statusActive') : t('students.statusLeft')}
              </Badge>
              {student.paused && <Badge tone="yellow">{t('students.paused')}</Badge>}
            </div>
          </div>

          <div className="text-right shrink-0">
            <div className="text-[11px] text-gray-400">
              {student.balance > 0
                ? t('students.balanceDue')
                : student.balance < 0
                  ? t('students.balanceAdvance')
                  : t('students.balanceSettled')}
            </div>
            <MoneyText amount={student.balance} lang={lang} className="text-base sm:text-lg" />
          </div>
        </div>

        {/* Contact Actions */}
        {contactPhone && (
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10">
            <a
              href={`tel:${contactPhone}`}
              className="inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm font-medium bg-shaolin-black border border-white/15 text-white hover:border-shaolin-gold transition-colors"
            >
              <i className="fa-solid fa-phone text-shaolin-gold" />
              <span>{t('students.call')}</span>
            </a>
            {whatsappUrl ? (
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm font-medium bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 transition-colors"
              >
                <i className="fa-brands fa-whatsapp text-base" />
                <span>{t('students.whatsapp')}</span>
              </a>
            ) : null}
          </div>
        )}
      </Card>

      {actionError && (
        <div
          role="alert"
          className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-xl px-4 py-3"
        >
          {actionError}
        </div>
      )}

      {/* Tabs */}
      <div className="grid grid-cols-4 gap-1 bg-shaolin-dark border border-shaolin-gold/15 p-1 rounded-xl">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`min-h-11 px-2 py-1.5 rounded-lg text-xs sm:text-sm font-medium flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 transition-colors cursor-pointer ${
              tab === item.id
                ? 'bg-shaolin-gold text-shaolin-black font-semibold'
                : 'text-gray-300 hover:text-white'
            }`}
          >
            <i className={item.icon} />
            <span className="truncate max-w-full">{item.label}</span>
          </button>
        ))}
      </div>

      {/* Tab Content */}
      {tab === 'profile' && (
        <div className="space-y-4">
          <Card>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
              {profileRows.map((row) => (
                <div key={row.label} className="border-b border-white/5 pb-2">
                  <dt className="text-xs text-gray-400">{row.label}</dt>
                  <dd className="text-sm text-white mt-0.5 break-words">{row.value}</dd>
                </div>
              ))}
            </dl>
          </Card>

          <StudentDocuments studentId={student.id} />

          <Card className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="secondary"
              onClick={() => setStatusDialogOpen(true)}
            >
              <i className={isActive ? 'fa-solid fa-user-slash' : 'fa-solid fa-user-check'} />
              {isActive ? t('students.markAsLeft') : t('students.reactivate')}
            </Button>

            <Button variant="danger" onClick={() => setDeleteDialogOpen(true)}>
              <i className="fa-solid fa-trash" />
              {t('common.delete')}
            </Button>
          </Card>
        </div>
      )}

      {tab === 'attendance' && <StudentAttendanceTab studentId={student.id} />}
      {tab === 'belts' && <StudentBeltsTab student={student} promotions={promotions} />}
      {tab === 'fees' && <StudentFeesTab student={student} pauses={pauses} />}

      {/* Mark Left / Reactivate Confirm */}
      <ConfirmDialog
        open={statusDialogOpen}
        onClose={() => setStatusDialogOpen(false)}
        onConfirm={() => statusMutation.mutate(isActive ? 'left' : 'active')}
        title={isActive ? t('students.markAsLeftTitle') : t('students.reactivateTitle')}
        message={isActive ? t('students.markAsLeftMsg') : t('students.reactivateMsg')}
        confirmLabel={t('common.confirm')}
        cancelLabel={t('common.cancel')}
        tone={isActive ? 'danger' : 'primary'}
        loading={statusMutation.isPending}
      />

      {/* Delete Confirm */}
      <ConfirmDialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={t('students.deleteTitle')}
        message={t('students.deleteMsg', { name: student.name })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleteMutation.isPending}
      />

      {/* 409 has_records -> Suggest Mark as Left */}
      <Modal
        open={hasRecordsModalOpen}
        onClose={() => setHasRecordsModalOpen(false)}
        title={t('students.cannotDeleteTitle')}
        footer={
          <>
            <Button variant="secondary" onClick={() => setHasRecordsModalOpen(false)}>
              {t('common.close')}
            </Button>
            {isActive && (
              <Button
                variant="primary"
                loading={statusMutation.isPending}
                onClick={() => statusMutation.mutate('left')}
              >
                {t('students.markAsLeft')}
              </Button>
            )}
          </>
        }
      >
        <p className="text-sm text-gray-300">{t('students.cannotDeleteHasRecords')}</p>
      </Modal>
    </div>
  );
}
