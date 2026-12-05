import React, { useMemo, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { newId } from '../../../shared/ids';
import { del, get, post, put, queueUpload } from '../api.js';
import { useFmt, useLang, useT } from '../i18n/index.jsx';
import { useQueuedFile } from '../offline/photos.js';
import { resizeImageToBlob } from '../students/photo.js';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Textarea,
} from '../components/ui.jsx';
import {
  PAYMENT_METHODS,
  currentMonthDhaka,
  getApiErrorMessage,
  invalidateMoneyQueries,
  monthRange,
  qs,
  todayDhaka,
} from '../money/helpers.js';
import { AlertError, QueryError, QueryLoading, Toast, useToast } from '../money/components.jsx';

function productName(p, lang) {
  if (!p) return '';
  return lang === 'bn' && p.name_bn ? p.name_bn : p.name_en;
}

function ProductThumb({ product, name, size = 'md' }) {
  const firstImage = product?.images?.[0];
  const uploadPath = firstImage?.id ? `/api/product-images/${firstImage.id}/file` : null;
  const { url } = useQueuedFile(uploadPath, product?.image_url);
  const dims = size === 'lg' ? 'w-16 h-16' : 'w-12 h-12';

  if (url) {
    return (
      <img
        src={url}
        alt={name || ''}
        className={`${dims} rounded-lg object-cover border border-white/15 shrink-0 bg-shaolin-black`}
      />
    );
  }

  return (
    <div
      className={`${dims} rounded-lg bg-shaolin-black border border-white/10 text-gray-500 flex items-center justify-center shrink-0`}
      aria-hidden="true"
    >
      <i className="fa-solid fa-box-open" />
    </div>
  );
}

const MAX_PRODUCT_IMAGES = 6;
const MAX_PRODUCT_IMAGE_BYTES = 2 * 1024 * 1024;

function GalleryTile({
  image,
  index,
  total,
  busy,
  onMoveLeft,
  onMoveRight,
  onMakeMain,
  onRemove,
}) {
  const t = useT();
  const uploadPath = `/api/product-images/${image.id}/file`;
  const { url, pending } = useQueuedFile(uploadPath, image.url);
  const isMain = index === 0;

  return (
    <div
      className={`rounded-lg bg-shaolin-dark border overflow-hidden flex flex-col ${
        isMain ? 'col-span-2 border-shaolin-gold/45' : 'border-white/15'
      }`}
    >
      <div
        className={`relative bg-shaolin-black overflow-hidden ${
          isMain ? 'aspect-[16/10]' : 'aspect-square'
        }`}
      >
        {url ? (
          <img src={url} alt="" className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-gray-500">
            <i className="fa-solid fa-image text-xl" />
          </div>
        )}
        <div className="absolute top-1.5 left-1.5 flex flex-wrap gap-1">
          {isMain && <Badge tone="gold">{t('shop.mainBadge')}</Badge>}
          {pending && <Badge tone="yellow">{t('shop.pendingUpload')}</Badge>}
        </div>
      </div>

      <div className="p-1.5 flex items-center justify-between gap-1 border-t border-white/10">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={busy || index === 0}
            onClick={onMoveLeft}
            aria-label={t('shop.moveLeft')}
            title={t('shop.moveLeft')}
            className="min-h-8 min-w-8 px-1.5 rounded bg-shaolin-black border border-white/10 text-gray-300 hover:border-shaolin-gold hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer text-xs"
          >
            <i className="fa-solid fa-arrow-left" />
          </button>
          <button
            type="button"
            disabled={busy || index >= total - 1}
            onClick={onMoveRight}
            aria-label={t('shop.moveRight')}
            title={t('shop.moveRight')}
            className="min-h-8 min-w-8 px-1.5 rounded bg-shaolin-black border border-white/10 text-gray-300 hover:border-shaolin-gold hover:text-white disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer text-xs"
          >
            <i className="fa-solid fa-arrow-right" />
          </button>
          {!isMain && (
            <button
              type="button"
              disabled={busy}
              onClick={onMakeMain}
              className="min-h-8 px-2 rounded bg-shaolin-black border border-white/10 text-[11px] font-medium text-shaolin-gold hover:border-shaolin-gold disabled:opacity-40 cursor-pointer"
            >
              {t('shop.makeMain')}
            </button>
          )}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          aria-label={t('shop.removePhoto')}
          title={t('shop.removePhoto')}
          className="min-h-8 min-w-8 px-1.5 rounded text-red-400 hover:bg-red-500/15 disabled:opacity-40 cursor-pointer text-xs"
        >
          <i className="fa-solid fa-trash" />
        </button>
      </div>
    </div>
  );
}

function ProductFormModal({ open, onClose, product, onSaved, onDeleted }) {
  const t = useT();
  const { lang } = useLang();
  const qc = useQueryClient();

  const [savedProduct, setSavedProduct] = useState(product ?? null);
  const isEdit = Boolean(savedProduct);

  const [nameEn, setNameEn] = useState(product?.name_en || '');
  const [nameBn, setNameBn] = useState(product?.name_bn || '');
  const [description, setDescription] = useState(product?.description || '');
  const [inShop, setInShop] = useState(Boolean(product?.in_shop));
  const [costPrice, setCostPrice] = useState(product ? String(product.cost_price) : '0');
  const [sellPrice, setSellPrice] = useState(product ? String(product.sell_price) : '0');
  const [stockQty, setStockQty] = useState(product ? String(product.stock_qty) : '0');
  const [lowStockAt, setLowStockAt] = useState(product ? String(product.low_stock_at) : '2');
  const [images, setImages] = useState(() => product?.images || []);
  const [processingImage, setProcessingImage] = useState(false);
  const [galleryBusy, setGalleryBusy] = useState(false);
  const [imageError, setImageError] = useState('');
  const [removeImageTarget, setRemoveImageTarget] = useState(null);
  const [errMsg, setErrMsg] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  function buildProductPayload(includeStock) {
    const cost = Math.max(0, Math.round(Number(costPrice) || 0));
    const sell = Math.max(0, Math.round(Number(sellPrice) || 0));
    const lowAt = Math.max(0, Math.round(Number(lowStockAt) || 0));
    const payload = {
      name_en: nameEn.trim(),
      name_bn: nameBn.trim() || undefined,
      description: description.trim() || null,
      in_shop: inShop,
      cost_price: cost,
      sell_price: sell,
      low_stock_at: lowAt,
    };
    if (includeStock) {
      payload.stock_qty = Math.max(0, Math.round(Number(stockQty) || 0));
    }
    return payload;
  }

  async function ensureProductCreated() {
    if (savedProduct) return savedProduct;
    if (!nameEn.trim()) {
      setImageError(t('shop.enterNameFirst'));
      return null;
    }
    const payload = { id: newId(), ...buildProductPayload(true) };
    const res = await post('/products', payload);
    const created = res?.product;
    if (created) {
      setSavedProduct(created);
      invalidateMoneyQueries(qc, { productId: created.id });
    }
    return created;
  }

  async function handleImagePick(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    const remaining = MAX_PRODUCT_IMAGES - images.length;
    if (remaining <= 0) {
      setImageError(t('shop.maxPhotosReached'));
      return;
    }

    setImageError('');
    setProcessingImage(true);
    try {
      const targetProd = await ensureProductCreated();
      if (!targetProd) return;

      const nextImages = [...images];
      for (const file of files.slice(0, remaining)) {
        const blob = await resizeImageToBlob(file, 1200, 0.85);
        if (blob.size > MAX_PRODUCT_IMAGE_BYTES) {
          setImageError(t('shop.imageTooLarge'));
          continue;
        }
        const imgId = newId();
        const res = await post(`/products/${targetProd.id}/images`, { id: imgId });
        const upRes = await queueUpload(`/api/product-images/${imgId}/file`, blob);
        if (upRes?.preview_url && upRes.preview_url.startsWith('blob:') && URL.revokeObjectURL) {
          URL.revokeObjectURL(upRes.preview_url);
        }
        if (res?.image) {
          nextImages.push(res.image);
        }
      }
      setImages(nextImages);
      invalidateMoneyQueries(qc, { productId: targetProd.id });
    } catch (err) {
      setImageError(err?.code ? getApiErrorMessage(err, t) : t('shop.imageError'));
    } finally {
      setProcessingImage(false);
    }
  }

  async function handleReorder(nextIds) {
    if (!savedProduct || galleryBusy) return;
    setImageError('');
    setGalleryBusy(true);
    try {
      const res = await put(`/products/${savedProduct.id}/images/order`, { ids: nextIds });
      if (res?.product?.images) {
        setImages(res.product.images);
      }
      invalidateMoneyQueries(qc, { productId: savedProduct.id });
    } catch (err) {
      setImageError(getApiErrorMessage(err, t));
    } finally {
      setGalleryBusy(false);
    }
  }

  function moveImage(fromIdx, toIdx) {
    if (toIdx < 0 || toIdx >= images.length || fromIdx === toIdx) return;
    const next = images.slice();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    handleReorder(next.map((im) => im.id));
  }

  async function handleRemoveConfirmed() {
    if (!removeImageTarget || !savedProduct) return;
    const targetId = removeImageTarget.id;
    setGalleryBusy(true);
    setImageError('');
    try {
      await del(`/product-images/${targetId}`);
      setImages((prev) => prev.filter((im) => im.id !== targetId));
      setRemoveImageTarget(null);
      invalidateMoneyQueries(qc, { productId: savedProduct.id });
    } catch (err) {
      setRemoveImageTarget(null);
      setImageError(getApiErrorMessage(err, t));
    } finally {
      setGalleryBusy(false);
    }
  }

  const saveMut = useMutation({
    mutationFn: async (payload) => {
      if (savedProduct) {
        return put(`/products/${savedProduct.id}`, payload);
      }
      return post('/products', { id: newId(), ...payload });
    },
    onSuccess: () => {
      invalidateMoneyQueries(qc, { productId: savedProduct?.id });
      onSaved?.(product ? t('money.updated') : t('money.created'));
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  const deleteMut = useMutation({
    mutationFn: () => del(`/products/${savedProduct.id}`),
    onSuccess: () => {
      invalidateMoneyQueries(qc);
      onDeleted?.();
      onClose();
    },
    onError: (err) => {
      setConfirmDelete(false);
      setErrMsg(getApiErrorMessage(err, t));
    },
  });

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    if (!nameEn.trim() || processingImage || galleryBusy) return;
    saveMut.mutate(buildProductPayload(!isEdit));
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={product ? t('products.editProduct') : t('products.addProduct')}
        footer={
          <div className="flex items-center justify-between w-full gap-2">
            {isEdit ? (
              <Button
                variant="danger"
                onClick={() => setConfirmDelete(true)}
                disabled={saveMut.isPending || deleteMut.isPending || processingImage || galleryBusy}
              >
                <i className="fa-solid fa-trash" />
                {t('common.delete')}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onClose} disabled={saveMut.isPending}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                form="product-form"
                loading={saveMut.isPending}
                disabled={processingImage || galleryBusy}
              >
                {t('common.save')}
              </Button>
            </div>
          </div>
        }
      >
        <form id="product-form" onSubmit={handleSubmit} className="space-y-4">
          <div className="p-3 rounded-lg bg-shaolin-black border border-white/10 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-gray-200">{t('shop.photos')}</span>
              <span className="text-xs text-gray-400 tabular-nums">
                {images.length}/{MAX_PRODUCT_IMAGES}
              </span>
            </div>

            {images.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {images.map((img, idx) => (
                  <GalleryTile
                    key={img.id}
                    image={img}
                    index={idx}
                    total={images.length}
                    busy={processingImage || galleryBusy}
                    onMoveLeft={() => moveImage(idx, idx - 1)}
                    onMoveRight={() => moveImage(idx, idx + 1)}
                    onMakeMain={() => moveImage(idx, 0)}
                    onRemove={() => setRemoveImageTarget(img)}
                  />
                ))}
              </div>
            ) : (
              <p className="text-xs text-gray-400">
                {isEdit ? t('common.noData') : t('shop.newProductPhotoHint')}
              </p>
            )}

            {images.length < MAX_PRODUCT_IMAGES && (
              <div className="flex flex-wrap gap-2">
                <label className="inline-flex items-center justify-center gap-1.5 min-h-11 px-3 py-2 rounded-lg text-xs sm:text-sm bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold cursor-pointer">
                  <i className="fa-solid fa-image" />
                  <span>{t('shop.chooseImage')}</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    disabled={processingImage || galleryBusy}
                    onChange={handleImagePick}
                    className="sr-only"
                  />
                </label>
                <label className="inline-flex items-center justify-center gap-1.5 min-h-11 px-3 py-2 rounded-lg text-xs sm:text-sm bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold cursor-pointer">
                  <i className="fa-solid fa-camera" />
                  <span>{t('shop.takePhoto')}</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    disabled={processingImage || galleryBusy}
                    onChange={handleImagePick}
                    className="sr-only"
                  />
                </label>
              </div>
            )}

            {processingImage && (
              <p className="text-xs text-shaolin-gold">{t('shop.imageProcessing')}</p>
            )}
            {imageError && <p className="text-xs text-red-400">{imageError}</p>}
          </div>

          <Field label={t('products.nameEn')}>
            <Input required value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
          </Field>

          <Field label={`${t('products.nameBn')} (${t('money.optional')})`}>
            <Input value={nameBn} onChange={(e) => setNameBn(e.target.value)} />
          </Field>

          <Field label={`${t('shop.description')} (${t('money.optional')})`}>
            <Textarea
              rows={3}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('shop.descriptionPlaceholder')}
            />
          </Field>

          <label className="flex items-start justify-between gap-3 p-3 rounded-lg bg-shaolin-black border border-white/15 cursor-pointer min-h-11">
            <div className="min-w-0">
              <div className="text-sm font-medium text-white">{t('shop.inShopToggle')}</div>
              <div className="text-xs text-gray-400 mt-0.5">{t('shop.inShopHint')}</div>
            </div>
            <input
              type="checkbox"
              checked={inShop}
              onChange={(e) => setInShop(e.target.checked)}
              className="mt-0.5 w-5 h-5 accent-shaolin-gold rounded shrink-0 cursor-pointer"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <Field label={t('products.costPrice')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                step="1"
                required
                value={costPrice}
                onChange={(e) => setCostPrice(e.target.value)}
              />
            </Field>
            <Field label={t('products.sellPrice')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                step="1"
                required
                value={sellPrice}
                onChange={(e) => setSellPrice(e.target.value)}
              />
            </Field>
          </div>

          <div className={`grid ${isEdit ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
            {!isEdit && (
              <Field label={t('products.stockQty')}>
                <Input
                  type="number"
                  inputMode="numeric"
                  step="1"
                  value={stockQty}
                  onChange={(e) => setStockQty(e.target.value)}
                />
              </Field>
            )}
            <Field label={t('products.lowStockAt')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                step="1"
                value={lowStockAt}
                onChange={(e) => setLowStockAt(e.target.value)}
              />
            </Field>
          </div>

          <AlertError message={errMsg} />
        </form>
      </Modal>

      {isEdit && (
        <ConfirmDialog
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() => deleteMut.mutate()}
          title={t('products.deleteProduct')}
          message={t('products.deleteProductConfirm', { name: productName(savedProduct, lang) })}
          confirmLabel={t('common.delete')}
          cancelLabel={t('common.cancel')}
          loading={deleteMut.isPending}
        />
      )}

      <ConfirmDialog
        open={Boolean(removeImageTarget)}
        onClose={() => setRemoveImageTarget(null)}
        onConfirm={handleRemoveConfirmed}
        title={t('shop.removePhotoTitle')}
        message={t('shop.removePhotoMessage')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={galleryBusy}
      />
    </>
  );
}

function StockModal({ open, onClose, product, onSaved }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney } = useFmt();
  const qc = useQueryClient();

  const [reason, setReason] = useState('purchase');
  const [date, setDate] = useState(todayDhaka());
  const [qty, setQty] = useState('1');
  const [unitCost, setUnitCost] = useState(String(product.cost_price ?? 0));
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const [errMsg, setErrMsg] = useState('');

  const mutation = useMutation({
    mutationFn: (payload) => post(`/products/${product.id}/stock`, payload),
    onSuccess: () => {
      invalidateMoneyQueries(qc, { productId: product.id });
      onSaved?.();
      onClose();
    },
    onError: (err) => setErrMsg(getApiErrorMessage(err, t)),
  });

  const parsedQty = Math.round(Number(qty) || 0);
  const parsedCost = Math.max(0, Math.round(Number(unitCost) || 0));
  const totalOut = reason === 'purchase' && parsedQty > 0 ? parsedQty * parsedCost : 0;

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    if (reason === 'purchase' && parsedQty <= 0) {
      setErrMsg(t('money.errors.validation'));
      return;
    }
    if (reason === 'adjust' && parsedQty === 0) {
      setErrMsg(t('money.errors.validation'));
      return;
    }
    mutation.mutate({
      date,
      qty: parsedQty,
      reason,
      unit_cost: reason === 'purchase' ? parsedCost : undefined,
      method: reason === 'purchase' ? method : undefined,
      note: note.trim() || undefined,
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('products.stockModalTitle', { name: productName(product, lang) })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="stock-update-form" loading={mutation.isPending}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form id="stock-update-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <span className="block text-sm font-medium text-gray-200 mb-1.5">
            {t('products.stockReason')}
          </span>
          <div className="grid grid-cols-2 gap-2">
            {[
              { id: 'purchase', label: t('products.reasonPurchase') },
              { id: 'adjust', label: t('products.reasonAdjust') },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setReason(opt.id);
                  setErrMsg('');
                }}
                className={`min-h-11 px-3 py-2 rounded-lg text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                  reason === opt.id
                    ? 'bg-shaolin-gold/15 text-shaolin-gold border-shaolin-gold'
                    : 'bg-shaolin-black text-gray-300 border-white/15 hover:border-white/30'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <Field
          label={t('products.qty')}
          hint={reason === 'adjust' ? t('products.adjustQtyHint') : undefined}
        >
          <Input
            type="number"
            inputMode={reason === 'purchase' ? 'numeric' : 'text'}
            min={reason === 'purchase' ? 1 : undefined}
            step="1"
            required
            value={qty}
            onChange={(e) => setQty(e.target.value)}
          />
        </Field>

        {reason === 'purchase' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('products.unitCost')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                step="1"
                required
                value={unitCost}
                onChange={(e) => setUnitCost(e.target.value)}
              />
            </Field>
            <Field label={t('money.method')}>
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`paymentMethods.${m}`)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        )}

        <div className="text-xs text-gray-300 bg-white/5 border border-white/10 rounded-lg px-3 py-2">
          {reason === 'purchase'
            ? t('products.purchaseCashHint', { amount: fmtMoney(totalOut) })
            : t('products.adjustNoCashHint')}
        </div>

        <Field label={t('money.date')}>
          <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>

        <Field label={t('money.note')}>
          <Textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('money.notePlaceholder')}
          />
        </Field>

        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

function MovesModal({ open, onClose, product }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtDate, fmtMoney, fmtNum } = useFmt();

  const movesQuery = useQuery({
    queryKey: ['product-moves', String(product.id)],
    queryFn: () => get(`/products/${product.id}/moves`),
    enabled: open,
  });

  const moves = movesQuery.data?.items || [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('products.movesTitle', { name: productName(product, lang) })}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }
    >
      {movesQuery.isLoading ? (
        <QueryLoading />
      ) : movesQuery.isError ? (
        <QueryError error={movesQuery.error} onRetry={movesQuery.refetch} />
      ) : moves.length === 0 ? (
        <p className="text-sm text-gray-400 text-center py-6">{t('products.movesEmpty')}</p>
      ) : (
        <div className="divide-y divide-white/10">
          {moves.map((m) => {
            const pos = m.qty_delta > 0;
            return (
              <div key={m.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge
                      tone={
                        m.reason === 'purchase'
                          ? 'green'
                          : m.reason === 'sale'
                            ? 'gold'
                            : 'default'
                      }
                    >
                      {t(`products.moveReasons.${m.reason}`)}
                    </Badge>
                    <span className="text-xs text-gray-400">{fmtDate(m.date)}</span>
                  </div>
                  {m.note && <p className="text-xs text-gray-300 mt-1 break-words">{m.note}</p>}
                </div>
                <div className="text-right shrink-0">
                  <div
                    className={`text-sm font-bold tabular-nums ${
                      pos ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {pos ? `+${fmtNum(m.qty_delta)}` : fmtNum(m.qty_delta)}
                  </div>
                  {m.unit_cost > 0 && (
                    <div className="text-[11px] text-gray-400 tabular-nums">
                      @ {fmtMoney(m.unit_cost)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

export function NewSaleModal({ open, onClose, products, initial, onSaved, onCreated }) {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtNum } = useFmt();
  const qc = useQueryClient();

  const [cart, setCart] = useState(() =>
    (initial?.items || []).map((i) => ({
      product_id: Number(i.product_id),
      qty: Math.max(1, Number(i.qty) || 1),
      unit_price: Math.max(0, Number(i.unit_price) || 0),
      name: i.name,
    })),
  ); // [{ product_id, qty, unit_price, name? }]
  const [selectedProdId, setSelectedProdId] = useState('');
  const [buyerMode, setBuyerMode] = useState(() =>
    initial?.party_id != null ? 'party' : 'walkin',
  ); // 'walkin' | 'party'
  const [buyerSearch, setBuyerSearch] = useState('');
  const [partyId, setPartyId] = useState(() =>
    initial?.party_id != null ? String(initial.party_id) : '',
  );
  const [paidInput, setPaidInput] = useState(() =>
    initial?.party_id != null && initial?.paid != null ? String(initial.paid) : '',
  );
  const [paidEdited, setPaidEdited] = useState(
    () => initial?.party_id != null && initial?.paid != null,
  );
  const [method, setMethod] = useState('cash');
  const [date, setDate] = useState(todayDhaka());
  const [note, setNote] = useState(() => initial?.note || '');
  const [errMsg, setErrMsg] = useState('');

  const partiesQuery = useQuery({
    queryKey: ['parties', 'sale-picker', buyerSearch.trim()],
    queryFn: () => get(`/parties${qs({ q: buyerSearch.trim() })}`),
    enabled: open && buyerMode === 'party',
    placeholderData: keepPreviousData,
  });

  const parties = partiesQuery.data?.items || [];
  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products],
  );

  const total = useMemo(
    () =>
      cart.reduce(
        (sum, item) => sum + Math.max(0, item.qty) * Math.max(0, item.unit_price),
        0,
      ),
    [cart],
  );

  const effectivePaid =
    buyerMode === 'walkin'
      ? total
      : paidEdited
        ? Math.max(0, Math.round(Number(paidInput) || 0))
        : total;

  const saleMut = useMutation({
    mutationFn: (payload) => post('/sales', payload),
    onSuccess: (res, variables) => {
      invalidateMoneyQueries(qc, { partyId: buyerMode === 'party' ? partyId : undefined });
      onSaved?.(res?.sale, { method: variables.method, date: variables.date });
      onCreated?.(res?.sale);
      onClose();
    },
    onError: (err) => {
      if (err?.code === 'insufficient_stock') {
        const rawIds = Array.isArray(err.details)
          ? err.details
          : err.details?.product_ids || err.details?.ids || [];
        const names = rawIds
          .map((id) => productName(productById.get(Number(id)), lang) || `#${id}`)
          .join(', ');
        setErrMsg(
          t('money.errors.insufficient_stock', {
            items: names || '—',
          }),
        );
      } else {
        setErrMsg(getApiErrorMessage(err, t));
      }
    },
  });

  function addToCart(prodIdStr) {
    const id = Number(prodIdStr);
    const prod = productById.get(id);
    if (!prod) return;
    setCart((prev) => {
      const existing = prev.find((i) => i.product_id === id);
      if (existing) {
        return prev.map((i) => (i.product_id === id ? { ...i, qty: i.qty + 1 } : i));
      }
      return [...prev, { product_id: id, qty: 1, unit_price: prod.sell_price }];
    });
    setSelectedProdId('');
    setErrMsg('');
  }

  function updateQty(id, delta) {
    setCart((prev) =>
      prev.map((i) => (i.product_id === id ? { ...i, qty: Math.max(1, i.qty + delta) } : i)),
    );
  }

  function updatePrice(id, val) {
    const price = Math.max(0, Math.round(Number(val) || 0));
    setCart((prev) => prev.map((i) => (i.product_id === id ? { ...i, unit_price: price } : i)));
  }

  function removeItem(id) {
    setCart((prev) => prev.filter((i) => i.product_id !== id));
  }

  function handleSubmit(e) {
    e.preventDefault();
    setErrMsg('');
    if (cart.length === 0) {
      setErrMsg(t('products.cartEmpty'));
      return;
    }
    if (buyerMode === 'party' && !partyId) {
      setErrMsg(t('money.errors.validation'));
      return;
    }
    if (effectivePaid > total) {
      setErrMsg(t('money.errors.validation'));
      return;
    }

    saleMut.mutate({
      date,
      party_id: buyerMode === 'walkin' ? null : Number(partyId),
      items: cart.map((i) => ({
        product_id: i.product_id,
        qty: i.qty,
        unit_price: i.unit_price,
      })),
      paid: effectivePaid,
      method,
      note: note.trim() || undefined,
    });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('products.newSale')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saleMut.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="new-sale-form" loading={saleMut.isPending}>
            {t('products.completeSale')}
          </Button>
        </>
      }
    >
      <form id="new-sale-form" onSubmit={handleSubmit} className="space-y-4">
        {/* Product Picker */}
        <Field label={t('products.pickProduct')}>
          <Select
            value={selectedProdId}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedProdId(val);
              if (val) addToCart(val);
            }}
          >
            <option value="">{t('products.pickProduct')}...</option>
            {products.map((p) => (
              <option key={p.id} value={p.id} disabled={p.stock_qty <= 0}>
                {productName(p, lang)} — {fmtMoney(p.sell_price)} (
                {p.stock_qty > 0
                  ? t('products.inStock', { qty: fmtNum(p.stock_qty) })
                  : t('products.outOfStock')}
                )
              </option>
            ))}
          </Select>
        </Field>

        {/* Cart Items */}
        {cart.length === 0 ? (
          <div className="text-xs text-gray-400 text-center py-4 border border-dashed border-white/15 rounded-lg">
            {t('products.cartEmpty')}
          </div>
        ) : (
          <div className="space-y-2.5">
            {cart.map((item) => {
              const prod = productById.get(item.product_id);
              const sub = item.qty * item.unit_price;
              return (
                <div
                  key={item.product_id}
                  className="p-3 rounded-lg bg-shaolin-black border border-white/15 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-white truncate">
                        {productName(prod, lang) || item.name || `#${item.product_id}`}
                      </div>
                      <div className="text-[11px] text-gray-400">
                        {t('products.inStock', { qty: fmtNum(prod?.stock_qty ?? 0) })}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeItem(item.product_id)}
                      aria-label={t('common.delete')}
                      className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      <i className="fa-solid fa-xmark" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateQty(item.product_id, -1)}
                        className="min-h-11 min-w-11 rounded-lg bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-8 text-center text-sm font-semibold tabular-nums">
                        {fmtNum(item.qty)}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateQty(item.product_id, 1)}
                        className="min-h-11 min-w-11 rounded-lg bg-shaolin-dark border border-white/15 text-white hover:border-shaolin-gold cursor-pointer"
                      >
                        +
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step="1"
                        aria-label={t('products.unitPrice')}
                        value={item.unit_price}
                        onChange={(e) => updatePrice(item.product_id, e.target.value)}
                        className="w-24 text-right"
                      />
                      <span className="text-sm font-semibold text-shaolin-gold tabular-nums min-w-16 text-right">
                        {fmtMoney(sub)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Buyer Picker */}
        <div>
          <span className="block text-sm font-medium text-gray-200 mb-1.5">
            {t('products.buyer')}
          </span>
          <div className="grid grid-cols-2 gap-2 mb-2.5">
            {[
              { id: 'walkin', label: t('products.walkIn') },
              { id: 'party', label: t('khata.kinds.student') + ' / ' + t('khata.kinds.customer') },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setBuyerMode(opt.id);
                  if (opt.id === 'walkin') {
                    setPaidEdited(false);
                  }
                }}
                className={`min-h-11 px-3 py-2 rounded-lg text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                  buyerMode === opt.id
                    ? 'bg-shaolin-gold/15 text-shaolin-gold border-shaolin-gold'
                    : 'bg-shaolin-black text-gray-300 border-white/15 hover:border-white/30'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {buyerMode === 'party' && (
            <div className="space-y-2">
              <Input
                type="search"
                value={buyerSearch}
                onChange={(e) => setBuyerSearch(e.target.value)}
                placeholder={t('products.buyerSearchPlaceholder')}
              />
              <Select
                required
                value={partyId}
                onChange={(e) => setPartyId(e.target.value)}
              >
                <option value="">{t('products.buyer')}...</option>
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({t(`khata.kinds.${p.kind}`)}
                    {p.phone ? ` • ${p.phone}` : ''})
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>

        {/* Totals & Payment */}
        <div className="p-3 rounded-lg bg-white/5 border border-white/10 flex items-center justify-between">
          <span className="text-sm font-medium text-gray-300">{t('money.total')}</span>
          <span className="text-lg font-bold text-shaolin-gold tabular-nums">
            {fmtMoney(total)}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field
            label={t('products.paidNow')}
            hint={
              buyerMode === 'walkin'
                ? t('products.walkInPaidHint')
                : total > effectivePaid
                  ? t('products.dueAmount', { amount: fmtMoney(total - effectivePaid) })
                  : undefined
            }
          >
            <Input
              type="number"
              inputMode="numeric"
              min={0}
              max={total}
              step="1"
              disabled={buyerMode === 'walkin'}
              value={buyerMode === 'walkin' ? total : paidEdited ? paidInput : total}
              onChange={(e) => {
                setPaidEdited(true);
                setPaidInput(e.target.value);
              }}
            />
          </Field>

          <Field label={t('money.method')}>
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`paymentMethods.${m}`)}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label={t('money.date')}>
          <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>

        <Field label={t('money.note')}>
          <Textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('money.notePlaceholder')}
          />
        </Field>

        <AlertError message={errMsg} />
      </form>
    </Modal>
  );
}

export default function Products() {
  const t = useT();
  const { lang } = useLang();
  const { fmtMoney, fmtDate, fmtNum } = useFmt();
  const qc = useQueryClient();
  const { toast, showToast, clearToast } = useToast();

  const [tab, setTab] = useState('stock'); // 'stock' | 'sales'
  const [salesFrom, setSalesFrom] = useState(() => monthRange(currentMonthDhaka()).from);
  const [salesTo, setSalesTo] = useState(() => monthRange(currentMonthDhaka()).to);

  const [productModal, setProductModal] = useState(null); // null | { product?: Product }
  const [stockModalProduct, setStockModalProduct] = useState(null);
  const [movesModalProduct, setMovesModalProduct] = useState(null);
  const [newSaleOpen, setNewSaleOpen] = useState(false);
  const [saleToDelete, setSaleToDelete] = useState(null);

  const productsQuery = useQuery({
    queryKey: ['products'],
    queryFn: () => get('/products?active=1'),
  });

  const salesQuery = useQuery({
    queryKey: ['sales', salesFrom, salesTo],
    queryFn: () => get(`/sales${qs({ from: salesFrom, to: salesTo })}`),
    enabled: tab === 'sales',
    placeholderData: keepPreviousData,
  });

  const deleteSaleMut = useMutation({
    mutationFn: (id) => del(`/sales/${id}`),
    onSuccess: () => {
      invalidateMoneyQueries(qc);
      setSaleToDelete(null);
      showToast(t('money.deleted'));
    },
    onError: (err) => {
      setSaleToDelete(null);
      showToast(getApiErrorMessage(err, t), 'error');
    },
  });

  const products = productsQuery.data?.items || [];
  const sales = salesQuery.data?.items || [];

  return (
    <div>
      <Toast toast={toast} onDismiss={clearToast} />

      <PageHeader
        title={t('products.title')}
        subtitle={t('products.subtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setProductModal({})}>
              <i className="fa-solid fa-plus" />
              {t('products.addProduct')}
            </Button>
            <Button onClick={() => setNewSaleOpen(true)} disabled={products.length === 0}>
              <i className="fa-solid fa-cart-plus" />
              {t('products.newSale')}
            </Button>
          </div>
        }
      />

      {/* Tabs */}
      <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-shaolin-dark border border-white/10 mb-5 max-w-sm">
        {[
          { id: 'stock', label: t('products.tabStock') },
          { id: 'sales', label: t('products.tabSales') },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`min-h-11 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
              tab === item.id
                ? 'bg-shaolin-gold text-shaolin-black font-semibold'
                : 'text-gray-300 hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'stock' ? (
        productsQuery.isLoading ? (
          <QueryLoading />
        ) : productsQuery.isError ? (
          <QueryError error={productsQuery.error} onRetry={productsQuery.refetch} />
        ) : products.length === 0 ? (
          <EmptyState
            icon="fa-solid fa-box-open"
            title={t('products.stockEmptyTitle')}
            description={t('products.stockEmptyDesc')}
            action={
              <Button onClick={() => setProductModal({})}>
                <i className="fa-solid fa-plus" />
                {t('products.addProduct')}
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {products.map((p) => {
              const primaryName = productName(p, lang);
              const altName = lang === 'bn' && p.name_bn ? p.name_en : p.name_bn;
              return (
                <Card key={p.id} className="flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-3 min-w-0">
                        <ProductThumb product={p} name={primaryName} />
                        <div className="min-w-0">
                          <h3 className="text-base font-bold text-white truncate">{primaryName}</h3>
                          {altName && (
                            <div className="text-xs text-gray-400 truncate">{altName}</div>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        {p.in_shop && <Badge tone="gold">{t('shop.inShopBadge')}</Badge>}
                        {p.low_stock && <Badge tone="red">{t('products.lowStock')}</Badge>}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-white/10 text-xs">
                      <div>
                        <div className="text-gray-400">{t('products.sellPrice')}</div>
                        <div className="text-sm font-bold text-shaolin-gold tabular-nums mt-0.5">
                          {fmtMoney(p.sell_price)}
                        </div>
                      </div>
                      <div>
                        <div className="text-gray-400">{t('products.costPrice')}</div>
                        <div className="text-sm font-semibold text-gray-200 tabular-nums mt-0.5">
                          {fmtMoney(p.cost_price)}
                        </div>
                      </div>
                      <div>
                        <div className="text-gray-400">{t('products.stockQty')}</div>
                        <div
                          className={`text-sm font-bold tabular-nums mt-0.5 ${
                            p.low_stock ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          {fmtNum(p.stock_qty)}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => setStockModalProduct(p)}
                      className="flex-1 text-xs px-2.5"
                    >
                      <i className="fa-solid fa-boxes-stacked" />
                      {t('products.stockInBtn')}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => setMovesModalProduct(p)}
                      className="text-xs px-3"
                      aria-label={t('products.historyBtn')}
                    >
                      <i className="fa-solid fa-clock-rotate-left" />
                      <span className="hidden sm:inline">{t('products.historyBtn')}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => setProductModal({ product: p })}
                      className="text-xs px-3 border border-white/10"
                      aria-label={t('common.edit')}
                    >
                      <i className="fa-solid fa-pen" />
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-4">
          {/* Date Range Filter */}
          <div className="grid grid-cols-2 sm:flex sm:items-end gap-3">
            <Field label={t('money.from')} className="sm:w-44">
              <Input
                type="date"
                value={salesFrom}
                onChange={(e) => setSalesFrom(e.target.value)}
              />
            </Field>
            <Field label={t('money.to')} className="sm:w-44">
              <Input
                type="date"
                value={salesTo}
                onChange={(e) => setSalesTo(e.target.value)}
              />
            </Field>
            {(salesFrom || salesTo) && (
              <Button
                variant="secondary"
                onClick={() => {
                  setSalesFrom('');
                  setSalesTo('');
                }}
                className="col-span-2 sm:col-span-1"
              >
                {t('money.clear')}
              </Button>
            )}
          </div>

          {salesQuery.isLoading ? (
            <QueryLoading />
          ) : salesQuery.isError ? (
            <QueryError error={salesQuery.error} onRetry={salesQuery.refetch} />
          ) : sales.length === 0 ? (
            <EmptyState
              icon="fa-solid fa-receipt"
              title={t('products.salesEmptyTitle')}
              description={t('products.salesEmptyDesc')}
              action={
                <Button onClick={() => setNewSaleOpen(true)} disabled={products.length === 0}>
                  <i className="fa-solid fa-cart-plus" />
                  {t('products.newSale')}
                </Button>
              }
            />
          ) : (
            <>
              {/* Mobile Card List */}
              <div className="space-y-3 md:hidden">
                {sales.map((sale) => {
                  const due = Math.max(0, Number(sale.total) - Number(sale.paid));
                  return (
                    <Card key={sale.id} className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-white truncate">
                            {sale.party_name || t('products.walkIn')}
                          </div>
                          <div className="text-xs text-gray-400">{fmtDate(sale.date)}</div>
                        </div>
                        <Button
                          variant="ghost"
                          onClick={() => setSaleToDelete(sale)}
                          aria-label={t('products.deleteSale')}
                          className="text-red-400 hover:text-red-300 px-2.5"
                        >
                          <i className="fa-solid fa-trash" />
                        </Button>
                      </div>

                      <div className="text-xs text-gray-300 space-y-1">
                        {(sale.items || []).map((it, idx) => (
                          <div key={idx} className="flex justify-between gap-2">
                            <span className="truncate">
                              {productName(it, lang)} × {fmtNum(it.qty)}
                            </span>
                            <span className="tabular-nums text-gray-400 shrink-0">
                              {fmtMoney(it.qty * it.unit_price)}
                            </span>
                          </div>
                        ))}
                      </div>

                      {sale.note && <p className="text-xs text-gray-400">{sale.note}</p>}

                      <div className="pt-2 border-t border-white/10 grid grid-cols-3 gap-2 text-xs tabular-nums">
                        <div>
                          <div className="text-gray-400">{t('money.total')}</div>
                          <div className="font-bold text-white">{fmtMoney(sale.total)}</div>
                        </div>
                        <div>
                          <div className="text-gray-400">{t('products.paidLabel')}</div>
                          <div className="font-bold text-emerald-400">{fmtMoney(sale.paid)}</div>
                        </div>
                        <div>
                          <div className="text-gray-400">{t('products.dueLabel')}</div>
                          <div className={`font-bold ${due > 0 ? 'text-red-400' : 'text-gray-400'}`}>
                            {fmtMoney(due)}
                          </div>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block rounded-xl border border-shaolin-gold/15 bg-shaolin-dark overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-white/5 text-xs uppercase text-gray-400 border-b border-white/10">
                    <tr>
                      <th className="px-4 py-3">{t('money.date')}</th>
                      <th className="px-4 py-3">{t('products.buyer')}</th>
                      <th className="px-4 py-3">{t('products.itemsLabel')}</th>
                      <th className="px-4 py-3 text-right">{t('money.total')}</th>
                      <th className="px-4 py-3 text-right">{t('products.paidLabel')}</th>
                      <th className="px-4 py-3 text-right">{t('products.dueLabel')}</th>
                      <th className="px-4 py-3 text-right">{t('money.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {sales.map((sale) => {
                      const due = Math.max(0, Number(sale.total) - Number(sale.paid));
                      return (
                        <tr key={sale.id} className="hover:bg-white/5">
                          <td className="px-4 py-3 whitespace-nowrap text-gray-300">
                            {fmtDate(sale.date)}
                          </td>
                          <td className="px-4 py-3 font-medium text-white">
                            {sale.party_name || t('products.walkIn')}
                          </td>
                          <td className="px-4 py-3 text-xs text-gray-300">
                            {(sale.items || [])
                              .map((it) => `${productName(it, lang)} × ${fmtNum(it.qty)}`)
                              .join(', ')}
                            {sale.note && (
                              <div className="text-gray-500 mt-0.5">{sale.note}</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums text-white">
                            {fmtMoney(sale.total)}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums text-emerald-400">
                            {fmtMoney(sale.paid)}
                          </td>
                          <td
                            className={`px-4 py-3 text-right font-semibold tabular-nums ${
                              due > 0 ? 'text-red-400' : 'text-gray-400'
                            }`}
                          >
                            {fmtMoney(due)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Button
                              variant="ghost"
                              onClick={() => setSaleToDelete(sale)}
                              aria-label={t('products.deleteSale')}
                              className="text-red-400 hover:text-red-300 px-2.5"
                            >
                              <i className="fa-solid fa-trash" />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Modals */}
      {productModal && (
        <ProductFormModal
          key={productModal.product ? `prod-${productModal.product.id}` : 'prod-new'}
          open={Boolean(productModal)}
          onClose={() => setProductModal(null)}
          product={productModal.product}
          onSaved={(msg) => showToast(msg)}
          onDeleted={() => showToast(t('money.deleted'))}
        />
      )}

      {stockModalProduct && (
        <StockModal
          key={`stock-${stockModalProduct.id}`}
          open={Boolean(stockModalProduct)}
          onClose={() => setStockModalProduct(null)}
          product={stockModalProduct}
          onSaved={() => showToast(t('money.updated'))}
        />
      )}

      {movesModalProduct && (
        <MovesModal
          key={`moves-${movesModalProduct.id}`}
          open={Boolean(movesModalProduct)}
          onClose={() => setMovesModalProduct(null)}
          product={movesModalProduct}
        />
      )}

      {newSaleOpen && (
        <NewSaleModal
          key="new-sale"
          open={newSaleOpen}
          onClose={() => setNewSaleOpen(false)}
          products={products}
          onCreated={() => {
            showToast(t('products.saleCreated'));
            setTab('sales');
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(saleToDelete)}
        onClose={() => setSaleToDelete(null)}
        onConfirm={() => saleToDelete && deleteSaleMut.mutate(saleToDelete.id)}
        title={t('products.deleteSale')}
        message={t('products.deleteSaleConfirm')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        loading={deleteSaleMut.isPending}
      />
    </div>
  );
}
