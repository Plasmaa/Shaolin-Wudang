import { useCallback, useEffect, useState } from 'react';

const IN_APP_KEY = 'app.inApp';
const VERSION_KEY = 'app.version';
const DISMISSED_KEY = 'app.updateDismissed';
const REFERRER_PREFIX = 'android-app://bd.shaolinwudang.admin';

function readStorage(key) {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Ignore storage errors (private browsing / restricted quota)
  }
}

export function detectApp() {
  if (typeof window === 'undefined') return;

  const params = new URLSearchParams(window.location.search);
  if (params.has('twa_version')) {
    const parsed = Number.parseInt(params.get('twa_version') ?? '', 10);
    if (!Number.isNaN(parsed) && parsed >= 0) {
      writeStorage(VERSION_KEY, String(parsed));
      writeStorage(IN_APP_KEY, '1');
    }
    params.delete('twa_version');
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    try {
      window.history.replaceState(window.history.state, '', nextUrl);
    } catch {
      // Ignore history errors
    }
  } else if (
    typeof document !== 'undefined' &&
    document.referrer.startsWith(REFERRER_PREFIX)
  ) {
    writeStorage(IN_APP_KEY, '1');
    if (readStorage(VERSION_KEY) === null) {
      writeStorage(VERSION_KEY, '0');
    }
  }
}

detectApp();

let sessionChecked = false;
let sessionLatest = null;
let inflight = null;

async function fetchLatest() {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const res = await fetch('/api/app/latest', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || typeof data.versionCode !== 'number' || !data.url) {
        return null;
      }
      sessionLatest = data;
      return data;
    } catch {
      return null;
    } finally {
      sessionChecked = true;
      inflight = null;
    }
  })();
  return inflight;
}

export function useApkUpdate() {
  const [inApp] = useState(() => readStorage(IN_APP_KEY) === '1');
  const [installedVersion] = useState(() => {
    const n = Number.parseInt(readStorage(VERSION_KEY) ?? '0', 10);
    return Number.isNaN(n) ? 0 : n;
  });
  const [dismissed, setDismissed] = useState(() => readStorage(DISMISSED_KEY) === '1');
  const [latest, setLatest] = useState(() => sessionLatest);

  useEffect(() => {
    if (!inApp || dismissed) return undefined;
    let cancelled = false;

    const run = async () => {
      const data = await fetchLatest();
      if (!cancelled && data) {
        setLatest(data);
      }
    };

    if (!sessionChecked) {
      run();
    }

    const onOnline = () => {
      run();
    };
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
    };
  }, [inApp, dismissed]);

  const dismiss = useCallback(() => {
    writeStorage(DISMISSED_KEY, '1');
    setDismissed(true);
  }, []);

  const available = Boolean(
    inApp &&
      !dismissed &&
      latest &&
      typeof latest.versionCode === 'number' &&
      latest.versionCode > installedVersion,
  );

  return { available, latest: available ? latest : null, dismiss };
}
