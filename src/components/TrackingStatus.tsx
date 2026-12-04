import { TrackingRef } from '@/services/labelService';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';

const COLOR: Record<NonNullable<TrackingRef['statusCode']>, string> = {
  delivered: 'text-[#a3be8c] border-[#a3be8c]/40',
  transit: 'text-primary border-primary/40',
  'pre-transit': 'text-muted-foreground border-border',
  unknown: 'text-muted-foreground border-border',
  failure: 'text-destructive border-destructive/40',
};

// DHL sends local time without a zone for some services; the browser reads that as local time, which is Berlin here
const when = (iso: string) => new Date(iso).toLocaleString('de-DE', {
  timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** DHL status pill + time; full DHL text on hover, and inline when `detail` */
export function TrackingStatus({ tracking, detail }: { tracking: TrackingRef; detail?: boolean }) {
  const { t } = useTranslation();
  if (!tracking.statusCode) return null;
  return (
    <span className="flex items-center gap-2 min-w-0 text-xs" title={tracking.status ?? undefined}>
      <span className={cn('px-1.5 py-0.5 rounded border font-mono whitespace-nowrap', COLOR[tracking.statusCode])}>
        {t(`trackingStatus.${tracking.statusCode}`)}
      </span>
      {tracking.statusAt && <span className="font-mono text-muted-foreground whitespace-nowrap">{when(tracking.statusAt)}</span>}
      {detail && tracking.status && <span className="text-muted-foreground truncate">{tracking.status}</span>}
    </span>
  );
}
