/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import common from './common.js';
import students from './students.js';
import money from './money.js';
import dashboard from './dashboard.js';
import documents from './documents.js';
import receipt from './receipt.js';
import shop from './shop.js';
import trash from './trash.js';
import account from './account.js';

const STORAGE_KEY = 'admin.lang';

function readStoredLang() {
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    return val === 'bn' ? 'bn' : 'en';
  } catch {
    return 'en';
  }
}

function writeStoredLang(lang) {
  try {
    window.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // Ignore storage errors (private browsing / restricted quota)
  }
}

function lookup(obj, path) {
  const parts = path.split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return typeof cur === 'string' ? cur : undefined;
}

const DICTIONARIES = {
  en: {
    ...common.en,
    ...students.en,
    ...money.en,
    ...dashboard.en,
    ...documents.en,
    ...receipt.en,
    ...shop.en,
    ...trash.en,
    ...account.en,
  },
  bn: {
    ...common.bn,
    ...students.bn,
    ...money.bn,
    ...dashboard.bn,
    ...documents.bn,
    ...receipt.bn,
    ...shop.bn,
    ...trash.bn,
    ...account.bn,
  },
};

const LangContext = createContext({
  lang: 'en',
  setLang: () => {},
  toggleLang: () => {},
});

export function LangProvider({ children }) {
  const [lang, setLangState] = useState(readStoredLang);

  const setLang = useCallback((next) => {
    const normalized = next === 'bn' ? 'bn' : 'en';
    setLangState(normalized);
    writeStoredLang(normalized);
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const next = prev === 'bn' ? 'en' : 'bn';
      writeStoredLang(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const prev = document.documentElement.lang;
    document.documentElement.lang = lang;
    return () => {
      document.documentElement.lang = prev || 'en';
    };
  }, [lang]);

  const value = useMemo(() => ({ lang, setLang, toggleLang }), [lang, setLang, toggleLang]);
  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang() {
  return useContext(LangContext);
}

export function useT() {
  const { lang } = useLang();
  return useCallback(
    (key, vars) => {
      const raw =
        lookup(DICTIONARIES[lang], key) ??
        lookup(DICTIONARIES.en, key) ??
        key;
      if (!vars) return raw;
      return raw.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
    },
    [lang],
  );
}

export function fmtNum(n, lang = 'en') {
  const num = Number(n ?? 0);
  if (Number.isNaN(num)) return '0';
  return new Intl.NumberFormat(lang === 'bn' ? 'bn-BD' : 'en-BD').format(num);
}

export function fmtMoney(n, lang = 'en') {
  const num = Number(n ?? 0);
  if (Number.isNaN(num)) return '৳0';
  const abs = Math.round(Math.abs(num));
  const formatted = new Intl.NumberFormat(lang === 'bn' ? 'bn-BD' : 'en-BD', {
    maximumFractionDigits: 0,
  }).format(abs);
  return num < 0 ? `-৳${formatted}` : `৳${formatted}`;
}

export function fmtDate(s, lang = 'en') {
  if (!s) return '';
  const dt = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return s;
  return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function fmtMonth(m, lang = 'en') {
  if (!m) return '';
  const dt = new Date(`${m}-01T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return m;
  return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function useFmt() {
  const { lang } = useLang();
  return useMemo(
    () => ({
      fmtMoney: (n) => fmtMoney(n, lang),
      fmtNum: (n) => fmtNum(n, lang),
      fmtDate: (s) => fmtDate(s, lang),
      fmtMonth: (m) => fmtMonth(m, lang),
    }),
    [lang],
  );
}
