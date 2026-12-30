import { useCallback, useEffect, useState } from 'react';
import { errorText } from '@/lib/utils';

const REFRESH_MS = 30_000;

/** Loads now and every 30 s while the page is visible and the view is open (Radix unmounts inactive tabs). `fetcher` must be stable. */
export function useLiveData<T>(fetcher: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fetcher());
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [fetcher]);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  return { data, setData, error, loading, load };
}
