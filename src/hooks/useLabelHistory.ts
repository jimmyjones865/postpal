import { useState, useEffect, useCallback } from 'react';
import { StoredLabel, getLabel, getLabelCount, getLabels, deleteLabel, refundLabel, checkRefund, linkOrders } from '@/services/labelService';

/** The list is loaded once its tab is opened; before that only the count. */
export function useLabelHistory(open: boolean) {
  const [labels, setLabels] = useState<StoredLabel[] | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      setLabels(await getLabels());
    } catch (err) {
      setError('Failed to load label history');
      console.error('Failed to load labels:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { getLabelCount().then(setCount, err => console.error('Failed to count labels:', err)); }, []);
  useEffect(() => { if (open && !labels && !error) refresh(); }, [open, labels, error, refresh]);

  const replace = async (updated: Promise<StoredLabel>) => {
    const label = await updated;
    setLabels(prev => prev && prev.map(l => (l.id === label.id ? label : l)));
    return label;
  };

  return {
    labels: labels ?? [],
    count: labels?.length ?? count,
    isLoading,
    error,
    refresh,
    removeLabel: async (id: string) => {
      await deleteLabel(id);
      setLabels(prev => prev && prev.filter(l => l.id !== id));
    },
    refund: (id: string) => replace(refundLabel(id)),
    checkRefund: (id: string) => replace(checkRefund(id)),
    link: (id: string, orderIds: string) => replace(linkOrders(id, orderIds)),
    reload: async (id: string) => { if (labels) await replace(getLabel(id)); },
    addLabel: (label: StoredLabel) => {
      setLabels(prev => prev && [label, ...prev]);
      setCount(n => n == null ? n : n + 1);
    },
  };
}
