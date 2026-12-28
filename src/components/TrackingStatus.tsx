import { TrackingRef } from '@/services/labelService';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { when } from '@/lib/when';

const COLOR: Record<NonNullable<TrackingRef['statusCode']>, string> = {
  delivered: 'text-[#a3be8c] border-[#a3be8c]/40',
  transit: 'text-primary border-primary/40',
  'pre-transit': 'text-muted-foreground border-border',
  unknown: 'text-muted-foreground border-border',
  failure: 'text-destructive border-destructive/40',
};

/** DHL status pill + time; full DHL text on hover, and inline when `detail` */
export function TrackingStatus({ tracking, detail }: { tracking: TrackingRef; detail?: boolean }) {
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
