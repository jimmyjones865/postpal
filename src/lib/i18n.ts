import strings from '@/locales/de.json';

/** UI string by key; {name} in it is replaced from params. Unknown key → the key. */
export function t(key: string, params: Record<string, string | number> = {}): string {
  const text = (strings as Record<string, string>)[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (match, name) => String(params[name] ?? match));
}
