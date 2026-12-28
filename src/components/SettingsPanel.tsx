import React, { useState, useEffect } from 'react';
import { Settings, User, Printer, Package, Ruler, Bot } from 'lucide-react';
import { toast } from 'sonner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { AppConfig, IntakeSettings, ShippingProduct } from '@/types/shipping';
import { t } from '@/lib/i18n';
import paperFormats from '@/paper-formats.json';
import { PaketProduct, getPaketProducts } from '@/services/labelService';
import { paketCode } from '@/hooks/usePaket';
import { cn } from '@/lib/utils';

interface SettingsPanelProps {
  config: AppConfig;
  defaults: AppConfig;
  storedIntake: Partial<IntakeSettings>;
  intakeEnabled: boolean;
  products: ShippingProduct[];
  onUpdatePrinterConfig: (printer: Partial<AppConfig['printerConfig']>) => void;
  onUpdateSenderAddress: (address: Partial<AppConfig['senderAddress']>) => void;
  onUpdateHiddenProducts: (hidden: string[]) => void;
  onUpdateIntake: (values: Partial<{ [K in keyof IntakeSettings]: IntakeSettings[K] | null }>) => Promise<void>;
}

type IntakeTextKey = Exclude<keyof IntakeSettings, 'dryRun'>;

/** Empty = env value (shown as placeholder). Saved on blur or Enter; a rejected value reverts. */
function IntakeField({ name, label, hint, stored, envValue, onSave }: {
  name: IntakeTextKey;
  label: string;
  hint?: string;
  stored: IntakeSettings[IntakeTextKey] | undefined;
  envValue: IntakeSettings[IntakeTextKey];
  onSave: SettingsPanelProps['onUpdateIntake'];
}) {
  const shown = stored === undefined ? '' : String(stored);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);

  const commit = async () => {
    const text = draft.trim();
    if (text === shown) return;
    const value = text === '' ? null : Number(text.replace(',', '.'));
    try {
      await onSave({ [name]: value });
    } catch (e) {
      toast.error(t('settings.saveFailed'), { description: (e as Error).message });
      setDraft(shown);
    }
  };

  return (
    <div className="config-field">
      <Label className="config-label">{label}</Label>
      <Input
        type="text"
        inputMode="decimal"
        placeholder={`${envValue} (${t('settings.envDefault')})`}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        className="h-9 text-sm font-mono"
      />
      {hint && <p className="text-xs text-muted-foreground mt-1">{hint}</p>}
    </div>
  );
}

/** Labelled input for a sender / printer value, saved while typing. */
function Field({ label, hint, className, inputClassName, ...input }: { label: string; hint?: string; inputClassName?: string } & React.ComponentProps<'input'>) {
  return (
    <div className={cn('config-field', className)}>
      <Label className="config-label">{label}</Label>
      <Input className={cn('h-9 text-sm font-mono', inputClassName)} {...input} />
      {hint && <p className="text-xs text-muted-foreground mt-1">{hint}</p>}
    </div>
  );
}

function ProductToggles({ title, products, hidden, onToggle }: { title: string; products: { code: string; name: string; cost?: number }[]; hidden: string[]; onToggle: (code: string) => void }) {
  return (
    <div>
      <Label className="config-label mb-2 block">{title}</Label>
      <div className="space-y-2">
        {products.map(p => (
          <label key={p.code} className="flex items-center gap-2 cursor-pointer">
            <Checkbox checked={!hidden.includes(p.code)} onCheckedChange={() => onToggle(p.code)} />
            <span className="text-sm">{p.name}</span>
            {p.cost != null && <span className="text-xs text-muted-foreground">{p.cost.toFixed(2)}€</span>}
          </label>
        ))}
      </div>
    </div>
  );
}

export function SettingsPanel({
  config,
  defaults,
  storedIntake,
  intakeEnabled,
  products,
  onUpdatePrinterConfig,
  onUpdateSenderAddress,
  onUpdateHiddenProducts,
  onUpdateIntake
}: SettingsPanelProps) {

  // undefined = loading, null = catalog unavailable
  const [paketProducts, setPaketProducts] = useState<PaketProduct[] | null | undefined>(undefined);
  useEffect(() => {
    getPaketProducts('ALL').then(setPaketProducts).catch(() => setPaketProducts(null));
  }, []);

  const toggleHidden = (productCode: string) => {
    const current = config.hiddenProducts;
    onUpdateHiddenProducts(current.includes(productCode)
      ? current.filter(code => code !== productCode)
      : [...current, productCode]);
  };

  const intake = config.intake;
  const setLive = async (live: boolean) => {
    try {
      await onUpdateIntake({ dryRun: !live });
    } catch (e) {
      toast.error(t('settings.saveFailed'), { description: (e as Error).message });
    }
  };
  const sender = (key: keyof AppConfig['senderAddress']) => ({
    value: config.senderAddress[key] ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onUpdateSenderAddress({ [key]: e.target.value }),
  });
  const mm = (key: 'paperWidthMm' | 'cropMarginTop' | 'cropMarginRight' | 'cropMarginBottom' | 'cropMarginLeft', min: number, max: number) => ({
    type: 'number', min, max,
    value: config.printerConfig[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onUpdatePrinterConfig({ [key]: parseInt(e.target.value) || (key === 'paperWidthMm' ? 62 : 0) }),
  });
  const field = (name: IntakeTextKey, label: string, hint?: string) => (
    <IntakeField name={name} label={label} hint={hint}
      stored={storedIntake[name]} envValue={defaults.intake[name]} onSave={onUpdateIntake} />
  );

  return (
    <div className="bg-card border border-border rounded-lg p-4">
      <div className="flex items-center gap-2 mb-4">
        <Settings className="w-4 h-4 text-primary" />
        <h2 className="font-semibold text-sm">{t('settings.title')}</h2>
      </div>

      <Tabs defaultValue="sender" className="w-full">
        <TabsList className="w-full grid grid-cols-4 mb-4">
          <TabsTrigger value="sender" className="text-xs gap-1">
            <User className="w-3 h-3" /> {t('settings.sender')}
          </TabsTrigger>
          <TabsTrigger value="printer" className="text-xs gap-1">
            <Printer className="w-3 h-3" /> {t('settings.printer')}
          </TabsTrigger>
          <TabsTrigger value="products" className="text-xs gap-1">
            <Package className="w-3 h-3" /> {t('settings.products')}
          </TabsTrigger>
          <TabsTrigger value="intake" className="text-xs gap-1">
            <Bot className="w-3 h-3" /> {t('settings.intake')}
          </TabsTrigger>
        </TabsList>

        {/* ----- SENDER TAB ----- */}
        <TabsContent value="sender" className="space-y-3 mt-0">
          <Field label={t('settings.fullName')} placeholder={t('settings.fullNamePlaceholder')} {...sender('name')} />
          <Field label={t('settings.companyOptional')} placeholder={t('settings.companyPlaceholder')} {...sender('company')} />
          <Field label={t('settings.streetNumber')} placeholder={t('address.streetPlaceholder')} {...sender('street')} />
          <div className="grid grid-cols-3 gap-2">
            <Field label={t('settings.postalCode')} placeholder={t('address.zipPlaceholder')} {...sender('postalCode')} />
            <Field className="col-span-2" label={t('address.city')} placeholder={t('address.cityPlaceholder')} {...sender('city')} />
          </div>
          <Field label={t('address.country')} placeholder="DE" {...sender('country')} />
        </TabsContent>

        {/* ----- PRINTER TAB ----- */}
        <TabsContent value="printer" className="space-y-3 mt-0">
          <div className="config-field">
            <Label className="config-label">{t('settings.paperFormat')}</Label>
            <Select
              className="h-9 text-sm"
              value={config.printerConfig.paperFormatId || ''}
              onChange={e => onUpdatePrinterConfig({ paperFormatId: parseInt(e.target.value) })}
            >
              <option value="" disabled>{t('settings.selectPaperFormat')}</option>
              {paperFormats.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          </div>

          <div className="config-field">
            <Label className="config-label">{t('settings.orientation')}</Label>
            <Select
              className="h-9 text-sm"
              value={config.printerConfig.orientation}
              onChange={e => onUpdatePrinterConfig({ orientation: e.target.value as 'portrait' | 'landscape' })}
            >
              <option value="portrait">{t('settings.portrait')}</option>
              <option value="landscape">{t('settings.landscape')}</option>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">
              {t('settings.landscapeHint')}
            </p>
          </div>

          <Field label={t('settings.paperWidth')} hint={t('settings.endlessRollHint')} {...mm('paperWidthMm', 10, 300)} />
          <Field label={t('settings.cupsServerUrl')} placeholder={t('settings.cupsPlaceholder')} hint={t('settings.cupsHint')}
            value={config.printerConfig.cupsUrl} onChange={e => onUpdatePrinterConfig({ cupsUrl: e.target.value })} />
          <Field label={t('settings.printerName')} placeholder={t('settings.printerNamePlaceholder')} hint={t('settings.printerNameHint')}
            value={config.printerConfig.printerName} onChange={e => onUpdatePrinterConfig({ printerName: e.target.value })} />

          <div className="border-t border-border pt-3 mt-3">
            <Label className="config-label mb-2 block">{t('settings.labelCropping')}</Label>
            <p className="text-xs text-muted-foreground mb-3">{t('settings.croppingHint')}</p>
            <div className="grid grid-cols-3 gap-2 items-center">
              <Field className="col-start-2" label={t('settings.top')} {...mm('cropMarginTop', 0, 50)} />
              <Field className="col-start-1" label={t('settings.left')} {...mm('cropMarginLeft', 0, 50)} />
              <Ruler className="w-6 h-6 text-muted-foreground justify-self-center" />
              <Field label={t('settings.right')} {...mm('cropMarginRight', 0, 50)} />
              <Field className="col-start-2" label={t('settings.bottom')} {...mm('cropMarginBottom', 0, 50)} />
            </div>
          </div>
        </TabsContent>

        {/* ----- PRODUCTS TAB ----- */}
        <TabsContent value="products" className="space-y-4 mt-0">
          <p className="text-xs text-muted-foreground">
            {t('settings.uncheckToHide')}
          </p>

          <ProductToggles title={t('product.domestic')} products={products.filter(p => p.domestic)} hidden={config.hiddenProducts} onToggle={toggleHidden} />
          <ProductToggles title={t('product.international')} products={products.filter(p => !p.domestic)} hidden={config.hiddenProducts} onToggle={toggleHidden} />
          <ProductToggles title={t('product.paket')} products={(paketProducts ?? []).map(p => ({ code: paketCode(p), name: p.name }))} hidden={config.hiddenProducts} onToggle={toggleHidden} />
          {!paketProducts && <p className="text-xs text-muted-foreground">{t(paketProducts === null ? 'product.paketUnavailable' : 'status.loading')}</p>}
        </TabsContent>

        {/* ----- EMAIL INTAKE TAB ----- */}
        <TabsContent value="intake" className="space-y-3 mt-0">
          {!intakeEnabled && (
            <p className="text-xs text-amber-500">{t('settings.intakeOff')}</p>
          )}
          <div className={`rounded-md border p-3 ${intake.dryRun ? 'border-border' : 'border-destructive'}`}>
            <label className="flex items-center gap-2 cursor-pointer">
              <Checkbox checked={!intake.dryRun} onCheckedChange={checked => setLive(checked === true)} />
              <span className="text-sm font-medium">{t('settings.live')}</span>
            </label>
            <p className={`text-xs mt-2 ${intake.dryRun ? 'text-muted-foreground' : 'text-destructive'}`}>
              {intake.dryRun ? t('settings.dryRunHint') : t('settings.liveHint')}
            </p>
          </div>
          {field('maxLabelsPerDay', t('settings.maxLabelsPerDay'))}
          {field('paketCouponEur', t('settings.paketCouponEur'), t('settings.paketCouponHint'))}
          <div className="grid grid-cols-2 gap-2">
            {field('autoTopupEur', t('settings.autoTopupEur'))}
            {field('autoTopupDailyMaxEur', t('settings.autoTopupDailyMaxEur'))}
          </div>
          <p className="text-xs text-muted-foreground">{t('settings.autoTopupHint')}</p>
          <p className="text-xs text-muted-foreground border-t border-border pt-3">{t('settings.intakeHint')}</p>
        </TabsContent>
      </Tabs>
    </div>
  );
}
