import { useState } from 'react';
import { History, Printer, Trash2, RefreshCw, Calendar, Package, Copy, ExternalLink, Undo2, ArrowUpCircle, Link2 } from 'lucide-react';
import { copyToClipboard } from '@/lib/clipboard';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { StoredLabel, Upgrade, orderIdsOf, printLabel, getLabelPdfUrl } from '@/services/labelService';
import { PrinterConfig } from '@/types/shipping';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { language } from '@/lib/i18n';

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60]];
function timeAgo(iso: string) {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const [unit, sec] = UNITS.find(([, sec]) => Math.abs(s) >= sec) ?? ['second', 1];
  return new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(Math.round(s / sec), unit);
}

interface LabelHistoryProps {
  labels: StoredLabel[];
  isLoading: boolean;
  error: string | null;
  onRefresh: () => void;
  onDelete: (id: string) => Promise<void>;
  onRefund: (id: string) => Promise<void>;
  onCheckRefund: (id: string) => Promise<StoredLabel>;
  onLink: (id: string, orderIds: string) => Promise<void>;
  onUpgrade: (u: Upgrade) => void;
  printerConfig: PrinterConfig;
  trackedCodes: Set<string>;
}

/** CM order numbers of a stored letter; server checks the buyer, reason shown inline. */
function LinkForm({ label, onLink, onDone }: { label: StoredLabel; onLink: LabelHistoryProps['onLink']; onDone: () => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(orderIdsOf(label).join(', '));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onLink(label.id, text);
      toast.success(t('order.linked'));
      onDone();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={send} className="space-y-1">
      <div className="flex gap-2 max-w-sm">
        <Input value={text} onChange={e => setText(e.target.value)} aria-label={t('order.field')} placeholder="1321572540" className="h-9 font-mono" autoFocus />
        <Button size="sm" className="h-9" disabled={busy || !text.trim()}>{t('order.link')}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('order.field')}</p>
      {problem && <p className="text-xs text-destructive">{problem}</p>}
    </form>
  );
}

export function LabelHistory({ labels, isLoading, error, onRefresh, onDelete, onRefund, onCheckRefund, onLink, onUpgrade, printerConfig, trackedCodes }: LabelHistoryProps) {
  const { t } = useTranslation();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [refundingId, setRefundingId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'refund' | 'delete'; label: StoredLabel } | null>(null);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handlePrint = async (label: StoredLabel) => {
    setPrintingId(label.id);
    try {
      await printLabel(label.id, printerConfig);
    } catch (err) {
      toast.error(t('toast.printFailed'), { description: err instanceof Error ? err.message : t('toast.printFailedDesc') });
    } finally {
      setPrintingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setConfirm(null);
    setDeletingId(id);
    try {
      await onDelete(id);
    } catch {
      toast.error(t('toast.deleteFailed'));
    } finally {
      setDeletingId(null);
    }
  };

  const handleRefund = async (label: StoredLabel) => {
    setConfirm(null);
    setRefundingId(label.id);
    try {
      await onRefund(label.id);
      toast.success(t('toast.refundRequested'));
    } catch (err) {
      toast.error(t('toast.refundFailed'), { description: err instanceof Error ? err.message : undefined });
    } finally {
      setRefundingId(null);
    }
  };

  const handleCheckRefund = async (id: string) => {
    setCheckingId(id);
    try {
      const updated = await onCheckRefund(id);
      if (updated.refund?.state === 'open') toast.info(t('toast.refundStillOpen'));
    } catch (err) {
      toast.error(t('toast.refundCheckFailed'), { description: err instanceof Error ? err.message : undefined });
    } finally {
      setCheckingId(null);
    }
  };

  const handleDownload = (label: StoredLabel) => {
    const url = getLabelPdfUrl(label.id);
    const a = document.createElement('a');
    a.href = url;
    a.download = label.filename;
    a.click();
  };

  const handleCopyId = async (id: string, labelId: string) => {
    const success = await copyToClipboard(id);
    if (success) {
      setCopiedId(labelId);
      toast.success(t('toast.copiedToClipboard'));
      setTimeout(() => setCopiedId(null), 300);
    } else {
      toast.error(t('toast.copyFailed'));
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-48 text-muted-foreground">
        <RefreshCw className="w-4 h-4 animate-spin mr-2" />
        {t('history.loadingHistory')}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-48 text-muted-foreground gap-2">
        <p>{error}</p>
        <Button variant="outline" size="sm" onClick={onRefresh}>
          <RefreshCw className="w-4 h-4 mr-2" />
          {t('history.retry')}
        </Button>
      </div>
    );
  }

  if (labels.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-48 text-muted-foreground gap-2">
        <History className="w-8 h-8 opacity-50" />
        <p>{t('history.noLabels')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{t('history.labels', { count: labels.length })}</span>
        <Button variant="ghost" size="sm" onClick={onRefresh}>
          <RefreshCw className="w-3 h-3" />
        </Button>
      </div>
      
      <ScrollArea className="h-[400px]">
        <div className="space-y-2 pr-4">
          {labels.map((label) => (
            <div
              key={label.id}
              className="bg-muted/50 border border-border rounded-lg p-3 space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground mb-1">
                    <Package className="w-3 h-3" />
                    <span className="font-medium">{label.productName}</span>
                    {orderIdsOf(label).length > 0 && <span className="font-mono">· CM {orderIdsOf(label).join(', ')}</span>}
                    {label.refund?.state === 'refunded' && <span className="text-accent-foreground">· {t('history.refunded')}</span>}
                    {label.refund?.state === 'rejected' && <span className="text-destructive">· {t('history.refundRejected')}</span>}
                    {label.refund && (!label.refund.state || label.refund.state === 'open') && (
                      <span className="flex items-center gap-1 text-accent-foreground">
                        · {t('history.refundRequested')}
                        <button
                          type="button"
                          className="p-0.5 hover:text-foreground disabled:opacity-50"
                          onClick={() => handleCheckRefund(label.id)}
                          disabled={checkingId === label.id}
                          title={t('history.checkRefund')}
                          aria-label={t('history.checkRefund')}
                        >
                          <RefreshCw className={cn('w-3 h-3', checkingId === label.id && 'animate-spin')} />
                        </button>
                      </span>
                    )}
                  </div>
                  <pre className="text-xs whitespace-pre-wrap font-mono leading-relaxed">
                    {label.recipientAddress.trim()}
                  </pre>
                </div>
              </div>
              
              <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground pt-1 border-t border-border/50">
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1">
                    <Calendar className="w-3 h-3" />
                    {timeAgo(label.createdAt)}
                  </div>
                  {(label.trackId || label.voucherId) && (
                    <div className="flex items-center gap-1">
                      <button 
                        type="button"
                        onClick={() => handleCopyId(label.trackId || label.voucherId!, label.id)}
                        className={cn(
                          "font-mono hover:bg-muted px-1 rounded flex items-center gap-1 max-w-[220px]",
                          copiedId === label.id && "animate-flash"
                        )}
                        title="Click to copy ID"
                      >
                        <span className="truncate">
                          {label.trackId || label.voucherId}
                        </span>
                        <Copy className="w-3 h-3 flex-shrink-0" />
                      </button>
                      {(label.trackId || (label.voucherId && trackedCodes.has(label.productCode))) && (
                        <a
                          href={label.provider === 'dhl-paket'
                            ? `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${label.trackId}`
                            : `https://www.deutschepost.de/en/s/shipment-tracking.html?piececode=${label.trackId || label.voucherId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-primary"
                          title="Track shipment"
                        >
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  )}
                </div>
                
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {label.provider !== 'dhl-paket' && orderIdsOf(label).length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2"
                      onClick={() => onUpgrade({
                        labelId: label.id, orderIds: orderIdsOf(label), refunded: !!label.refund,
                        recipientAddress: label.recipientAddress, productName: label.productName,
                      })}
                    >
                      <ArrowUpCircle className="w-3 h-3 mr-1" />
                      {t('order.upgrade')}
                    </Button>
                  )}
                  {label.provider !== 'dhl-paket' && (!label.refund || label.refund.state === 'rejected') && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2"
                      onClick={() => setLinkingId(linkingId === label.id ? null : label.id)}
                      title={t('order.linkTitle')}
                      aria-label={t('order.linkTitle')}
                    >
                      <Link2 className="w-3 h-3" />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2"
                    onClick={() => handleDownload(label)}
                  >
                    {t('print.download')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2"
                    onClick={() => handlePrint(label)}
                    disabled={printingId === label.id}
                  >
                    <Printer className="w-3 h-3 mr-1" />
                    {t('print.print')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2"
                    onClick={() => setConfirm({ kind: 'delete', label })}
                    disabled={deletingId === label.id}
                    title={t('history.delete')}
                  >
                    <Trash2 className="w-3 h-3" />
                  </Button>
                  {label.voucherId && !label.refund && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-destructive hover:text-destructive"
                      onClick={() => setConfirm({ kind: 'refund', label })}
                      disabled={refundingId === label.id}
                      title={t('history.refund')}
                    >
                      <Undo2 className="w-3 h-3" />
                    </Button>
                  )}
                </div>
              </div>
              {linkingId === label.id && <LinkForm label={label} onLink={onLink} onDone={() => setLinkingId(null)} />}
            </div>
          ))}
        </div>
      </ScrollArea>
      <ConfirmDialog
        open={confirm !== null}
        destructive={confirm?.kind === 'refund'}
        title={t(confirm?.kind === 'delete' ? 'history.deleteTitle' : 'history.refundTitle')}
        description={confirm?.kind === 'delete'
          ? t('history.deleteConfirm')
          : t('history.refundConfirm', { id: confirm?.label.voucherId ?? '' })}
        confirmLabel={t(confirm?.kind === 'delete' ? 'history.delete' : 'history.refund')}
        cancelLabel={t('history.cancel')}
        onConfirm={() => {
          if (confirm?.kind === 'delete') handleDelete(confirm.label.id);
          else if (confirm) handleRefund(confirm.label);
        }}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
