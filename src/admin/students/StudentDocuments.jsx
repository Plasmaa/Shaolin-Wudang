import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { newId } from '../../../shared/ids';
import { del, get, post, queueUpload } from '../api.js';
import { useFmt, useT } from '../i18n/index.jsx';
import { useQueuedFile } from '../offline/photos.js';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Field,
  Select,
  Spinner,
} from '../components/ui.jsx';
import { resizeImageToBlob } from './photo.js';

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const DOC_TYPES = ['nid', 'birth_certificate', 'other'];

function formatBytes(bytes, fmtNum) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${fmtNum(bytes)} B`;
  if (bytes < 1024 * 1024) return `${fmtNum(Math.round(bytes / 1024))} KB`;
  return `${fmtNum(Number((bytes / (1024 * 1024)).toFixed(1)))} MB`;
}

function DocumentRow({ doc, onDelete }) {
  const t = useT();
  const { fmtNum } = useFmt();
  const uploadPath = `/api/documents/${doc.id}/file`;
  const { url, pending, type: queuedType } = useQueuedFile(uploadPath, doc.file_url);

  const typeLabel = DOC_TYPES.includes(doc.label)
    ? t(`documents.types.${doc.label}`)
    : doc.label || t('documents.types.other');

  const effectiveMime = queuedType || doc.mime || '';
  const isPdf =
    effectiveMime === 'application/pdf' ||
    (!effectiveMime && Boolean(doc.file_url?.toLowerCase().endsWith('.pdf')));
  const isImage = Boolean(url) && !isPdf;

  return (
    <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-shaolin-black border border-white/10">
      <div className="flex items-center gap-3 min-w-0">
        {isPdf ? (
          <div className="w-12 h-12 rounded-lg bg-red-500/15 border border-red-500/30 text-red-400 flex items-center justify-center shrink-0">
            <i className="fa-solid fa-file-pdf text-xl" />
          </div>
        ) : isImage ? (
          <img
            src={url}
            alt={typeLabel}
            className="w-12 h-12 rounded-lg object-cover border border-white/15 shrink-0"
          />
        ) : (
          <div className="w-12 h-12 rounded-lg bg-white/5 border border-white/10 text-gray-500 flex items-center justify-center shrink-0">
            <i className="fa-solid fa-file text-lg" />
          </div>
        )}

        <div className="min-w-0 space-y-1">
          <div className="text-sm font-medium text-white truncate">{typeLabel}</div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-400">
            {doc.size != null && (
              <span className="tabular-nums">{formatBytes(doc.size, fmtNum)}</span>
            )}
            {pending && <Badge tone="yellow">{t('documents.pendingUpload')}</Badge>}
            {!url && !pending && <Badge tone="red">{t('documents.uploadFailed')}</Badge>}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {url && (
          <Button
            variant="secondary"
            onClick={() => window.open(url, '_blank')}
            className="px-3 min-w-11"
            aria-label={t('documents.view')}
          >
            <i className="fa-solid fa-eye" />
            <span className="hidden sm:inline">{t('documents.view')}</span>
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() => onDelete(doc)}
          aria-label={t('common.delete')}
          className="px-3 min-w-11 text-red-400 hover:text-red-300"
        >
          <i className="fa-solid fa-trash" />
        </Button>
      </div>
    </div>
  );
}

export default function StudentDocuments({ studentId }) {
  const t = useT();
  const queryClient = useQueryClient();
  const idKey = String(studentId);
  const queryKey = ['student', idKey, 'documents'];

  const [docType, setDocType] = useState('nid');
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);

  const docsQuery = useQuery({
    queryKey,
    queryFn: () => get(`/students/${studentId}/documents`),
  });

  const deleteMutation = useMutation({
    mutationFn: (docId) => del(`/documents/${docId}`),
    onSuccess: () => {
      setDeleteTarget(null);
      setError('');
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (err) => {
      setDeleteTarget(null);
      setError(err?.message || t('common.error'));
    },
  });

  async function handleFilePick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setError('');
    setProcessing(true);

    try {
      const isPdf =
        file.type === 'application/pdf' ||
        (!file.type && file.name.toLowerCase().endsWith('.pdf'));
      const isImage = file.type.startsWith('image/');

      if (!isPdf && !isImage) {
        setError(t('documents.unsupportedType'));
        return;
      }

      let blob;
      if (isPdf) {
        if (file.size === 0) {
          setError(t('documents.uploadError'));
          return;
        }
        if (file.size > MAX_DOCUMENT_BYTES) {
          setError(t('documents.fileTooLarge'));
          return;
        }
        blob =
          file.type === 'application/pdf'
            ? file
            : new Blob([file], { type: 'application/pdf' });
      } else {
        blob = await resizeImageToBlob(file, 1600, 0.85);
        if (blob.size > MAX_DOCUMENT_BYTES) {
          setError(t('documents.fileTooLarge'));
          return;
        }
      }

      const docId = newId();
      await post(`/students/${studentId}/documents`, { id: docId, label: docType });
      const res = await queueUpload(`/api/documents/${docId}/file`, blob);
      if (res?.preview_url && res.preview_url.startsWith('blob:') && URL.revokeObjectURL) {
        URL.revokeObjectURL(res.preview_url);
      }
      await queryClient.invalidateQueries({ queryKey });
    } catch (err) {
      setError(err?.message || t('documents.uploadError'));
    } finally {
      setProcessing(false);
    }
  }

  const items = docsQuery.data?.items || [];

  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-shaolin-gold">{t('documents.title')}</h2>
        <span className="text-xs text-gray-400">{t('documents.hint')}</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
        <Field label={t('documents.typeLabel')}>
          <Select value={docType} onChange={(e) => setDocType(e.target.value)} disabled={processing}>
            {DOC_TYPES.map((key) => (
              <option key={key} value={key}>
                {t(`documents.types.${key}`)}
              </option>
            ))}
          </Select>
        </Field>

        <div className="flex flex-wrap gap-2">
          <label className="inline-flex items-center justify-center gap-2 min-h-11 px-3.5 py-2 rounded-lg text-sm bg-shaolin-black border border-white/15 text-white hover:border-shaolin-gold cursor-pointer">
            <i className="fa-solid fa-camera" />
            <span>{t('documents.takePhoto')}</span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFilePick}
              disabled={processing}
              className="sr-only"
            />
          </label>
          <label className="inline-flex items-center justify-center gap-2 min-h-11 px-3.5 py-2 rounded-lg text-sm bg-shaolin-black border border-white/15 text-white hover:border-shaolin-gold cursor-pointer">
            <i className="fa-solid fa-file-arrow-up" />
            <span>{t('documents.chooseFile')}</span>
            <input
              type="file"
              accept="image/*,application/pdf"
              onChange={handleFilePick}
              disabled={processing}
              className="sr-only"
            />
          </label>
        </div>
      </div>

      {processing && <p className="text-xs text-shaolin-gold">{t('documents.processing')}</p>}
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}

      {docsQuery.isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-400 py-2">{t('documents.empty')}</p>
      ) : (
        <div className="space-y-2">
          {items.map((doc) => (
            <DocumentRow key={doc.id} doc={doc} onDelete={setDeleteTarget} />
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
        title={t('documents.deleteTitle')}
        message={t('documents.deleteMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleteMutation.isPending}
      />
    </Card>
  );
}
