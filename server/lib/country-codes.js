// Country names (German, English, native) → ISO 3166-1 alpha-3, the only format the DHL API accepts. Shared with the
// frontend (src/lib/countryCodes.ts).

// ISO3: ISO2, then spellings beside the German and English names Intl knows
export const COUNTRIES = {
  ALB: ['AL', 'shqipëria', 'shqiperia', 'republika e shqipërisë', 'republika e shqiperise'],
  AND: ['AD', 'principat d’andorra', 'principat d andorra', 'principat de andorra', 'fürstentum andorra', 'fuerstentum andorra'],
  AUT: ['AT', 'oesterreich', 'republik österreich', 'republik oesterreich'],
  BEL: ['BE', 'belgië', 'belgie', 'belgique'],
  BGR: ['BG', 'българия', 'balgariya'],
  BIH: ['BA', 'bosnia and herzegovina', 'bosna i hercegovina', 'bosna i herzegovina', 'босна и херцеговина', 'bosnien'],
  BLR: ['BY', 'беларусь', 'bjelarus', 'weißrussland', 'weissrussland'],
  CHE: ['CH', 'suisse', 'svizzera', 'svizra', 'schweizerische eidgenossenschaft'],
  CYP: ['CY', 'κύπρος', 'kypros', 'kıbrıs', 'kibris'],
  CZE: ['CZ', 'czech republic', 'česko', 'cesko', 'česká republika', 'ceska republika'],
  DEU: ['DE', 'bundesrepublik deutschland', 'alemania', 'allemagne', 'germania'],
  DNK: ['DK', 'danmark', 'kongeriget danmark', 'daenemark'],
  ESP: ['ES', 'españa', 'espana', 'reino de españa', 'reino de espana'],
  EST: ['EE', 'eesti', 'eesti vabariik'],
  FIN: ['FI', 'suomi'],
  FRA: ['FR', 'république française', 'republique francaise'],
  GBR: ['GB', 'uk', 'great britain', 'britain', 'united kingdom of great britain and northern ireland', 'großbritannien', 'grossbritannien', 'vereinigtes koenigreich', 'england', 'scotland', 'wales', 'northern ireland'],
  GRC: ['GR', 'ελλάδα', 'ellas', 'hellas', 'ellada'],
  HRV: ['HR', 'hrvatska', 'republika hrvatska'],
  HUN: ['HU', 'magyarország', 'magyarorszag'],
  IRL: ['IE', 'éire', 'eire'],
  ISL: ['IS', 'ísland'],
  ITA: ['IT', 'italia', 'repubblica italiana'],
  LIE: ['LI', 'fürstentum liechtenstein', 'fuerstentum liechtenstein'],
  LTU: ['LT', 'lietuva'],
  LUX: ['LU', 'lëtzebuerg', 'letzebuerg'],
  LVA: ['LV', 'latvija'],
  MCO: ['MC', 'principauté de monaco', 'principaute de monaco', 'fürstentum monaco', 'fuerstentum monaco'],
  MDA: ['MD', 'republic of moldova', 'republica moldova', 'moldau'],
  MKD: ['MK', 'македонија', 'makedonija', 'republic of north macedonia', 'macedonia'],
  MLT: ['MT', 'repubblika ta’ malta', 'repubblika ta malta'],
  MNE: ['ME', 'crna gora', 'црна гора'],
  NLD: ['NL', 'nederland', 'holland', 'the netherlands'],
  NOR: ['NO', 'norge', 'noreg'],
  POL: ['PL', 'polska', 'rzeczpospolita polska'],
  PRT: ['PT', 'república portuguesa', 'republica portuguesa'],
  ROU: ['RO', 'românia', 'rumanien', 'rumaenien'],
  RUS: ['RU', 'russian federation', 'россия', 'rossiya'],
  SMR: ['SM', 'repubblica di san marino'],
  SRB: ['RS', 'srbija', 'србија'],
  SVK: ['SK', 'slovensko', 'slovenská republika', 'slovenska republika'],
  SVN: ['SI', 'slovenija'],
  SWE: ['SE', 'sverige', 'konungariket sverige'],
  TUR: ['TR', 'turkey', 'turkiye', 'republic of türkiye', 'republic of turkiye', 'tuerkei'],
  UKR: ['UA', 'україна', 'ukrayina', 'ukraina'],
  VAT: ['VA', 'holy see', 'stato della città del vaticano', 'stato della citta del vaticano', 'heiliger stuhl', 'vatican'],
  USA: ['US', 'amerika', 'united states of america', 'america'],
  CAN: ['CA'],
  MEX: ['MX', 'méxico'],
  BRA: ['BR', 'brasil'],
  ARG: ['AR'],
  CHL: ['CL'],
  AUS: ['AU'],
  NZL: ['NZ', 'aotearoa'],
  JPN: ['JP', '日本'],
  CHN: ['CN', '中国'],
  KOR: ['KR', 'suedkorea', 'korea'],
  IND: ['IN'],
  SGP: ['SG'],
  THA: ['TH'],
  VNM: ['VN'],
  IDN: ['ID'],
  MYS: ['MY'],
  PHL: ['PH'],
  ZAF: ['ZA', 'suedafrika'],
  EGY: ['EG', 'aegypten'],
  MAR: ['MA'],
  TUN: ['TN'],
  ISR: ['IL', 'ישראל'],
  ARE: ['AE', 'vae', 'uae', 'dubai', 'emirates'],
  SAU: ['SA', 'saudi arabien'],
};

// DHL's catalog prices EU destinations under the region id "EU" (no member list in the API)
export const EU_ISO3 = new Set(['AUT', 'BEL', 'BGR', 'HRV', 'CYP', 'CZE', 'DNK', 'EST', 'FIN', 'FRA', 'GRC', 'HUN', 'IRL', 'ITA', 'LVA', 'LTU', 'LUX', 'MLT', 'NLD', 'POL', 'PRT', 'ROU', 'SVK', 'SVN', 'ESP', 'SWE']);

const germanNames = new Intl.DisplayNames('de', { type: 'region' });
const englishNames = new Intl.DisplayNames('en', { type: 'region' });
const CODE_OF = new Map(Object.entries(COUNTRIES).flatMap(([iso3, [iso2, ...spellings]]) =>
  [iso3, iso2, germanNames.of(iso2), englishNames.of(iso2), ...spellings].map(name => [name.toLowerCase(), iso3])));

/** Country name (German, English, native), ISO2 or ISO3 → ISO3, null if unknown. */
export const getCountryCode = country => CODE_OF.get((country || '').toLowerCase().trim()) ?? null;

/** ISO3 → German name; getCountryCode reads it back. */
export const countryName = iso3 => germanNames.of(COUNTRIES[iso3][0]);

/** ISO3 → flag emoji (regional indicator pair), '' if unknown. */
export function countryFlag(iso3) {
  const a2 = COUNTRIES[iso3]?.[0];
  return a2 ? String.fromCodePoint(...[...a2].map(c => 0x1f1a5 + c.charCodeAt(0))) : '';
}
