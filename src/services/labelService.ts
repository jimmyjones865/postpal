
export const API_BASE = '/api';

export async function json<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error([data.error, data.details].filter(Boolean).join(' — ') || `HTTP ${response.status}`);
  return data as T;
}

export const post = (path: string, body?: unknown, init?: RequestInit) => fetch(`${API_BASE}${path}`, {
  method: 'POST',
  ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  ...init,
});

export interface StoredLabel {
  id: string;
  filename: string;
  recipientAddress: string;
  productCode: string;
  productName: string;
  voucherId?: string;
  trackId?: string;
  createdAt: string;
  provider?: 'dhl-paket';
  cmOrderId?: string;
  /** One letter for several orders: the first carries the postage */
  cmOrderIds?: string[];
  /** Paket label */
  meta?: { cmOrderId?: string };
  refund?: { shopRetoureId: string; retoureTransactionId: string; requestedAt: string; state?: 'open' | 'refunded' | 'rejected'; checkedAt?: string };
}

export const orderIdsOf = (l: StoredLabel) => l.cmOrderIds ?? [l.cmOrderId ?? l.meta?.cmOrderId].filter(id => id !== undefined);

/** Order's letter to be replaced: Create opens with its address + orders */
export interface Upgrade {
  labelId: string;
  orderIds: string[];
  recipientAddress: string;
  productName: string;
  /** Already refunded: only the new label is bought */
  refunded: boolean;
}

/** Order link sent with a purchase */
export interface OrderLink {
  orderIds?: string;
  /** Refunded once the new label is stored */
  replaceLabelId?: string;
}

export interface DhlAddress {
  name: string;
  email?: string;
  additionalName?: string;
  addressLine1: string;
  addressLine2?: string;
  postalCode: string;
  city: string;
  country: string;
}

/** Sender, price and page format are the server's */
export interface PurchaseParams extends OrderLink {
  receiver: DhlAddress;
  productCode: string;
  recipientAddress: string;
}

export interface PurchaseResult {
  success: boolean;
  label?: StoredLabel;
  /** Set on failure after DHL already charged — the label must not be re-bought */
  paid?: boolean;
  /** May be charged; retrieve by shopOrderId before buying again */
  uncertain?: boolean;
  /** Not bought at DHL (retrieve found no order) */
  notFound?: boolean;
  shopOrderId?: string;
  newBalance?: number;
  error?: string;
  details?: string;
  /** Bought, but the old label wasn't refunded / the order wasn't linked */
  refundError?: string;
  linkError?: string;
}

async function postLabel(path: string, body: unknown): Promise<PurchaseResult> {
  const response = await post(`/labels/${path}`, body);
  const data = await response.json().catch(() => ({}));

  if (!response.ok || !data.success) {
    return {
      success: false,
      error: data.error || `Request failed: HTTP ${response.status}`,
      details: data.details,
      paid: data.paid,
      uncertain: data.uncertain,
      notFound: data.notFound,
      shopOrderId: data.shopOrderId,
      newBalance: data.newBalance
    };
  }
  return { success: true, label: data.label, newBalance: data.newBalance, refundError: data.refundError, linkError: data.linkError };
}

/**
 * Purchases a label; the server downloads and stores the PDF before responding.
 */
export function purchaseLabel(params: PurchaseParams): Promise<PurchaseResult> {
  return postLabel('purchase', params);
}

/** Fetches and stores the label of an earlier checkout whose outcome was unclear. */
export function recoverLabel(params: { shopOrderId: string; productCode: string; recipientAddress: string } & OrderLink): Promise<PurchaseResult> {
  return postLabel('recover', params);
}

/** Stored letter → the CM orders it is for. */
export async function linkOrders(id: string, orderIds: string): Promise<StoredLabel> {
  return (await json<{ label: StoredLabel }>(await post(`/labels/${id}/orders`, { orderIds }))).label;
}

export async function getLabels(): Promise<StoredLabel[]> {
  return json(await fetch(`${API_BASE}/labels`));
}

export const getLabel = async (id: string): Promise<StoredLabel> => json(await fetch(`${API_BASE}/labels/${id}`));

export const getLabelCount = async (): Promise<number> => (await json<{ count: number }>(await fetch(`${API_BASE}/labels/count`))).count;

export async function deleteLabel(id: string): Promise<void> {
  await json(await fetch(`${API_BASE}/labels/${id}`, { method: 'DELETE' }));
}

export async function refundLabel(id: string): Promise<StoredLabel> {
  return (await json<{ label: StoredLabel }>(await post(`/labels/${id}/refund`))).label;
}

export async function checkRefund(id: string): Promise<StoredLabel> {
  return (await json<{ label: StoredLabel }>(await post(`/labels/${id}/refund/check`))).label;
}

/** @returns new balance in cents, null when DHL didn't report it */
export async function chargeWallet(amountCents: number): Promise<number | null> {
  return (await json<{ balance: number | null }>(await post('/wallet/charge', { amountCents }))).balance;
}

function saveAs(url: string, filename: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

/** Original, uncropped PDF. */
export const downloadOriginal = (label: StoredLabel) => saveAs(`${API_BASE}/labels/${label.id}/pdf`, label.filename);

/** Prints a stored label on the CUPS printer from the settings. */
export async function printLabel(id: string): Promise<void> {
  await json(await post(`/labels/${id}/print`));
}

/** Downloads the PDF cropped to the settings' margins. */
export async function downloadLabel(id: string): Promise<void> {
  const response = await fetch(`${API_BASE}/labels/${id}/pdf?cropped=1`);
  if (!response.ok) await json(response);
  const url = URL.createObjectURL(await response.blob());
  saveAs(url, `label-${id}.pdf`);
  URL.revokeObjectURL(url);
}

/** Portokasse balance in cents (forces a token refresh server-side). */
export async function getWalletBalance(): Promise<number | null> {
  return (await json<{ balance?: number | null }>(await post('/wallet/balance'))).balance ?? null;
}

export interface PaketProduct {
  productId: string;
  insurance: string | null;
  name: string;
  price: number;
}

/** null = DHL catalog unavailable */
export async function getPaketProducts(country: string): Promise<PaketProduct[] | null> {
  const response = await fetch(`${API_BASE}/paket/products?country=${encodeURIComponent(country)}`);
  if (response.status === 502) return null;
  return (await json<{ products: PaketProduct[] }>(response)).products;
}

export async function createPaketOrder(params: { productId: string; insurance: string | null; receiver: DhlAddress; recipientAddress: string }): Promise<{ payUrl: string }> {
  return json(await post('/paket/orders', params));
}

/** Warenkorb-Nr from DHL's thank-you page → label, when the confirmation mail doesn't come. */
export async function submitPaketCart(cartId: string): Promise<{ status: string; state?: string; orderId?: string; reason?: string; error?: string }> {
  return json(await post(`/paket/carts/${encodeURIComponent(cartId)}`));
}

/** DHL tracking status, absent until DHL knows the number */
export interface TrackingRef {
  id: string;
  url: string;
  statusCode?: 'pre-transit' | 'transit' | 'delivered' | 'failure' | 'unknown';
  status?: string | null;
  statusAt?: string;
}

export interface IntakeOrder {
  id: string;
  source: 'cm' | 'ui';
  at: string;
  status: string;
  buyer?: string;
  summary?: string;
  productName?: string;
  /** The order's letter */
  label?: { id: string; orderIds: string[]; refunded: boolean };
  recipientAddress?: string;
  items: string[];
  note?: string;
  /** Skipped CM order whose address can be edited and sent through again */
  fixable?: boolean;
  tracking: TrackingRef[];
  payUrl?: string;
  price?: number | null;
  carts?: number;
}

export async function fixAddress(orderId: string, addressLines: string[]): Promise<{ status: string }> {
  return json(await post(`/ship/${encodeURIComponent(orderId)}/address`, { addressLines }));
}

export interface Intake { dryRun: boolean; orders: IntakeOrder[] }

export interface TrackedShipment {
  key: string;
  kind: 'letter' | 'parcel';
  at: string;
  buyer?: string;
  flag?: string;
  recipient?: string;
  productName?: string;
  status: string;
  payUrl?: string;
  tracking: TrackingRef[];
}

export async function markTrackedDone(key: string): Promise<void> {
  await json(await post(`/tracked/${encodeURIComponent(key)}/done`));
}
