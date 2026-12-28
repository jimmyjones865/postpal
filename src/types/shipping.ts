export interface ShippingProduct {
  code: string;
  name: string;
  cost: number;
  domestic: boolean;
  maxWeight: number; // in grams
  group: 'standard' | 'kompakt' | 'gross' | 'maxi';
  tracked?: boolean;
}

export interface SenderAddress {
  name: string;
  company?: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
}

export interface PrinterConfig {
  printerName: string;
  paperFormatId: number;   // DHL API format ID, used in purchase calls
  orientation: 'portrait' | 'landscape';
  // 4-direction independent crop margins (in mm)
  cropMarginTop: number;
  cropMarginRight: number;
  cropMarginBottom: number;
  cropMarginLeft: number;
  cupsUrl: string; // CUPS server URL (e.g., http://192.168.1.100:631)
  paperWidthMm: number;   // Paper width in mm
}

export interface AppConfig {
  printerConfig: PrinterConfig;
  senderAddress: SenderAddress;
  hiddenProducts: string[];
  intake: IntakeSettings;
}

export interface IntakeSettings {
  dryRun: boolean;
  maxLabelsPerDay: number;
  autoTopupEur: number;
  autoTopupDailyMaxEur: number;
  paketCouponEur: number;
}
