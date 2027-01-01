import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '@/lib/utils';
import { API_BASE, json } from '@/services/labelService';

const REFRESH_MS = 30_000;

/** Loads an API path now and every 30 s while the page is visible and the view is open (Radix unmounts inactive tabs). Unchanged (ETag) → nothing redrawn. */
export function useLiveData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const shown = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}${path}`, { cache: 'no-cache' });
      const tag = res.headers.get('etag');
      if (!res.ok || !tag || tag !== shown.current) {
        setData(await json<T>(res));
        shown.current = tag;
      }
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  return { data, setData, error, loading, load };
}
