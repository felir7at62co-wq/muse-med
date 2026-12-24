/** One-based episode numbers in Chinese manuscripts and production instructions. */
const digits = '零一二三四五六七八九'
const units: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 }

function chineseNumber(number: number): string {
  let result = '', gap = false
  for (const unit of [1000, 100, 10, 1]) {
    const digit = Math.floor(number / unit) % 10
    if (digit === 0) { if (result) gap = true; continue }
    if (gap) result += '零'
    gap = false
    if (!(unit === 10 && digit === 1 && result === '')) result += digits.charAt(digit)
    result += unit === 1 ? '' : unit === 10 ? '十' : unit === 100 ? '百' : '千'
  }
  return result
}

/** Parse a complete positive Arabic or Chinese ordinal token.
 * @param token - Numeral token without the surrounding episode label.
 * @returns The episode index, or undefined for malformed or out-of-range numerals.
 */
export function episodeNumber(token: string): number | undefined {
  const normalized = token.replaceAll('〇', '零').replaceAll('两', '二')
  if (/^\d+$/u.test(normalized)) {
    const number = Number(normalized)
    return Number.isSafeInteger(number) && number > 0 ? number : undefined
  }
  if (!/^[零一二三四五六七八九十百千]+$/u.test(normalized)) return undefined
  if (!/[十百千]/u.test(normalized)) {
    const number = Number(normalized.split('').map(digit => digits.indexOf(digit)).join(''))
    return Number.isSafeInteger(number) && number > 0 ? number : undefined
  }
  let result = 0, digit = 0, previousUnit = 10000
  for (const character of normalized) {
    const unit = units[character]
    if (unit === undefined) digit = digits.indexOf(character)
    else {
      if (unit >= previousUnit) return undefined
      result += (digit || 1) * unit
      digit = 0; previousUnit = unit
    }
  }
  result += digit
  return normalized === chineseNumber(result) || result >= 10 && result < 20 && normalized === `一${chineseNumber(result)}`
    ? result : undefined
}
