/**
 * Format a numeric transaction ID into a compact, deterministic receipt number.
 */
export function formatReceiptNo(txnId) {
  if (txnId === null || txnId === undefined || txnId === '') return 'R-0';
  try {
    return `R-${BigInt(txnId).toString(36).toUpperCase()}`;
  } catch {
    return `R-${Number(txnId || 0).toString(36).toUpperCase()}`;
  }
}

function compareByDateAndId(a, b) {
  const cmp = String(a.date ?? '').localeCompare(String(b.date ?? ''));
  if (cmp !== 0) return cmp;
  return Number(a.id) - Number(b.id);
}

function isCreditTxn(txn) {
  if (txn.effect) return txn.effect === 'credit';
  return txn.direction === 'in';
}

function allocatePaidAmounts(sortedCharges, credit) {
  const allocated = new Map();
  let remaining = Math.max(0, Number(credit) || 0);

  for (const ch of sortedCharges) {
    const amt = Math.max(0, Number(ch.amount) || 0);
    const paid = amt === 0 ? 0 : Math.min(amt, remaining);
    remaining -= paid;
    const status = amt === 0 || paid >= amt ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
    allocated.set(ch.id, { paid, status });
  }

  return allocated;
}

/**
 * Determine which tuition months (and other charge amounts) a given transaction covered
 * using deterministic FIFO allocation over non-waived charges ordered by (date, id).
 */
export function receiptCoverage(entries, txnId) {
  const list = Array.isArray(entries) ? entries : [];
  const targetId = Number(txnId);

  const charges = list
    .filter((e) => e && e.type === 'charge' && !e.waived)
    .slice()
    .sort(compareByDateAndId);

  const txns = list
    .filter((e) => e && e.type === 'txn')
    .slice()
    .sort(compareByDateAndId);

  const totalCharges = charges.reduce((sum, ch) => sum + Math.max(0, Number(ch.amount) || 0), 0);
  const targetIdx = txns.findIndex((t) => Number(t.id) === targetId);

  if (targetIdx === -1) {
    const totalCredit = txns.reduce(
      (sum, t) => sum + (isCreditTxn(t) ? Number(t.amount) || 0 : -(Number(t.amount) || 0)),
      0,
    );
    return { months: [], other_amount: 0, balanceAfter: totalCharges - totalCredit };
  }

  let creditBefore = 0;
  for (let i = 0; i < targetIdx; i += 1) {
    const t = txns[i];
    const amt = Number(t.amount) || 0;
    creditBefore += isCreditTxn(t) ? amt : -amt;
  }

  const targetTxn = txns[targetIdx];
  const targetAmt = Number(targetTxn.amount) || 0;
  const creditAfter = creditBefore + (isCreditTxn(targetTxn) ? targetAmt : -targetAmt);

  const beforeMap = allocatePaidAmounts(charges, creditBefore);
  const afterMap = allocatePaidAmounts(charges, creditAfter);

  const months = [];
  let otherAmount = 0;

  for (const ch of charges) {
    const beforePaid = beforeMap.get(ch.id)?.paid ?? 0;
    const afterInfo = afterMap.get(ch.id);
    const afterPaid = afterInfo?.paid ?? 0;
    const delta = afterPaid - beforePaid;
    if (delta <= 0) continue;

    if (ch.category === 'tuition' && ch.month) {
      months.push({
        month: ch.month,
        amount_applied: delta,
        status: afterInfo.status,
      });
    } else {
      otherAmount += delta;
    }
  }

  // Balance as of this payment (statement running_balance), so a receipt reopened later doesn't
  // count tuition months generated after it. Falls back to the FIFO pool for bare entry lists.
  const running = Number(targetTxn.running_balance);
  return {
    months,
    other_amount: otherAmount,
    balanceAfter: Number.isFinite(running) ? running : totalCharges - creditAfter,
  };
}
