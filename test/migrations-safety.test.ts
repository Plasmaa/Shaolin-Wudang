import { describe, expect, it } from 'vitest';

// Data-safety rule: from 0003 on, migrations are ADDITIVE ONLY. They may create tables, add columns,
// add indexes/triggers and seed with INSERT OR IGNORE, but never drop or delete business data.
// Vite inlines the SQL text at build time, so this runs inside the Workers test pool.
const files = import.meta.glob('../migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

// Tables that only hold throwaway auth/throttle rows may be pruned.
const PRUNABLE = ['session', 'login_attempt', 'order_attempt'];

function stripComments(sql: string) {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('migrations are additive only', () => {
  const checked = Object.entries(files).filter(([path]) => {
    const n = Number(/(\d{4})_[^/]*\.sql$/.exec(path)?.[1] ?? 0);
    return n >= 3;
  });

  it('finds the migrations to check', () => {
    expect(checked.length).toBeGreaterThanOrEqual(2);
  });

  for (const [path, raw] of checked) {
    it(`${path.split('/').pop()} never drops or deletes data`, () => {
      const sql = stripComments(raw).toUpperCase();
      expect(sql).not.toMatch(/\bDROP\s+TABLE\b/);
      expect(sql).not.toMatch(/\bDROP\s+COLUMN\b/);
      expect(sql).not.toMatch(/\bTRUNCATE\b/);
      expect(sql).not.toMatch(/\bINSERT\s+OR\s+REPLACE\b/);
      expect(sql).not.toMatch(/\bREPLACE\s+INTO\b/);
      for (const m of sql.matchAll(/\bDELETE\s+FROM\s+"?(\w+)"?/g)) {
        expect(PRUNABLE, `DELETE FROM ${m[1]} in ${path}`).toContain(m[1].toLowerCase());
      }
    });
  }
});
