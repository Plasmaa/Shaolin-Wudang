/**
 * Resize an image File client-side so its longest side is at most maxSide px,
 * encoding to WebP (with JPEG fallback if WebP encoding is unavailable).
 */
export async function resizeImageToBlob(file, maxSide = 400, quality = 0.85) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('invalid_image'));
      el.src = url;
    });

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) throw new Error('invalid_image');

    const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas_unavailable');
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const toBlob = (type, quality) =>
      new Promise((resolve) => canvas.toBlob(resolve, type, quality));

    let blob = await toBlob('image/webp', quality);
    if (!blob || blob.type !== 'image/webp') {
      blob = await toBlob('image/jpeg', quality);
    }
    if (!blob) throw new Error('encode_failed');

    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}
