import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads data and re-loads whenever `deps` change. Ignores stale responses.
 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const callId = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const reload = useCallback(async () => {
    const id = ++callId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fnRef.current();
      if (id === callId.current) setData(result);
      return result;
    } catch (err) {
      if (id === callId.current) setError(err);
      return null;
    } finally {
      if (id === callId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, loading, reload, setData };
}

export function useDebounced<T>(value: T, delay = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return v;
}

/** Phone-sized screen (below the md breakpoint, 768px). Tablets and computers get the full app. */
const PHONE_QUERY = '(max-width: 767px)';
export function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

/** Pages a phone may open: the dashboard, bills (view only), reports and settings. Everything else is for a computer or tablet. */
export function phoneAllows(path: string) {
  return (
    path === '/' ||
    path === '/billing' ||
    /^\/billing\/\d+$/.test(path) ||
    /^\/purchase\/\d+$/.test(path) ||
    path.startsWith('/reports') ||
    path.startsWith('/settings')
  );
}
