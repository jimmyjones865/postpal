import { useState, useEffect } from 'react';
import { ShippingProduct } from '@/types/shipping';
import { json } from '@/services/labelService';
import { errorText } from '@/lib/utils';

/** null = loading */
export function useProducts() {
  const [products, setProducts] = useState<ShippingProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/products.json').then(r => json<ShippingProduct[]>(r)).then(setProducts).catch(err => {
      setError(errorText(err));
      setProducts([]);
    });
  }, []);

  return { products, error };
}
