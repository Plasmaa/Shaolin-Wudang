import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

// Parents-first order so foreign keys are satisfied on insert.
const TABLE_ORDER = [
  'admin_user',
  'setting',
  'category',
  'belt',
  'student',
  'party',
  'product',
  'sale',
  'belt_promotion',
  'attendance',
  'fee_pause',
  'student_document',
  'product_image',
  'charge',
  'txn',
  'sale_item',
  'stock_move',
  'shop_order',
  'shop_order_item',
  'trash',
];

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function sqlValue(val) {
  if (val === null || val === undefined) {
    return 'NULL';
  }
  if (typeof val === 'boolean') {
    return val ? '1' : '0';
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }
  if (typeof val === 'string') {
    return `'${val.replace(/'/g, "''")}'`;
  }
  return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
}

function defaultOutPath(inputPath) {
  if (inputPath.endsWith('.json.gz')) {
    return `${inputPath.slice(0, -'.json.gz'.length)}.sql`;
  }
  if (inputPath.endsWith('.gz')) {
    return `${inputPath.slice(0, -'.gz'.length)}.sql`;
  }
  return `${inputPath}.sql`;
}

function orderTables(names) {
  const rank = new Map(TABLE_ORDER.map((t, i) => [t, i]));
  return [...names].sort((a, b) => {
    const ra = rank.has(a) ? rank.get(a) : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b) ? rank.get(b) : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.log('Usage: node scripts/backup-to-sql.mjs <backup.json.gz> [out.sql]');
    process.exit(args.length === 0 ? 1 : 0);
  }

  const inputPath = args[0];
  const outPath = args[1] || defaultOutPath(inputPath);

  const compressed = readFileSync(inputPath);
  const raw = gunzipSync(compressed).toString('utf8');
  const data = JSON.parse(raw);

  if (!data || typeof data !== 'object' || !data.tables || typeof data.tables !== 'object') {
    throw new Error('Invalid backup format: missing tables object.');
  }

  const orderedTables = orderTables(Object.keys(data.tables));
  const lines = [
    `-- Generated from ${inputPath} (version ${data.version ?? 1}, created_at ${data.created_at ?? 'unknown'})`,
    'PRAGMA defer_foreign_keys = ON;',
    '',
  ];

  let totalRows = 0;
  let tableCount = 0;

  for (const table of orderedTables) {
    const rows = data.tables[table];
    if (!Array.isArray(rows) || rows.length === 0) continue;

    tableCount += 1;
    const colSet = new Set();
    for (const row of rows) {
      if (row && typeof row === 'object') {
        for (const k of Object.keys(row)) colSet.add(k);
      }
    }
    const cols = Array.from(colSet);
    if (cols.length === 0) continue;

    const colSql = cols.map(quoteIdent).join(', ');
    const tblSql = quoteIdent(table);
    lines.push(`-- ${table} (${rows.length})`);

    for (const row of rows) {
      const vals = cols.map((c) => sqlValue(row?.[c])).join(', ');
      lines.push(`INSERT OR REPLACE INTO ${tblSql} (${colSql}) VALUES (${vals});`);
      totalRows += 1;
    }
    lines.push('');
  }

  writeFileSync(outPath, lines.join('\n'), 'utf8');
  console.log(`Wrote ${outPath} (${tableCount} tables, ${totalRows} rows).`);
  console.log('Apply locally:');
  console.log(`  npx wrangler d1 execute DB --local --file=${outPath}`);
  console.log('Apply remotely:');
  console.log(`  npx wrangler d1 execute DB --remote --file=${outPath}`);
}

main();
