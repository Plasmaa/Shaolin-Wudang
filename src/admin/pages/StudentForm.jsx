import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, put, uploadPhoto } from '../api.js';
import { useLang, useT } from '../i18n/index.jsx';
import {
  Avatar,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  Textarea,
} from '../components/ui.jsx';
import { todayDhaka } from '../students/dates.js';
import { resizeImageToBlob } from '../students/photo.js';

function StudentFormInner({ isEdit, studentId, initialValues, existingPhotoUrl, belts }) {
  const t = useT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [form, setForm] = useState(initialValues);
  const [photoBlob, setPhotoBlob] = useState(null);
  const [photoPreview, setPhotoPreview] = useState(existingPhotoUrl || '');
  const [processingPhoto, setProcessingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [snError, setSnError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [savedId, setSavedId] = useState(isEdit ? Number(studentId) : null);

  useEffect(() => {
    return () => {
      if (photoPreview && photoPreview.startsWith('blob:')) {
        URL.revokeObjectURL(photoPreview);
      }
    };
  }, [photoPreview]);

  function setField(key, value) {
    if (key === 'sn') setSnError('');
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handlePhotoPick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPhotoError('');
    setProcessingPhoto(true);
    try {
      const blob = await resizeImageToBlob(file, 400);
      const preview = URL.createObjectURL(blob);
      setPhotoBlob(blob);
      setPhotoPreview(preview);
    } catch {
      setPhotoError(t('students.photoError'));
    } finally {
      setProcessingPhoto(false);
    }
  }

  function clearSelectedPhoto() {
    setPhotoBlob(null);
    setPhotoPreview(existingPhotoUrl || '');
    setPhotoError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSnError('');
    setSubmitError('');
    setPhotoError('');
    setSubmitting(true);

    try {
      let targetId = savedId;

      if (!targetId) {
        const payload = {
          name: form.name.trim(),
          admission_date: form.admission_date,
          monthly_fee: Number(form.monthly_fee || 0),
          admission_fee: Number(form.admission_fee || 0),
        };
        if (form.sn !== '') payload.sn = Number(form.sn);
        if (form.reg_no.trim()) payload.reg_no = form.reg_no.trim();
        if (form.gender) payload.gender = form.gender;
        if (form.dob) payload.dob = form.dob;
        if (form.phone.trim()) payload.phone = form.phone.trim();
        if (form.guardian_name.trim()) payload.guardian_name = form.guardian_name.trim();
        if (form.guardian_phone.trim()) payload.guardian_phone = form.guardian_phone.trim();
        if (form.address.trim()) payload.address = form.address.trim();
        if (form.notes.trim()) payload.notes = form.notes.trim();
        if (form.belt_id) payload.belt_id = Number(form.belt_id);

        const res = await post('/students', payload);
        targetId = res.student.id;
        setSavedId(targetId);
      } else {
        const payload = {
          name: form.name.trim(),
          sn: form.sn !== '' ? Number(form.sn) : undefined,
          reg_no: form.reg_no.trim() || null,
          gender: form.gender || null,
          dob: form.dob || null,
          phone: form.phone.trim() || null,
          guardian_name: form.guardian_name.trim() || null,
          guardian_phone: form.guardian_phone.trim() || null,
          address: form.address.trim() || null,
          admission_date: form.admission_date,
          monthly_fee: Number(form.monthly_fee || 0),
          notes: form.notes.trim() || null,
        };
        await put(`/students/${targetId}`, payload);
      }

      if (photoBlob) {
        try {
          await uploadPhoto(targetId, photoBlob);
        } catch {
          queryClient.invalidateQueries({ queryKey: ['students'] });
          queryClient.invalidateQueries({ queryKey: ['student', String(targetId)] });
          setPhotoError(t('students.photoError'));
          setSubmitting(false);
          return;
        }
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['students'] }),
        queryClient.invalidateQueries({ queryKey: ['student', String(targetId)] }),
        queryClient.invalidateQueries({ queryKey: ['parties'] }),
        queryClient.invalidateQueries({ queryKey: ['dues'] }),
        queryClient.invalidateQueries({ queryKey: ['belts'] }),
        queryClient.invalidateQueries({ queryKey: ['analytics'] }),
      ]);

      navigate(`/admin/students/${targetId}`, { replace: true });
    } catch (err) {
      if (err?.code === 'sn_taken' || err?.status === 409) {
        setSnError(t('students.snTaken'));
      } else {
        setSubmitError(err?.message || t('common.error'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Photo Picker */}
      <Card className="flex flex-col sm:flex-row sm:items-center gap-4">
        <Avatar photoUrl={photoPreview || null} name={form.name || '?'} size="lg" />
        <div className="space-y-2 flex-1 min-w-0">
          <div className="text-sm font-medium text-gray-200">{t('students.photo')}</div>
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex items-center justify-center gap-2 min-h-11 px-3.5 py-2 rounded-lg text-sm bg-shaolin-black border border-white/15 text-white hover:border-shaolin-gold cursor-pointer">
              <i className="fa-solid fa-image" />
              <span>{t('students.choosePhoto')}</span>
              <input
                type="file"
                accept="image/*"
                onChange={handlePhotoPick}
                className="sr-only"
              />
            </label>
            <label className="inline-flex items-center justify-center gap-2 min-h-11 px-3.5 py-2 rounded-lg text-sm bg-shaolin-black border border-white/15 text-white hover:border-shaolin-gold cursor-pointer">
              <i className="fa-solid fa-camera" />
              <span>{t('students.takePhoto')}</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePhotoPick}
                className="sr-only"
              />
            </label>
            {photoBlob && (
              <Button variant="ghost" onClick={clearSelectedPhoto}>
                {t('students.removePhoto')}
              </Button>
            )}
          </div>
          {processingPhoto && <p className="text-xs text-shaolin-gold">{t('students.photoProcessing')}</p>}
          {photoError && <p className="text-xs text-red-400">{photoError}</p>}
        </div>
      </Card>

      {/* Main Fields */}
      <Card className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label={`${t('students.name')} *`} className="sm:col-span-2">
            <Input
              required
              value={form.name}
              onChange={(e) => setField('name', e.target.value)}
            />
          </Field>

          <Field
            label={t('students.sn')}
            error={snError}
            hint={!isEdit ? t('students.snAutoHint') : undefined}
          >
            <Input
              type="number"
              min="1"
              step="1"
              value={form.sn}
              onChange={(e) => setField('sn', e.target.value)}
            />
          </Field>

          <Field label={t('students.regNo')}>
            <Input
              value={form.reg_no}
              onChange={(e) => setField('reg_no', e.target.value)}
            />
          </Field>

          <Field label={t('students.gender')}>
            <Select value={form.gender} onChange={(e) => setField('gender', e.target.value)}>
              <option value="">{t('students.genderNone')}</option>
              <option value="male">{t('students.genderMale')}</option>
              <option value="female">{t('students.genderFemale')}</option>
              <option value="other">{t('students.genderOther')}</option>
            </Select>
          </Field>

          <Field label={t('students.dob')}>
            <Input
              type="date"
              value={form.dob}
              onChange={(e) => setField('dob', e.target.value)}
            />
          </Field>

          <Field label={t('students.phone')}>
            <Input
              type="tel"
              value={form.phone}
              onChange={(e) => setField('phone', e.target.value)}
            />
          </Field>

          <Field label={t('students.admissionDate')}>
            <Input
              type="date"
              required
              value={form.admission_date}
              onChange={(e) => setField('admission_date', e.target.value)}
            />
          </Field>

          <Field label={t('students.guardianName')}>
            <Input
              value={form.guardian_name}
              onChange={(e) => setField('guardian_name', e.target.value)}
            />
          </Field>

          <Field label={t('students.guardianPhone')}>
            <Input
              type="tel"
              value={form.guardian_phone}
              onChange={(e) => setField('guardian_phone', e.target.value)}
            />
          </Field>

          <Field label={t('students.monthlyFee')}>
            <Input
              type="number"
              min="0"
              step="1"
              required
              value={form.monthly_fee}
              onChange={(e) => setField('monthly_fee', e.target.value)}
            />
          </Field>

          {!isEdit && (
            <>
              <Field label={t('students.admissionFee')}>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={form.admission_fee}
                  onChange={(e) => setField('admission_fee', e.target.value)}
                />
              </Field>

              <Field label={t('students.initialBelt')}>
                <Select value={form.belt_id} onChange={(e) => setField('belt_id', e.target.value)}>
                  <option value="">{t('students.noBelt')}</option>
                  {belts.map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {lang === 'bn' ? b.name_bn || b.name_en : b.name_en}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          )}

          <Field label={t('students.address')} className="sm:col-span-2">
            <Input
              value={form.address}
              onChange={(e) => setField('address', e.target.value)}
            />
          </Field>

          <Field label={t('students.notes')} className="sm:col-span-2">
            <Textarea
              value={form.notes}
              onChange={(e) => setField('notes', e.target.value)}
            />
          </Field>
        </div>

        {submitError && (
          <div
            role="alert"
            className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2"
          >
            {submitError}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Link to={isEdit ? `/admin/students/${studentId}` : '/admin/students'}>
            <Button variant="secondary">{t('common.cancel')}</Button>
          </Link>
          <Button type="submit" loading={submitting} disabled={processingPhoto}>
            {t('common.save')}
          </Button>
        </div>
      </Card>
    </form>
  );
}

export default function StudentForm() {
  const t = useT();
  const { id } = useParams();
  const isEdit = Boolean(id);

  const studentQuery = useQuery({
    queryKey: ['student', id],
    queryFn: () => get(`/students/${id}`),
    enabled: isEdit,
  });

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => get('/settings'),
    enabled: !isEdit,
  });

  const beltsQuery = useQuery({
    queryKey: ['belts'],
    queryFn: () => get('/belts'),
    enabled: !isEdit,
  });

  const isLoading = isEdit
    ? studentQuery.isLoading
    : settingsQuery.isLoading || beltsQuery.isLoading;

  const isError = isEdit ? studentQuery.isError : false;

  const student = studentQuery.data?.student;
  const settings = settingsQuery.data?.settings || {};
  const belts = beltsQuery.data?.items || [];

  const initialValues = isEdit && student
    ? {
        name: student.name || '',
        sn: student.sn != null ? String(student.sn) : '',
        reg_no: student.reg_no || '',
        gender: student.gender || '',
        dob: student.dob || '',
        phone: student.phone || '',
        guardian_name: student.guardian_name || '',
        guardian_phone: student.guardian_phone || '',
        address: student.address || '',
        admission_date: student.admission_date || todayDhaka(),
        monthly_fee: String(student.monthly_fee ?? 0),
        admission_fee: '0',
        belt_id: '',
        notes: student.notes || '',
      }
    : {
        name: '',
        sn: '',
        reg_no: '',
        gender: '',
        dob: '',
        phone: '',
        guardian_name: '',
        guardian_phone: '',
        address: '',
        admission_date: todayDhaka(),
        monthly_fee: String(settings.default_monthly_fee ?? 0),
        admission_fee: String(settings.admission_fee ?? 0),
        belt_id: belts[0] ? String(belts[0].id) : '',
        notes: '',
      };

  return (
    <div className="space-y-4">
      <PageHeader
        title={isEdit ? t('students.editStudent') : t('students.newStudent')}
        actions={
          <Link to={isEdit ? `/admin/students/${id}` : '/admin/students'}>
            <Button variant="secondary">
              <i className="fa-solid fa-arrow-left" />
              {t('common.back')}
            </Button>
          </Link>
        }
      />

      {isLoading ? (
        <div className="flex justify-center py-12">
          <Spinner size="lg" />
        </div>
      ) : isError || (isEdit && !student) ? (
        <Card className="text-center py-8 space-y-3">
          <p className="text-sm text-red-400">{t('students.notFound')}</p>
          <Link to="/admin/students">
            <Button variant="secondary">{t('common.back')}</Button>
          </Link>
        </Card>
      ) : (
        <StudentFormInner
          key={isEdit ? `edit-${student.id}-${student.sn}-${student.monthly_fee}` : `new-${belts.length}`}
          isEdit={isEdit}
          studentId={id}
          initialValues={initialValues}
          existingPhotoUrl={student?.photo_url || ''}
          belts={belts}
        />
      )}
    </div>
  );
}
