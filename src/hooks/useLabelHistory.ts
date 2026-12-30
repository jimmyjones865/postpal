import { useState, useEffect, useCallback } from 'react';
import { StoredLabel, getLabels, deleteLabel, refundLabel, checkRefund, linkOrders } from '@/services/labelService';

export function useLabelHistory() {
  const [labels, setLabels] = useState<StoredLabel[]>([]);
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

  useEffect(() => { refresh(); }, [refresh]);

  const replace = async (updated: Promise<StoredLabel>) => {
    const label = await updated;
    setLabels(prev => prev.map(l => (l.id === label.id ? label : l)));
    return label;
  };

  return {
    labels,
    isLoading,
    error,
    refresh,
    removeLabel: async (id: string) => {
      await deleteLabel(id);
      setLabels(prev => prev.filter(l => l.id !== id));
    },
    refund: (id: string) => replace(refundLabel(id)),
    checkRefund: (id: string) => replace(checkRefund(id)),
    link: (id: string, orderIds: string) => replace(linkOrders(id, orderIds)),
    addLabel: (label: StoredLabel) => setLabels(prev => [label, ...prev]),
  };
}
