/** Lists the fields of one source response by path, each with the format of its values and never the values themselves. */
import type { ShortdramasFieldFormat } from '../../shared/shortdramas.ts';

/** Keys whose short text values are the source's own labels or codes (tags, kinds, states), shown as they are so a label such as a 精品 mark can be found. */
const LABEL_KEY = /tag|label|type|status|level|mark|flag|badge|channel|tab|categor|genre|kind|biz|grade/i;
const LABEL_MAX = 16;
const TEXT_SHOWN = 20;
const MAX_PATHS = 400;
const MAX_DEPTH = 8;

type Entry = { types: Set<string>; seen: number; samples: string[]; label: boolean; lengths: number[] };

/** Masks digits after the first one; a single digit is kept, because small codes such as 1, 2, 3 are formats, not data. */
const maskNumber = (value: number): string => {
  if (!Number.isFinite(value)) return String(value);
  const [whole = '', fraction] = Math.abs(value).toString().split('.');
  const head = whole.length > 1 ? whole[0] + 'x'.repeat(whole.length - 1) : whole;
  return `${value < 0 ? '-' : ''}${head}${fraction === undefined ? '' : `.${'x'.repeat(fraction.length)}`}`;
};

/** Han characters become 某, Latin letters a, digits #; punctuation and spacing are kept so separators and patterns stay visible. */
const maskText = (value: string): string => {
  const chars = [...value];
  const masked = chars.slice(0, TEXT_SHOWN).map(char => /\p{Script=Han}/u.test(char) ? '某' : /[A-Za-z]/.test(char) ? 'a' : /\d/.test(char) ? '#' : char).join('');
  return chars.length > TEXT_SHOWN ? `${masked}…（共 ${chars.length} 字）` : masked;
};

const maskUrl = (value: string): string => {
  try {
    const url = new URL(value);
    const query = [...url.searchParams.keys()].map(key => `${key}=…`).join('&');
    return `${url.protocol}//${url.host}${url.pathname.replace(/\d+/g, '#')}${query ? `?${query}` : ''}`;
  } catch { return maskText(value); }
};

/**
 * The format of one scalar value: booleans and one-digit numbers as they are, other numbers with all but the first digit masked,
 * digit strings as their length, links as host and path with numbers masked, short label texts as they are, other texts masked character by character.
 */
export function maskValue(key: string, value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') return maskNumber(value);
  if (typeof value !== 'string') return typeof value;
  if (value === '') return '""';
  if (/^\d+$/.test(value)) return `"<${value.length} 位数字>"`;
  if (/^-?\d+\.\d+$/.test(value)) return `"${maskNumber(Number(value))}"`;
  if (/^https?:\/\//i.test(value)) return `"${maskUrl(value)}"`;
  if (LABEL_KEY.test(key) && [...value].length <= LABEL_MAX && !/\d{5,}/.test(value)) return JSON.stringify(value);
  return `"${maskText(value)}"`;
}

const kindOf = (value: unknown): string => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

/**
 * Walks a decoded response and lists every path with its value types, how many times it held a non-empty value and up to a few masked samples.
 * Array elements share the path `name[]`; label keys keep up to eight distinct values, other keys two.
 * @param response - The decoded response body.
 * @returns The paths in the order they were first met, at most 400.
 */
export function describeFields(response: unknown): ShortdramasFieldFormat[] {
  const entries = new Map<string, Entry>();
  const visit = (value: unknown, path: string, key: string, depth: number): void => {
    let entry = entries.get(path);
    if (!entry) {
      if (entries.size >= MAX_PATHS) return;
      entry = { types: new Set(), seen: 0, samples: [], label: LABEL_KEY.test(key), lengths: [] };
      entries.set(path, entry);
    }
    const kind = kindOf(value);
    entry.types.add(kind);
    if (Array.isArray(value)) {
      entry.lengths.push(value.length);
      if (value.length > 0) entry.seen += 1;
      if (depth < MAX_DEPTH) for (const item of value) visit(item, `${path}[]`, key, depth + 1);
      return;
    }
    if (kind === 'object') {
      entry.seen += 1;
      if (depth < MAX_DEPTH) for (const [name, child] of Object.entries(value as Record<string, unknown>)) visit(child, path ? `${path}.${name}` : name, name, depth + 1);
      return;
    }
    if (value !== null && value !== '') entry.seen += 1;
    const sample = maskValue(key, value);
    if (entry.samples.length < (entry.label ? 8 : 2) && !entry.samples.includes(sample)) entry.samples.push(sample);
  };
  visit(response, '', '', 0);
  return [...entries].filter(([path]) => path !== '').map(([path, entry]) => ({
    path, types: [...entry.types], seen: entry.seen, samples: entry.samples,
    ...(entry.lengths.length ? { lengths: [Math.min(...entry.lengths), Math.max(...entry.lengths)] as [number, number] } : {}),
  }));
}
