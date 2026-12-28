import { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { ShippingProduct } from '@/types/shipping';
import { ParsedAddress, toReceiver } from '@/lib/address';
import { PrintMode } from '@/components/AddressInput';
import { validateAddress } from '@/lib/addressValidation';
import { getCountryCode } from '@/lib/countryCodes';
import { OrderLink, StoredLabel, purchaseLabel, recoverLabel, printLabel, downloadLabel } from '@/services/labelService';
import { t } from '@/lib/i18n';

interface PurchaseParams {
  parsedRecipient: ParsedAddress;
  selectedProduct: string | null;
  printMode: PrintMode;
  walletBalance: number | null;
  orderLink: OrderLink;
  onSelectProduct: (code: string | null) => void;
  onBalanceUpdate: (balance: number) => void;
  onLabelSaved: (label: StoredLabel) => void;
}

export function useLabelPurchase(
  printerSet: boolean,
  products: ShippingProduct[],
  isConfigured: boolean,
  recipientAddress: string,
) {
  const [purchasedLabelId, setPurchasedLabelId] = useState<string | null>(null);
  const [voucherId, setVoucherId] = useState<string | null>(null);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  // Double-click / Ctrl+Enter bypass the disabled button; a ref blocks re-entry before state updates land
  const inFlight = useRef(false);

  useEffect(() => {
    setPurchasedLabelId(null);
    setVoucherId(null);
    setTrackId(null);
  }, [recipientAddress]);

  const showLabel = (label: StoredLabel, onLabelSaved: (label: StoredLabel) => void) => {
    onLabelSaved(label);
    setPurchasedLabelId(label.id);
    setVoucherId(label.voucherId || null);
    setTrackId(label.trackId || null);
  };

  const warnLink = (r: { refundError?: string; linkError?: string }) => {
    if (r.linkError) toast.error(t('order.linkFailed'), { description: r.linkError, duration: Infinity });
    if (r.refundError) toast.error(t('order.refundFailed'), { description: r.refundError, duration: Infinity });
  };

  /** Looks up an unclear purchase by shopOrderId; found → stored like a normal purchase. */
  const retrieve = async (params: Parameters<typeof recoverLabel>[0], onLabelSaved: (label: StoredLabel) => void) => {
    const result = await recoverLabel(params);
    if (result.success && result.label) {
      showLabel(result.label, onLabelSaved);
      warnLink(result);
      toast.success(t('toast.labelRetrieved'), { description: t('toast.labelRetrievedDesc', { order: params.shopOrderId }) });
    } else if (result.notFound) {
      toast.error(t('toast.notBought'), { description: t('toast.notBoughtDesc', { order: params.shopOrderId }), duration: Infinity });
    } else {
      toast.error(t('toast.retrieveFailed'), {
        description: [result.error, result.details].filter(Boolean).join(' — '),
        duration: Infinity,
        action: { label: t('toast.retrieve'), onClick: () => retrieve(params, onLabelSaved) },
      });
    }
  };

  const purchase = async ({
    parsedRecipient,
    selectedProduct,
    printMode,
    walletBalance,
    orderLink,
    onSelectProduct,
    onBalanceUpdate,
    onLabelSaved,
  }: PurchaseParams) => {
    if (inFlight.current) return;
    if (!isConfigured) {
      toast.error(t('toast.configRequired'), { description: t('toast.configRequiredDesc') });
      return;
    }

    const product = products.find(p => p.code === selectedProduct);
    if (!product) {
      toast.error(t('toast.productRequired'), { description: t('toast.productRequiredDesc') });
      return;
    }

    if (walletBalance !== null && walletBalance < Math.round(product.cost * 100)) {
      toast.error(t('toast.insufficientBalance'), {
        description: t('toast.insufficientBalanceDesc', {
          balance: (walletBalance / 100).toFixed(2),
          cost: product.cost.toFixed(2),
        }),
      });
      return;
    }

    const validation = validateAddress(recipientAddress);
    if (!recipientAddress.trim()) {
      toast.error(t('toast.addressRequired'), { description: t('toast.addressRequiredDesc') });
      return;
    }
    if (!validation.isValid) {
      toast.error(t('toast.addressInvalid'), { description: t('toast.addressInvalidDesc') });
      return;
    }

    const country = getCountryCode(parsedRecipient.country);
    if (!country) {
      toast.error(t('toast.countryUnknown'), { description: t('toast.countryUnknownDesc', { country: parsedRecipient.country }) });
      return;
    }

    inFlight.current = true;
    setIsPrinting(true);
    try {
      const params = { productCode: product.code, recipientAddress, ...orderLink };
      const purchaseData = await purchaseLabel({ receiver: toReceiver(parsedRecipient, country), ...params });

      if (purchaseData.newBalance !== undefined) {
        onBalanceUpdate(purchaseData.newBalance);
      }

      if (!purchaseData.success || !purchaseData.label) {
        console.error('Label purchase failed:', purchaseData);
        const retrievable = purchaseData.shopOrderId && (purchaseData.paid || purchaseData.uncertain);
        if (retrievable) onSelectProduct(null);
        toast.error(t('toast.purchaseFailed'), {
          description: [purchaseData.error, purchaseData.details].filter(Boolean).join(' — ') || t('toast.purchaseFailedDesc'),
          duration: Infinity,
          action: retrievable ? {
            label: t('toast.retrieve'),
            onClick: () => retrieve({ shopOrderId: purchaseData.shopOrderId!, ...params }, onLabelSaved),
          } : undefined,
        });
        return;
      }

      showLabel(purchaseData.label, onLabelSaved);
      warnLink(purchaseData);
      const savedLabel = purchaseData.label;

      if (printMode === 'print' && printerSet) {
        try {
          await printLabel(savedLabel.id);
          toast.success(t('toast.labelPrinted'), { description: t('toast.labelPrintedDesc', { product: product.name }) });
        } catch (printError) {
          console.error('Direct print failed:', printError);
          toast.error(t('toast.printFailed'), {
            description: printError instanceof Error ? printError.message : t('toast.printFailedDesc'),
          });
        }
      } else if (printMode === 'download') {
        try {
          await downloadLabel(savedLabel.id);
          toast.success(t('toast.labelDownloaded'), { description: t('toast.labelDownloadedDesc', { product: product.name }) });
        } catch {
          // Download failed but label is purchased — show success without download
          toast.success(t('toast.labelPurchased'), { description: t('toast.labelPurchasedDesc', { product: product.name }) });
        }
      } else {
        toast.success(t('toast.labelPurchasedSaved'), { description: t('toast.labelPurchasedSavedDesc', { product: product.name }) });
      }

      // Reset product selection to prevent accidental duplicate orders
      onSelectProduct(null);
    } catch (error) {
      console.error('Label purchase error:', error);
      toast.error(t('toast.purchaseFailed'), {
        description: error instanceof Error ? error.message : t('toast.purchaseFailedDesc'),
      });
    } finally {
      inFlight.current = false;
      setIsPrinting(false);
    }
  };

  return { purchasedLabelId, voucherId, trackId, isPrinting, purchase };
}
