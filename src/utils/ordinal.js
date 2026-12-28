// 1 → "1st", 62 → "62nd", 13 → "13th"
export function ordinal(value) {
  const n = Math.round(value);
  const tens = Math.abs(n) % 100, ones = tens % 10;
  const end = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[ones] ?? 'th';
  return `${n}${end}`;
}
