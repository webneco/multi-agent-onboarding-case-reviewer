/** Small, dependency free text helpers shared by agents. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return 1 - prev[b.length]! / Math.max(a.length, b.length);
}

const ORG: Record<string, string> = { pvt: 'private', ltd: 'limited', co: 'company', inc: 'incorporated' };

/** Order independent person name: "Joshi, Meera" equals "Meera Joshi". */
export function personTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[.,'"]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort();
}

export type MatchStatus = 'match' | 'variance' | 'mismatch';

export function comparePerson(a: string, b: string): { status: MatchStatus; similarity: number } {
  const ta = personTokens(a);
  const tb = personTokens(b);
  if (ta.join(' ') === tb.join(' ')) return { status: 'match', similarity: 1 };
  // Initials and dropped middle names count as a variance, not a mismatch (either side may be the abbreviated one).
  const covers = (short: string[], long: string[]) => short.every((t) => long.some((u) => u === t || (t.length === 1 && u.startsWith(t))));
  const compatible = covers(ta, tb) || covers(tb, ta);
  const sim = similarity(ta.join(' '), tb.join(' '));
  if (compatible) return { status: 'variance', similarity: Math.max(sim, 0.85) };
  if (sim >= 0.85) return { status: 'variance', similarity: sim };
  return { status: 'mismatch', similarity: sim };
}

export function normalizeOrg(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.,'"]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => ORG[t] ?? t)
    .join(' ');
}

export function compareOrg(a: string, b: string): { status: MatchStatus; similarity: number } {
  const na = normalizeOrg(a);
  const nb = normalizeOrg(b);
  if (na === nb) return { status: 'match', similarity: 1 };
  const sim = similarity(na, nb);
  return { status: sim >= 0.9 ? 'variance' : 'mismatch', similarity: sim };
}

const ADDR: Record<string, string> = { rd: 'road', st: 'street', ave: 'avenue', apt: 'apartment', flr: 'floor' };
export function normalizeAddress(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[.,;:#/\-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => ADDR[t] ?? t);
}

export function compareAddress(declared: string, observed: string): { status: MatchStatus; similarity: number } {
  const a = normalizeAddress(declared);
  const b = normalizeAddress(observed);
  const sa = new Set(a);
  const sb = new Set(b);
  const diff = [...a.filter((t) => !sb.has(t)), ...b.filter((t) => !sa.has(t))];
  const sim = similarity(a.join(' '), b.join(' '));
  // Numbers (flat, house, postcode) must appear in the same order: as sets, "Flat 2, 12 X Road" equals "Flat 12, 2 X Road".
  const numbers = (t: string[]) => t.filter((x) => /\d/.test(x)).join(' ');
  if (numbers(a) !== numbers(b)) return { status: 'mismatch', similarity: sim };
  if (diff.length === 0) return { status: 'match', similarity: 1 };
  // Any differing number (house number, postcode) is a mismatch, whatever the overall similarity.
  if (diff.some((t) => /\d/.test(t))) return { status: 'mismatch', similarity: sim };
  return { status: sim >= 0.8 ? 'variance' : 'mismatch', similarity: sim };
}

export const daysBetween = (fromIso: string, toIso: string) => Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86400000);

/** Whole years between a YYYY-MM-DD date of birth and the business date (negative when the birth date is later). */
export function ageOn(dateOfBirth: string, asOf: string): number {
  const [by, bm, bd] = [Number(dateOfBirth.slice(0, 4)), Number(dateOfBirth.slice(5, 7)), Number(dateOfBirth.slice(8, 10))];
  const [y, m, d] = [Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)), Number(asOf.slice(8, 10))];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}
