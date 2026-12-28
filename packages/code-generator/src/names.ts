/** Layer names are free text in any language; code needs plain identifiers. */
export function nameWords(s: string): string[] {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').normalize('NFKD').replace(/[^\x00-\x7f]/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
}
const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
export const pascal = (s: string, fallback: string) => { const n = nameWords(s).map(cap).join(''); return /^[A-Za-z]/.test(n) ? n : `${fallback}${n}`; };
export const kebab = (s: string, fallback: string) => { const n = nameWords(s).slice(0, 4).join('-'); return /^[a-z]/.test(n) ? n : n ? `${fallback}-${n}` : fallback; };
/** A component's name as the project writes its files. */
export const fileName = (name: string, how: 'pascal' | 'camel' | 'kebab') => (how === 'pascal' ? name : how === 'camel' ? name.replace(/^[A-Z]+(?=[A-Z][a-z]|$)|^[A-Z]/, (c) => c.toLowerCase()) : nameWords(name).join('-'));
export const camel = (kebabName: string) => kebabName.replace(/-+([a-z0-9])/g, (_, c: string) => c.toUpperCase());
