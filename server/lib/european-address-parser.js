// Free-text European address → fields. Heuristic: country line, postcode + city line, name first, street by number / suffix.
// Plain ESM without Node imports: the frontend bundles it.
import { getCountryCode, countryName } from './country-codes.js';

// ============================================================
// POSTAL CODE PATTERNS BY COUNTRY
// ============================================================

const ZIP_PATTERNS = {
  // Ireland: Eircode - 3 alphanumeric + space + 4 alphanumeric (A65 F4E2, D01 F5P2)
  irish: { pattern: /\b([A-Z]\d[\dWX]\s?[A-Z\d]{4})\b/i, country: 'Irland' },
  
  // UK: Complex alphanumeric (SW1A 1AA, M1 1AA, B1 1AA)
  uk: { pattern: /\b([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\b/i, country: 'Vereinigtes Königreich' },
  
  // Netherlands: 4 digits + 2 letters (1234 AB or 1234AB)
  dutch: { pattern: /\b(\d{4}\s?[A-Z]{2})(?!\p{L})/iu, country: 'Niederlande' },
  
  // Poland: 2 digits-3 digits (00-000)
  polish: { pattern: /\b(\d{2}-\d{3})\b/, country: 'Polen' },
  
  // Portugal: 4 digits-3 digits (1000-001)
  portuguese: { pattern: /\b(\d{4}-\d{3})\b/, country: 'Portugal' },
  
  // Latvia: LV-4 digits (LV-1050)
  latvian: { pattern: /\b(LV-\d{4})\b/i, country: 'Lettland' },
  
  // Lithuania: LT-5 digits (LT-01100)
  lithuanian: { pattern: /\b(LT-\d{5})\b/i, country: 'Litauen' },
  
  // Malta: 3 letters + 4 digits (VLT 1000)
  maltese: { pattern: /\b([A-Z]{3}\s?\d{4})\b/i, country: 'Malta' },
  
  // Luxembourg: L-4 digits or just 4 digits (L-1471)
  luxembourg: { pattern: /\b(L-\d{4})\b/i, country: 'Luxemburg' },
  
  // Romania: 6 digits (010011)
  romanian: { pattern: /\b(\d{6})\b/, country: 'Rumänien' },
  
  // Greece/Sweden/Finland/Czech/Slovakia: 3+2 format with optional space (123 45)
  nordic_cz: { pattern: /\b(\d{3}\s\d{2})\b/, country: null }, // Ambiguous - need context
  
  // Germany/France/Italy/Spain/Croatia/Estonia: 5 digits (01234-99999)
  fiveDigit: { pattern: /\b(\d{5})\b/, country: null }, // Ambiguous
  
  // Austria/Switzerland/Belgium/Hungary/Bulgaria/Slovenia/Cyprus: 4 digits
  fourDigit: { pattern: /\b(\d{4})\b/, country: null }, // Ambiguous
  
  // Iceland: 3 digits (101-999) - unique in Europe
  icelandic: { pattern: /\b(\d{3})\b/, country: 'Island' },
};

// Order of pattern checking - most specific first
const ZIP_PATTERN_ORDER = [
  'irish', 'uk', 'dutch', 'polish', 'portuguese', 
  'latvian', 'lithuanian', 'maltese', 'luxembourg',
  'romanian', 'nordic_cz', 'fiveDigit', 'fourDigit', 'icelandic'
];

// ============================================================
// STREET SUFFIXES BY LANGUAGE
// ============================================================

const STREET_SUFFIXES = {
  // German
  de: ['straße', 'strasse', 'str', 'weg', 'platz', 'allee', 'gasse', 'ring', 'damm', 'ufer', 'chaussee', 'steig', 'hof', 'park'],
  // French
  fr: ['rue', 'avenue', 'boulevard', 'place', 'chemin', 'allée', 'allee', 'impasse', 'passage', 'quai', 'route', 'voie'],
  // Spanish/Catalan
  es: ['calle', 'avenida', 'plaza', 'paseo', 'carrer', 'carrera', 'camino', 'rambla', 'via', 'travesía', 'travesia'],
  // Italian
  it: ['via', 'viale', 'piazza', 'corso', 'vicolo', 'largo', 'piazzale', 'lungotevere', 'lungarno'],
  // Portuguese
  pt: ['rua', 'avenida', 'praça', 'praca', 'travessa', 'largo', 'alameda', 'estrada'],
  // Dutch/Flemish
  nl: ['straat', 'laan', 'weg', 'plein', 'gracht', 'kade', 'singel', 'steeg', 'dijk', 'dreef'],
  // Polish
  pl: ['ulica', 'ul', 'aleja', 'al', 'plac', 'skwer', 'rondo'],
  // Czech/Slovak
  cs: ['ulice', 'ul', 'náměstí', 'namesti', 'nám', 'nam', 'třída', 'trida', 'tř', 'tr'],
  // Hungarian
  hu: ['utca', 'u', 'út', 'ut', 'tér', 'ter', 'körút', 'korut', 'köz', 'koz', 'fasor'],
  // Romanian
  ro: ['strada', 'str', 'bulevardul', 'bd', 'piața', 'piata', 'calea', 'aleea', 'intrarea'],
  // Nordic (Swedish/Danish/Norwegian/Finnish)
  nordic: ['gatan', 'gata', 'vägen', 'vagen', 'väg', 'vag', 'gade', 'vej', 'veien', 'gate', 'plass', 'katu', 'tie', 'tori'],
  // Greek (transliterated)
  gr: ['odos', 'leoforos', 'plateia', 'odoς'],
  // Icelandic
  is: ['vegur', 'gata', 'stræti', 'straeti', 'braut', 'torg', 'götu', 'gotu'],
  // Bulgarian (transliterated + Cyrillic)
  bg: ['ulitsa', 'ul', 'bulevard', 'bul', 'ploshtad', 'pl', 'улица', 'ул', 'булевард', 'бул', 'площад', 'пл'],
  // Baltic (Estonian/Latvian/Lithuanian)
  baltic: ['tänav', 'tanav', 'tee', 'iela', 'bulvāris', 'bulvaris', 'gatvė', 'gatve', 'prospektas', 'aikštė', 'aikste'],
  // Slavic (Croatian/Slovenian/Serbian)
  slavic: ['ulica', 'ul', 'cesta', 'trg', 'avenija', 'put'],
  // English
  en: ['street', 'st', 'road', 'rd', 'avenue', 'ave', 'lane', 'ln', 'drive', 'dr', 'way', 'court', 'ct', 'close', 'crescent', 'terrace', 'place', 'square']
};

const SUFFIXES = [...new Set(Object.values(STREET_SUFFIXES).flat())].join('|');
const STREET_SUFFIX = new RegExp(`\\b(?:${SUFFIXES})\\b|\\b(?:${SUFFIXES})\\s|(?:${SUFFIXES})$`, 'i');

// House number at the end ("Musterstraße 123 a", "1/2", "1-3") or at the start ("123a Main Street")
const HOUSE_NUMBER = /^.+?\s+\d+(?:[/-]\d+)?\s?[a-zA-Z]?$|^\d+\s?[a-zA-Z]?\s+.+$/;

// c/o, zu Händen, flat, floor, building, P.O. box (de, en, fr, it, es)
const ADDITIONAL_LINE = new RegExp(`^(?:${[
  'c/o\\s', 'z\\.?\\s?h\\.?\\s', 'attn', 'attention',
  'app\\.?\\s', 'apt\\b', '(?:apartment|appartement|appt|lgh|lägenhet)\\b', '(?:app?t?|wohnung|unit|suite|#)\\s*\\.?\\s*\\d',
  '(?:wohnung|whg|etage|stock|floor)\\b', '[oued]g\\s*$', '\\d+\\.\\s*(?:og|etage|stock|floor)',
  'postfach\\s', 'p\\.?\\s?o\\.?\\s?box', 'boîte\\s+postale', 'casella\\s+postale', 'apartado\\b',
  '(?:unit|suite|building|gebäude|bâtiment|edificio)\\s', '(?:ste|bldg)\\.?\\s',
].join('|')})`, 'i');

// ============================================================
// MAIN PARSER FUNCTION
// ============================================================

/**
 * Parse a European address string into structured components.
 * @param {string} rawAddress - The raw address string (can be multi-line)
 * @returns {Object} Parsed address with name, additionalName, street, addressLine2, zip, city, country, warnings
 */
export function parseAddress(rawAddress) {
  const result = {
    name: '',
    additionalName: '',
    street: '',
    addressLine2: '',
    zip: '',
    city: '',
    country: 'Deutschland',
    warnings: []
  };

  if (!rawAddress || typeof rawAddress !== 'string') {
    result.warnings.push('Empty or invalid input');
    return result;
  }

  // Split into lines and clean up
  const lines = rawAddress
    .split(/[\n\r]+/)
    .map(line => line.trim())
    .filter(line => line.length > 0);

  if (lines.length === 0) {
    result.warnings.push('No address lines found');
    return result;
  }

  let countryExplicit = false;

  // ============ STEP 1: Detect explicit country (last line) ============
  let countryLineIndex = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const detected = getCountryCode(lines[i]);
    if (detected) {
      result.country = countryName(detected);
      countryLineIndex = i;
      countryExplicit = true;
      break;
    }
  }

  // Remove country line if it was standalone
  const workingLines = countryLineIndex >= 0 
    ? lines.filter((_, i) => i !== countryLineIndex)
    : [...lines];

  // ============ STEP 2: Find ZIP + City ============
  let zipCityLineIndex = -1;
  for (let i = workingLines.length - 1; i >= 0; i--) {
    const zipCity = extractZipAndCity(workingLines[i], countryExplicit ? result.country : null);
    if (zipCity.zip) {
      result.zip = zipCity.zip;
      result.city = zipCity.city;
      zipCityLineIndex = i;
      
      // Infer country from ZIP pattern if not explicitly provided
      if (!countryExplicit && zipCity.inferredCountry) {
        result.country = zipCity.inferredCountry;
        result.warnings.push(`Country inferred from postal code format (${zipCity.patternName})`);
      }
      break;
    }
  }

  if (!result.zip) {
    result.warnings.push('No postal code detected');
  }

  // Remove zip+city line from working set
  const remainingLines = zipCityLineIndex >= 0
    ? workingLines.filter((_, i) => i !== zipCityLineIndex)
    : workingLines;

  // ============ STEP 3: Identify name (first line) ============
  result.name = remainingLines[0] ?? '';

  // ============ STEP 4: Find street line ============
  // "Apt 4" also ends in a number: such a line is the street only when no other line can be
  const streetLines = remainingLines.map((_, i) => i).slice(1).filter(i => looksLikeStreet(remainingLines[i]));
  let streetLineIndex = streetLines.find(i => !isAdditionalLine(remainingLines[i])) ?? streetLines[0] ?? -1;
  if (streetLineIndex !== -1) {
    result.street = remainingLines[streetLineIndex].replace(/\s+/g, ' ');
  }

  // If no obvious street found, use the last remaining line (before zip/city)
  if (streetLineIndex === -1 && remainingLines.length > 1) {
    const lastLine = remainingLines[remainingLines.length - 1];
    if (!isAdditionalLine(lastLine)) {
      result.street = lastLine.replace(/\s+/g, ' ');
      streetLineIndex = remainingLines.length - 1;
    }
  }

  // ============ STEP 5: Categorize remaining lines ============
  for (let i = 1; i < remainingLines.length; i++) {
    if (i === streetLineIndex) continue;
    
    const line = remainingLines[i];
    // Before the street: company; flat, floor and what follows the street: second line
    const field = !isAdditionalLine(line) && (i < streetLineIndex || streetLineIndex === -1) ? 'additionalName' : 'addressLine2';
    result[field] = add(result[field], line);
  }

  return result;
}

// ============================================================
// HELPER FUNCTIONS
// ============================================================

/**
 * Extract zip code and city from a line, with country inference
 */
function extractZipAndCity(line, explicitCountry) {
  const result = { zip: '', city: '', patternName: null, inferredCountry: null };
  
  for (const patternName of ZIP_PATTERN_ORDER) {
    // "7100 La Louvière", "9021 Győr": two letters after four digits are a postcode only in the Netherlands
    if (patternName === 'dutch' && explicitCountry && explicitCountry !== 'Niederlande') continue;
    const { pattern, country } = ZIP_PATTERNS[patternName];
    const match = line.match(pattern);
    if (match) {
      result.zip = match[1].toUpperCase().replace(/\s+/g, ' ');
      result.patternName = patternName;
      result.inferredCountry = country;
      
      // Extract city (usually after zip, sometimes before)
      const afterZip = line.substring(line.indexOf(match[0]) + match[0].length).trim();
      const beforeZip = line.substring(0, line.indexOf(match[0])).trim();
      
      result.city = afterZip || beforeZip;
      result.city = result.city.replace(/^[,\s]+|[,\s]+$/g, '');
      break;
    }
  }

  return result;
}

const looksLikeStreet = line => /\d/.test(line) && (STREET_SUFFIX.test(line) || HOUSE_NUMBER.test(line));
const isAdditionalLine = line => ADDITIONAL_LINE.test(line);
const add = (text, line) => text ? `${text}, ${line}` : line;
