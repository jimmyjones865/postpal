import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ParsedAddress } from '@/lib/address';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';

interface ParsedAddressEditorProps {
  parsed: ParsedAddress;
  onChange: (parsed: ParsedAddress) => void;
}

export function ParsedAddressEditor({ parsed, onChange }: ParsedAddressEditorProps) {
  const { t } = useTranslation();
  const hasBothOptionalLines = Boolean(parsed.additionalName.trim() && parsed.addressLine2.trim());
  const handleFieldChange = (field: keyof ParsedAddress, value: string) => onChange({ ...parsed, [field]: value });

  return (
    <div className="space-y-2">
      {parsed.name && parsed.warnings.length > 0 && (
        <div className="flex items-start gap-2 p-2 bg-muted border border-border rounded text-muted-foreground text-xs">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            {parsed.warnings.map(warning => <div key={warning}>{warning}</div>)}
          </div>
        </div>
      )}

      {/* Warning if both optional lines are filled */}
      {hasBothOptionalLines && (
        <div className="flex items-center gap-2 p-2 bg-muted border border-border rounded text-muted-foreground text-xs">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <span>{t('validation.onlyFourLinesAllowed')}</span>
        </div>
      )}

      {/* Line 1: Name (required) */}
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">{t('address.name')}</Label>
        <Input
          value={parsed.name}
          onChange={(e) => handleFieldChange('name', e.target.value)}
          placeholder={t('address.namePlaceholder')}
          className="h-8 text-sm font-mono"
        />
      </div>

      {/* Line 2: Additional Name (optional - Company, c/o) */}
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">{t('address.company')} <span className="opacity-50">{t('address.optional')}</span></Label>
        <Input
          value={parsed.additionalName}
          onChange={(e) => handleFieldChange('additionalName', e.target.value)}
          placeholder={t('address.companyPlaceholder')}
          className={`h-8 text-sm font-mono ${hasBothOptionalLines ? 'border-amber-500/50' : ''}`}
        />
      </div>

      {/* Line 3: Street & Number (required) */}
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">{t('address.street')}</Label>
        <Input
          value={parsed.street}
          onChange={(e) => handleFieldChange('street', e.target.value)}
          placeholder={t('address.streetPlaceholder')}
          className="h-8 text-sm font-mono"
        />
      </div>

      {/* Line 4: Address Line 2 (optional - Apt, Floor) */}
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">{t('address.apt')} <span className="opacity-50">{t('address.optional')}</span></Label>
        <Input
          value={parsed.addressLine2}
          onChange={(e) => handleFieldChange('addressLine2', e.target.value)}
          placeholder={t('address.aptPlaceholder')}
          className={`h-8 text-sm font-mono ${hasBothOptionalLines ? 'border-amber-500/50' : ''}`}
        />
      </div>

      {/* Line 5: ZIP & City (required) */}
      <div className="grid grid-cols-[100px_1fr] gap-2">
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">{t('address.zip')}</Label>
          <Input
            value={parsed.zip}
            onChange={(e) => handleFieldChange('zip', e.target.value)}
            placeholder={t('address.zipPlaceholder')}
            className="h-8 text-sm font-mono"
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">{t('address.city')}</Label>
          <Input
            value={parsed.city}
            onChange={(e) => handleFieldChange('city', e.target.value)}
            placeholder={t('address.cityPlaceholder')}
            className="h-8 text-sm font-mono"
          />
        </div>
      </div>

      {/* Line 6: Country (required, defaults to Deutschland) */}
      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">{t('address.country')}</Label>
        <Input
          value={parsed.country}
          onChange={(e) => handleFieldChange('country', e.target.value)}
          placeholder={t('address.countryPlaceholder')}
          className="h-8 text-sm font-mono"
        />
      </div>
    </div>
  );
}
