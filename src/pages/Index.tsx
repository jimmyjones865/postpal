import { useMemo, useState } from 'react';
import { AlertCircle, History, Inbox, Mail, Settings, Truck, X } from 'lucide-react';
import { useConfig } from '@/hooks/useConfig';
import { useProducts } from '@/hooks/useProducts';
import { useLabelHistory } from '@/hooks/useLabelHistory';
import { useLabelPurchase } from '@/hooks/useLabelPurchase';
import { usePaket, isPaketCode } from '@/hooks/usePaket';
import { IntakeView } from '@/components/IntakeView';
import { TrackedView } from '@/components/TrackedView';
import { SettingsPanel } from '@/components/SettingsPanel';
import { ProductSelector } from '@/components/ProductSelector';
import { AddressInput, PrintMode } from '@/components/AddressInput';
import { LabelResult } from '@/components/LabelResult';
import { LabelHistory } from '@/components/LabelHistory';
import { ParsedAddressEditor } from '@/components/ParsedAddressEditor';
import { WalletBalance } from '@/components/WalletBalance';
import { validateAddress } from '@/lib/addressValidation';
import { ParsedAddress, parseAddress, formatParsedAddress } from '@/lib/address';
import { Input } from '@/components/ui/input';
import { StoredLabel, Upgrade } from '@/services/labelService';
import { toast } from 'sonner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTranslation } from '@/hooks/useTranslation';

const Index = () => {
  const { t } = useTranslation();
  const {
    config,
    isLoaded,
    isConfigured,
    credentialsConfigured,
    updatePrinterConfig,
    updateSenderAddress,
    updateHiddenProducts,
    updateIntake,
    defaults,
    storedIntake,
    intakeEnabled
  } = useConfig();
  const {
    products,
    isLoading: productsLoading
  } = useProducts();
  const {
    labels,
    isLoading: labelsLoading,
    error: labelsError,
    refresh: refreshLabels,
    removeLabel,
    refund: refundLabel,
    checkRefund,
    link: linkLabel,
    addLabel
  } = useLabelHistory();
  const trackedCodes = useMemo(() => new Set(products.filter(p => p.tracked).map(p => p.code)), [products]);
  // Text and fields always change together: the receiver bought for is the one shown
  const [{ text: recipientAddress, parsed: parsedRecipient }, setRecipient] = useState({ text: '', parsed: parseAddress('') });
  const setRecipientAddress = (text: string) => setRecipient({ text, parsed: parseAddress(text) });
  const setParsedRecipient = (parsed: ParsedAddress) => setRecipient({ text: formatParsedAddress(parsed), parsed });
  const [selectedProduct, setSelectedProduct] = useState<string | null>(null);
  const [walletBalance, setWalletBalance] = useState<number | null>(null);
  const [printMode, setPrintMode] = useState<PrintMode>('print');

  const [tab, setTab] = useState('create');
  const [orderIds, setOrderIds] = useState('');
  const [upgrade, setUpgrade] = useState<Upgrade | null>(null);

  const startUpgrade = (u: Upgrade) => {
    setUpgrade(u);
    setOrderIds(u.orderIds.join(', '));
    setRecipientAddress(u.recipientAddress);
    setSelectedProduct(null);
    setTab('create');
  };
  const endUpgrade = () => {
    setUpgrade(null);
    setOrderIds('');
  };
  const handleLabelSaved = (label: StoredLabel) => {
    addLabel(label);
    endUpgrade();
    // The replaced label changed too
    if (upgrade) refreshLabels();
  };

  const { purchasedLabelId, voucherId, trackId, isPrinting, purchase } = useLabelPurchase(
    config!, products, isConfigured, recipientAddress
  );

  const paket = usePaket(parsedRecipient.country);
  const paketSelected = isPaketCode(selectedProduct);
  const [paketEmail, setPaketEmail] = useState('');

  const validation = validateAddress(recipientAddress);
  const canPrint = isConfigured && !!recipientAddress.trim() && !!selectedProduct && validation.isValid;

  const handlePrint = async () => {
    if (paketSelected) {
      if (orderIds.trim()) {
        toast.error(t('order.lettersOnly'));
        return;
      }
      if (await paket.order(selectedProduct!, parsedRecipient, recipientAddress, paketEmail)) {
        setSelectedProduct(null);
        setPaketEmail('');
      }
      return;
    }
    await purchase({
    parsedRecipient,
    selectedProduct,
    printMode,
    walletBalance,
    orderLink: { orderIds, replaceLabelId: upgrade?.labelId },
    onSelectProduct: setSelectedProduct,
    onBalanceUpdate: setWalletBalance,
    onLabelSaved: handleLabelSaved,
  });
  };
  if (!isLoaded || !config || !defaults || productsLoading) {
    return <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="animate-pulse text-muted-foreground">{t('status.loading')}</div>
      </div>;
  }
  return <div className="min-h-screen bg-background">
      <header className="border-b border-border px-4 sm:px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-wrap gap-3 items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-md bg-primary flex items-center justify-center">
              <Mail className="w-4 h-4 text-primary-foreground" />
            </div>
            <div>
              <h1 className="text-lg font-bold">{t('app.title')}</h1>
              <p className="text-xs text-muted-foreground">{t('app.subtitle')}</p>
            </div>
          </div>
          
          <div className="flex items-center gap-3">
            <WalletBalance balance={walletBalance} onBalanceChange={setWalletBalance} isConfigured={credentialsConfigured} />
            {!isConfigured && <div className="flex items-center gap-2 text-xs text-amber-500">
                <AlertCircle className="w-4 h-4" />
                <span>{t('status.setupRequired')}</span>
              </div>}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-4 sm:p-6">
        <Tabs value={tab} onValueChange={setTab} className="w-full">
          <TabsList className="grid w-full max-w-3xl grid-cols-5 mb-6">
            <TabsTrigger className="text-xs sm:text-sm px-1" value="create">
              <Mail className="hidden sm:block w-4 h-4 mr-2" />
              {t('nav.createLabel')}
            </TabsTrigger>
            <TabsTrigger className="text-xs sm:text-sm px-1" value="history">
              <History className="hidden sm:block w-4 h-4 mr-2" />
              {t('nav.history')} ({labels.length})
            </TabsTrigger>
            <TabsTrigger className="text-xs sm:text-sm px-1" value="tracked">
              <Truck className="hidden sm:block w-4 h-4 mr-2" />
              {t('nav.tracked')}
            </TabsTrigger>
            <TabsTrigger className="text-xs sm:text-sm px-1" value="intake">
              <Inbox className="hidden sm:block w-4 h-4 mr-2" />
              {t('nav.intake')}
            </TabsTrigger>
            <TabsTrigger className="text-xs sm:text-sm px-1" value="settings">
              <Settings className="hidden sm:block w-4 h-4 mr-2" />
              {t('nav.settings')}
            </TabsTrigger>
          </TabsList>
          
          <TabsContent value="create" className="space-y-6">

            {/* Main content: Paste Field - Address Fields - Preview */}
            <div className="grid lg:grid-cols-[1fr_280px_280px] gap-6">
              {/* Paste full address field */}
              <div className="bg-card border border-border rounded-lg p-4">
                <h3 className="text-sm font-medium mb-3">{t('address.pasteAddress')}</h3>
                <AddressInput value={recipientAddress} onChange={setRecipientAddress} onPrint={handlePrint} isPrinting={isPrinting || paket.isOrdering} canPrint={canPrint} paket={paketSelected} printMode={printMode} onPrintModeChange={setPrintMode} />
                <label className="block mt-4 text-xs text-muted-foreground">
                  {t('order.field')}
                  <Input value={orderIds} onChange={e => setOrderIds(e.target.value)} readOnly={!!upgrade} placeholder="1321572540" inputMode="text" className="mt-1 font-mono" />
                </label>
                {upgrade && <div className="mt-2 flex items-center gap-2 text-xs text-[#ebcb8b]">
                    <span className="flex-1">{t(upgrade.refunded ? 'order.replacesRefunded' : 'order.replaces', { product: upgrade.productName })}</span>
                    <button type="button" className="p-2 hover:text-foreground" onClick={endUpgrade} title={t('history.cancel')} aria-label={t('history.cancel')}>
                      <X className="w-4 h-4" />
                    </button>
                  </div>}
              </div>

              {/* Address lines panel - always visible */}
              <div className="bg-card border border-border rounded-lg p-4">
                <h3 className="text-sm font-medium mb-3">{t('address.addressLines')}</h3>
                <ParsedAddressEditor parsed={parsedRecipient} onChange={setParsedRecipient} />
              </div>

              {/* Result panel */}
              <LabelResult parsedRecipient={parsedRecipient} purchasedLabelId={purchasedLabelId} voucherId={voucherId} trackId={trackId} printerConfig={config.printerConfig} />
            </div>

            {/* Product selector */}
            <div className="bg-card border border-border rounded-lg p-4">
              <h2 className="text-sm font-medium mb-4">{t('product.selectProduct')}</h2>
              <ProductSelector products={products} selectedProduct={selectedProduct} onSelect={setSelectedProduct} onDoubleClick={handlePrint} hiddenProducts={config.hiddenProducts} paketProducts={paket.products} paketNote={paket.note} paketEmail={paketEmail} onPaketEmailChange={setPaketEmail} />
            </div>
          </TabsContent>
          
          <TabsContent value="history">
            <div className="bg-card border border-border rounded-lg p-4">
              <div className="flex items-center gap-2 mb-4">
                <History className="w-4 h-4 text-primary" />
                <h2 className="font-semibold text-sm">{t('history.printHistory')}</h2>
              </div>
              <LabelHistory labels={labels} isLoading={labelsLoading} error={labelsError} onRefresh={refreshLabels} onDelete={removeLabel} onRefund={refundLabel} onCheckRefund={checkRefund} onLink={linkLabel} onUpgrade={startUpgrade} printerConfig={config.printerConfig} trackedCodes={trackedCodes} />
            </div>
          </TabsContent>
          
          <TabsContent value="tracked">
            <TrackedView />
          </TabsContent>

          <TabsContent value="intake">
            <IntakeView onUpgrade={startUpgrade} />
          </TabsContent>

          <TabsContent value="settings">
            <SettingsPanel config={config} defaults={defaults} storedIntake={storedIntake} intakeEnabled={intakeEnabled} products={products} onUpdatePrinterConfig={updatePrinterConfig} onUpdateSenderAddress={updateSenderAddress} onUpdateHiddenProducts={updateHiddenProducts} onUpdateIntake={updateIntake} />
          </TabsContent>
        </Tabs>
      </main>
    </div>;
};
export default Index;
