// Inlined (data URL) so the receipt always has the logo, even offline or if the asset fetch fails.
import logoUrl from '../../assets/logo-round.webp?inline';
import { formatReceiptNo } from './receiptMonths.js';

const CANVAS_WIDTH = 1080;
const PAD = 64;
const CONTENT_WIDTH = CANVAS_WIDTH - PAD * 2;
const GOLD = '#d4af37';
const DARK_GOLD = '#9a7b16';
const TEXT_DARK = '#111827';
const TEXT_BODY = '#374151';
const TEXT_MUTED = '#6b7280';
const BORDER_LIGHT = '#e5e7eb';
const GREEN = '#15803d';
const RED = '#b91c1c';

function resolveFontFamily() {
  if (typeof window !== 'undefined' && typeof document !== 'undefined' && window.getComputedStyle) {
    const bodyFamily = window.getComputedStyle(document.body).fontFamily;
    if (bodyFamily) {
      return bodyFamily.includes('Noto Sans Bengali')
        ? bodyFamily
        : `'Noto Sans Bengali', ${bodyFamily}`;
    }
  }
  return "'Noto Sans Bengali', 'Inter', sans-serif";
}

function setFont(ctx, weight, size, family) {
  ctx.font = `${weight} ${size}px ${family}`;
}

function wrapText(ctx, text, maxWidth) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];

  const lines = [];
  for (const paragraph of raw.split(/\r?\n/)) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      if (lines.length > 0) lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
      }
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        let chunk = '';
        for (const ch of word) {
          const next = chunk + ch;
          if (ctx.measureText(next).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk = next;
          }
        }
        current = chunk;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawLines(ctx, lines, x, startY, lineHeight) {
  let y = startY;
  for (const line of lines) {
    if (line) ctx.fillText(line, x, y);
    y += lineHeight;
  }
  return y;
}

/**
 * Render a 1080px-wide PNG tuition payment receipt using the HTML5 Canvas API.
 * Awaits document.fonts.ready so Bangla glyphs render cleanly offline and online.
 */
export async function drawReceipt(data, { lang = 'en', t, fmt }) {
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    await document.fonts.ready;
  }

  const fontFamily = resolveFontFamily();
  const logoImg = await loadImage(logoUrl);

  const { txn = {}, student = null, party = null, coverage = {}, settings = {} } = data || {};
  const schoolName = settings.school_name || 'Shaolin & Wudang Kung-Fu School';
  const schoolAddress = (settings.school_address || '').trim();
  const schoolPhone = (settings.school_phone || '').trim();

  const receiptNo = formatReceiptNo(txn.id);
  const dateText = fmt?.fmtDate ? fmt.fmtDate(txn.date) : String(txn.date || '');
  const studentName = student?.name || party?.name || '—';
  const studentSn = student?.sn != null ? `#${fmt?.fmtNum ? fmt.fmtNum(student.sn) : student.sn}` : '';
  const guardianName = (student?.guardian_name || '').trim();

  const months = Array.isArray(coverage.months) ? coverage.months : [];
  const otherAmount = Number(coverage.other_amount || 0);
  const balanceAfter = Number(coverage.balanceAfter ?? 0);

  const amountText = fmt?.fmtMoney ? fmt.fmtMoney(txn.amount) : `৳${txn.amount ?? 0}`;
  const methodKey = `paymentMethods.${txn.method || 'cash'}`;
  const methodTranslated = t(methodKey);
  const methodText = methodTranslated === methodKey ? String(txn.method || 'cash') : methodTranslated;
  const balanceText =
    balanceAfter > 0
      ? fmt?.fmtMoney
        ? fmt.fmtMoney(balanceAfter)
        : `৳${balanceAfter}`
      : balanceAfter < 0
        ? t('receipt.advance', {
            amount: fmt?.fmtMoney ? fmt.fmtMoney(-balanceAfter) : `৳${-balanceAfter}`,
          })
        : t('receipt.noDues');

  // --- Measurement pass ---
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  mctx.textBaseline = 'top';

  const logoSize = 128;
  const headerTextX = PAD + logoSize + 28;
  const headerMaxW = CANVAS_WIDTH - PAD - headerTextX;

  setFont(mctx, '700', 40, fontFamily);
  const schoolNameLines = wrapText(mctx, schoolName, headerMaxW);
  setFont(mctx, '400', 26, fontFamily);
  const schoolAddrLines = schoolAddress ? wrapText(mctx, schoolAddress, headerMaxW) : [];
  const schoolPhoneLines = schoolPhone ? wrapText(mctx, schoolPhone, headerMaxW) : [];

  const headerTextHeight =
    schoolNameLines.length * 50 +
    (schoolAddrLines.length ? 8 + schoolAddrLines.length * 36 : 0) +
    (schoolPhoneLines.length ? 6 + schoolPhoneLines.length * 36 : 0);
  const headerHeight = Math.max(logoSize, headerTextHeight);

  // Title + meta row
  const titleRowHeight = 84;

  // Student block
  const cardPadX = 32;
  const cardPadY = 26;
  const cardTextW = CONTENT_WIDTH - cardPadX * 2 - 8;

  setFont(mctx, '700', 36, fontFamily);
  const studentNameLines = wrapText(mctx, studentName, cardTextW);

  const snLineText = studentSn ? `${t('receipt.sn')}: ${studentSn}` : '';
  const guardianLineText = guardianName ? `${t('receipt.guardian')}: ${guardianName}` : '';
  setFont(mctx, '400', 28, fontFamily);
  const snLines = snLineText ? wrapText(mctx, snLineText, cardTextW) : [];
  const guardianLines = guardianLineText ? wrapText(mctx, guardianLineText, cardTextW) : [];

  const studentCardHeight =
    cardPadY * 2 +
    36 + // "Student" label
    studentNameLines.length * 46 +
    (snLines.length ? 10 + snLines.length * 38 : 0) +
    (guardianLines.length ? 6 + guardianLines.length * 38 : 0);

  // Coverage / Note section
  const coverageRows = [];
  if (months.length > 0) {
    for (const m of months) {
      const mLabel = fmt?.fmtMonth ? fmt.fmtMonth(m.month) : m.month;
      const suffix = m.status === 'partial' ? ` (${t('receipt.partialTag')})` : '';
      const leftText = `${mLabel}${suffix}`;
      const rightText = fmt?.fmtMoney ? fmt.fmtMoney(m.amount_applied) : `৳${m.amount_applied}`;
      setFont(mctx, '600', 30, fontFamily);
      const amtW = mctx.measureText(rightText).width;
      const leftLines = wrapText(mctx, leftText, CONTENT_WIDTH - amtW - 44);
      coverageRows.push({ leftLines, rightText });
    }
    if (otherAmount > 0) {
      const rightText = fmt?.fmtMoney ? fmt.fmtMoney(otherAmount) : `৳${otherAmount}`;
      setFont(mctx, '600', 30, fontFamily);
      const amtW = mctx.measureText(rightText).width;
      const leftLines = wrapText(mctx, t('receipt.otherCharges'), CONTENT_WIDTH - amtW - 44);
      coverageRows.push({ leftLines, rightText });
    }
  } else {
    const fallbackText = (txn.note || '').trim() || t('receipt.generalPayment');
    setFont(mctx, '500', 30, fontFamily);
    const noteLines = wrapText(mctx, fallbackText, CONTENT_WIDTH - 24);
    coverageRows.push({ leftLines: noteLines, rightText: '' });
  }

  let coverageBlockHeight = 42; // Section heading
  for (const row of coverageRows) {
    coverageBlockHeight += Math.max(1, row.leftLines.length) * 42 + 12;
  }

  // Summary + PAID stamp section
  const summaryLeftW = CONTENT_WIDTH - 270;
  setFont(mctx, '400', 28, fontFamily);
  const methodLines = wrapText(mctx, `${t('receipt.method')}: ${methodText}`, summaryLeftW);
  setFont(mctx, '600', 28, fontFamily);
  const balanceLines = wrapText(mctx, `${t('receipt.balanceAfter')}: ${balanceText}`, summaryLeftW);

  const summaryHeight = Math.max(
    180,
    38 + // "Amount received" label
      84 + // Big amount
      12 +
      methodLines.length * 38 +
      8 +
      balanceLines.length * 38,
  );

  // Footer
  const footerHeight = 96;

  // Total height accumulation
  let y = 16; // top gold bar
  y += 44; // top padding
  const headerY = y;
  y += headerHeight + 32;
  const headerDividerY = y;
  y += 32;
  const titleY = y;
  y += titleRowHeight + 24;
  const studentCardY = y;
  y += studentCardHeight + 36;
  const coverageY = y;
  y += coverageBlockHeight + 28;
  const midDividerY = y;
  y += 34;
  const summaryY = y;
  y += summaryHeight + 36;
  const footerDividerY = y;
  y += footerHeight;
  const totalHeight = y + 12; // bottom gold bar

  // --- Draw pass ---
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = totalHeight;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'top';

  // White background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, CANVAS_WIDTH, totalHeight);

  // Top gold accent bar
  ctx.fillStyle = GOLD;
  ctx.fillRect(0, 0, CANVAS_WIDTH, 16);

  // Logo (circular)
  if (logoImg) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(PAD + logoSize / 2, headerY + logoSize / 2, logoSize / 2, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(logoImg, PAD, headerY, logoSize, logoSize);
    ctx.restore();

    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(PAD + logoSize / 2, headerY + logoSize / 2, logoSize / 2 - 1.5, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    ctx.fillStyle = '#faf7ee';
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(PAD + logoSize / 2, headerY + logoSize / 2, logoSize / 2 - 1.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // School name, address, phone
  let hy = headerY + Math.max(0, (headerHeight - headerTextHeight) / 2);
  ctx.fillStyle = TEXT_DARK;
  setFont(ctx, '700', 40, fontFamily);
  hy = drawLines(ctx, schoolNameLines, headerTextX, hy, 50);

  if (schoolAddrLines.length) {
    hy += 8;
    ctx.fillStyle = TEXT_BODY;
    setFont(ctx, '400', 26, fontFamily);
    hy = drawLines(ctx, schoolAddrLines, headerTextX, hy, 36);
  }
  if (schoolPhoneLines.length) {
    hy += 6;
    ctx.fillStyle = TEXT_BODY;
    setFont(ctx, '400', 26, fontFamily);
    drawLines(ctx, schoolPhoneLines, headerTextX, hy, 36);
  }

  // Gold divider under header
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(PAD, headerDividerY);
  ctx.lineTo(CANVAS_WIDTH - PAD, headerDividerY);
  ctx.stroke();

  // Title & Receipt No / Date
  ctx.fillStyle = TEXT_DARK;
  setFont(ctx, '700', 38, fontFamily);
  ctx.fillText(t('receipt.title'), PAD, titleY);

  ctx.fillStyle = GOLD;
  ctx.fillRect(PAD, titleY + 50, 96, 5);

  ctx.save();
  ctx.textAlign = 'right';
  ctx.fillStyle = TEXT_DARK;
  setFont(ctx, '700', 28, fontFamily);
  ctx.fillText(`${t('receipt.receiptNo')}: ${receiptNo}`, CANVAS_WIDTH - PAD, titleY + 2);

  ctx.fillStyle = TEXT_MUTED;
  setFont(ctx, '400', 26, fontFamily);
  ctx.fillText(`${t('receipt.date')}: ${dateText}`, CANVAS_WIDTH - PAD, titleY + 42);
  ctx.restore();

  // Student info box
  roundRectPath(ctx, PAD, studentCardY, CONTENT_WIDTH, studentCardHeight, 16);
  ctx.fillStyle = '#faf7ee';
  ctx.fill();
  ctx.strokeStyle = '#e7dcc0';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Left gold stripe on student box
  ctx.save();
  roundRectPath(ctx, PAD, studentCardY, CONTENT_WIDTH, studentCardHeight, 16);
  ctx.clip();
  ctx.fillStyle = GOLD;
  ctx.fillRect(PAD, studentCardY, 8, studentCardHeight);
  ctx.restore();

  let sy = studentCardY + cardPadY;
  ctx.fillStyle = DARK_GOLD;
  setFont(ctx, '600', 24, fontFamily);
  ctx.fillText(lang === 'en' ? t('receipt.student').toUpperCase() : t('receipt.student'), PAD + cardPadX + 4, sy);
  sy += 36;

  ctx.fillStyle = TEXT_DARK;
  setFont(ctx, '700', 36, fontFamily);
  sy = drawLines(ctx, studentNameLines, PAD + cardPadX + 4, sy, 46);

  if (snLines.length) {
    sy += 10;
    ctx.fillStyle = TEXT_BODY;
    setFont(ctx, '400', 28, fontFamily);
    sy = drawLines(ctx, snLines, PAD + cardPadX + 4, sy, 38);
  }
  if (guardianLines.length) {
    sy += 6;
    ctx.fillStyle = TEXT_BODY;
    setFont(ctx, '400', 28, fontFamily);
    drawLines(ctx, guardianLines, PAD + cardPadX + 4, sy, 38);
  }

  // Coverage / Payment for
  let cy = coverageY;
  ctx.fillStyle = TEXT_MUTED;
  setFont(ctx, '600', 26, fontFamily);
  ctx.fillText(t('receipt.forLabel'), PAD, cy);
  cy += 42;

  for (const row of coverageRows) {
    // Gold bullet
    ctx.fillStyle = GOLD;
    ctx.beginPath();
    ctx.arc(PAD + 8, cy + 16, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = TEXT_DARK;
    setFont(ctx, row.rightText ? '600' : '500', 30, fontFamily);
    drawLines(ctx, row.leftLines, PAD + 26, cy, 42);

    if (row.rightText) {
      ctx.save();
      ctx.textAlign = 'right';
      ctx.fillStyle = TEXT_DARK;
      setFont(ctx, '600', 30, fontFamily);
      ctx.fillText(row.rightText, CANVAS_WIDTH - PAD, cy);
      ctx.restore();
    }

    cy += Math.max(1, row.leftLines.length) * 42 + 12;
  }

  // Mid divider
  ctx.strokeStyle = BORDER_LIGHT;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, midDividerY);
  ctx.lineTo(CANVAS_WIDTH - PAD, midDividerY);
  ctx.stroke();

  // Amount + Method + Balance
  let ay = summaryY;
  ctx.fillStyle = TEXT_MUTED;
  setFont(ctx, '600', 26, fontFamily);
  ctx.fillText(t('receipt.amountPaid'), PAD, ay);
  ay += 38;

  ctx.fillStyle = TEXT_DARK;
  setFont(ctx, '700', 70, fontFamily);
  ctx.fillText(amountText, PAD, ay);
  ay += 96;

  ctx.fillStyle = TEXT_BODY;
  setFont(ctx, '400', 28, fontFamily);
  ay = drawLines(ctx, methodLines, PAD, ay, 38);

  ay += 8;
  ctx.fillStyle = balanceAfter > 0 ? RED : GREEN;
  setFont(ctx, '600', 28, fontFamily);
  drawLines(ctx, balanceLines, PAD, ay, 38);

  // Green PAID stamp on the right
  const stampLabel = t('receipt.paidStamp');
  setFont(ctx, '700', 36, fontFamily);
  const stampTextW = mctx.measureText(stampLabel).width;
  const stampW = Math.max(190, stampTextW + 56);
  const stampH = 82;
  const stampCenterX = CANVAS_WIDTH - PAD - stampW / 2 - 12;
  const stampCenterY = summaryY + summaryHeight / 2;

  ctx.save();
  ctx.translate(stampCenterX, stampCenterY);
  ctx.rotate((-11 * Math.PI) / 180);

  roundRectPath(ctx, -stampW / 2, -stampH / 2, stampW, stampH, 14);
  ctx.fillStyle = 'rgba(21, 128, 61, 0.08)';
  ctx.fill();
  ctx.strokeStyle = GREEN;
  ctx.lineWidth = 5;
  ctx.stroke();

  roundRectPath(ctx, -stampW / 2 + 7, -stampH / 2 + 7, stampW - 14, stampH - 14, 9);
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = GREEN;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  setFont(ctx, '700', 36, fontFamily);
  ctx.fillText(stampLabel, 0, 2);
  ctx.restore();

  // Footer
  ctx.strokeStyle = BORDER_LIGHT;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, footerDividerY);
  ctx.lineTo(CANVAS_WIDTH - PAD, footerDividerY);
  ctx.stroke();

  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = TEXT_BODY;
  setFont(ctx, '600', 30, fontFamily);
  ctx.fillText(t('receipt.thankYou'), CANVAS_WIDTH / 2, footerDividerY + 30);
  ctx.restore();

  // Bottom gold bar
  ctx.fillStyle = GOLD;
  ctx.fillRect(0, totalHeight - 12, CANVAS_WIDTH, 12);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode receipt PNG'));
      },
      'image/png',
    );
  });
}
