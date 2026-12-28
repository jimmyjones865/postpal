// Address type, parse and format
export { parseAddress } from '../../server/lib/european-address-parser.js';

export interface ParsedAddress {
  name: string;           // First & last name
  additionalName: string; // Optional: company name, c/o, etc. (between name and street)
  street: string;         // Street & house number
  addressLine2: string;   // Optional: apartment, floor, etc. (between street and zip)
  zip: string;            // Postal code
  city: string;           // City name
  country: string;        // Country
  warnings: string[];     // Parsing warnings/issues
}

/** Fields as the API takes them; country = ISO3. */
export const toReceiver = (p: ParsedAddress, country: string) => ({
  name: p.name,
  additionalName: p.additionalName || undefined,
  addressLine1: p.street,
  addressLine2: p.addressLine2 || undefined,
  postalCode: p.zip,
  city: p.city,
  country,
});

export function formatParsedAddress(parsed: ParsedAddress): string {
  const lines: string[] = [];
  
  if (parsed.name) lines.push(parsed.name);
  if (parsed.additionalName) lines.push(parsed.additionalName);
  if (parsed.street) lines.push(parsed.street);
  if (parsed.addressLine2) lines.push(parsed.addressLine2);
  if (parsed.zip || parsed.city) {
    lines.push(`${parsed.zip} ${parsed.city}`.trim());
  }
  if (parsed.country && parsed.country !== 'Deutschland') {
    lines.push(parsed.country);
  }
  
  return lines.join('\n');
}
