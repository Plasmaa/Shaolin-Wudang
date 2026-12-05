import { newId } from '../../shared/ids';

export type TrashPayload = {
  rows: Record<string, Record<string, unknown>[]>;
  effects?: {
    stock?: { product_id: number; delta: number }[];
  };
};

type TrashRow = {
  id: number;
  kind: string;
  label: string;
  payload: string;
  deleted_at: string;
  restored_at: string | null;
};

export type RestoreResult =
  | { ok: true }
  | {
      ok: false;
      status: 404 | 409;
      error: 'not_found' | 'already_restored' | 'restore_conflict';
      details?: { message: string };
    };

const TABLE_RESTORE_ORDER = [
  'student',
  'party',
  'belt',
  'category',
  'product',
  'shop_order',
  'sale',
  'product_image',
  'student_document',
  'belt_promotion',
  'fee_pause',
  'charge',
  'txn',
  'sale_item',
  'stock_move',
  'attendance',
  'shop_order_item',
] as const;

const KNOWN_TABLE_SET = new Set<string>(TABLE_RESTORE_ORDER);
const IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function quoteIdent(name: string): string {
  if (!IDENTIFIER_RE.test(name)) {
    throw new Error(`Invalid SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

function isConstraintError(message: string): boolean {
  const upper = message.toUpperCase();
  return (
    upper.includes('UNIQUE') ||
    upper.includes('FOREIGN KEY') ||
    upper.includes('CHECK') ||
    upper.includes('SQLITE_CONSTRAINT')
  );
}

function sanitizeConstraintMessage(raw: string): string {
  return raw
    .replace(/^D1_ERROR:\s*/i, '')
    .replace(/:\s*SQLITE_CONSTRAINT.*$/i, '')
    .trim();
}

/** Format an integer taka amount with US comma separators for trash labels. */
export function fmtTrashAmount(amount: number): string {
  return Number(amount).toLocaleString('en-US');
}

/** Build a prepared statement that records deleted rows in the trash table. */
export function trashStatement(
  db: D1Database,
  entry: { kind: string; label: string; payload: TrashPayload },
): D1PreparedStatement {
  return db
    .prepare('INSERT INTO trash (id, kind, label, payload) VALUES (?, ?, ?, ?)')
    .bind(newId(), entry.kind, entry.label, JSON.stringify(entry.payload));
}

/** Build a clean TrashPayload keeping only tables with at least one row. */
export function buildTrashPayload(
  rowsByTable: Record<string, Record<string, unknown>[]>,
  effects?: TrashPayload['effects'],
): TrashPayload {
  const rows: Record<string, Record<string, unknown>[]> = {};
  for (const [tbl, list] of Object.entries(rowsByTable)) {
    if (Array.isArray(list) && list.length > 0) {
      rows[tbl] = list;
    }
  }
  const hasStock = Boolean(effects?.stock && effects.stock.length > 0);
  return hasStock ? { rows, effects: { stock: effects!.stock } } : { rows };
}

/** Restore a trash entry atomically in parent-first order, applying any stock effects. */
export async function restoreTrash(db: D1Database, id: number): Promise<RestoreResult> {
  const entry = await db
    .prepare('SELECT id, kind, label, payload, deleted_at, restored_at FROM trash WHERE id = ?')
    .bind(id)
    .first<TrashRow>();

  if (!entry) {
    return { ok: false, status: 404, error: 'not_found' };
  }
  if (entry.restored_at !== null) {
    return { ok: false, status: 409, error: 'already_restored' };
  }

  let parsed: TrashPayload;
  try {
    parsed = JSON.parse(entry.payload) as TrashPayload;
  } catch {
    return {
      ok: false,
      status: 409,
      error: 'restore_conflict',
      details: { message: 'Corrupted trash payload' },
    };
  }

  const rowsMap = parsed?.rows ?? {};
  const extraTables = Object.keys(rowsMap)
    .filter((t) => !KNOWN_TABLE_SET.has(t))
    .sort();
  const orderedTables = [...TABLE_RESTORE_ORDER, ...extraTables];

  const stmts: D1PreparedStatement[] = [];

  for (const table of orderedTables) {
    const tableRows = rowsMap[table];
    if (!Array.isArray(tableRows) || tableRows.length === 0) continue;

    const quotedTable = quoteIdent(table);
    for (const row of tableRows) {
      if (!row || typeof row !== 'object') continue;
      const cols = Object.keys(row);
      if (cols.length === 0) continue;

      const colsSql = cols.map(quoteIdent).join(', ');
      const placeholders = cols.map(() => '?').join(', ');
      const values = cols.map((col) => (row[col] === undefined ? null : row[col]));
      stmts.push(
        db.prepare(`INSERT INTO ${quotedTable} (${colsSql}) VALUES (${placeholders})`).bind(...values),
      );
    }
  }

  for (const stockEffect of parsed?.effects?.stock ?? []) {
    if (!stockEffect || typeof stockEffect.product_id !== 'number' || typeof stockEffect.delta !== 'number') {
      continue;
    }
    if (stockEffect.delta === 0) continue;
    stmts.push(
      db
        .prepare('UPDATE product SET stock_qty = stock_qty + ? WHERE id = ?')
        .bind(stockEffect.delta, stockEffect.product_id),
    );
  }

  stmts.push(
    db.prepare("UPDATE trash SET restored_at = datetime('now') WHERE id = ? AND restored_at IS NULL").bind(id),
  );

  try {
    await db.batch(stmts);
  } catch (e) {
    const rawMsg = e instanceof Error ? e.message : String(e);
    if (isConstraintError(rawMsg)) {
      return {
        ok: false,
        status: 409,
        error: 'restore_conflict',
        details: { message: sanitizeConstraintMessage(rawMsg) },
      };
    }
    throw e;
  }

  return { ok: true };
}
