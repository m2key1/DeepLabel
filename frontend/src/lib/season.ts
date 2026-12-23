export type Season = 'christmas' | 'new-year' | 'easter' | 'halloween'

/** Easter Sunday in the Gregorian calendar (Meeus/Jones/Butcher). */
export function easterSunday(year: number): Date {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const g = Math.floor((8 * b + 13) / 25)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const n = h + l - 7 * m + 114
  return new Date(year, Math.floor(n / 31) - 1, (n % 31) + 1)
}

/** What the date is close to, in the viewer's own time zone; null for most of the year. */
export function seasonOf(date: Date): Season | null {
  const day = (date.getMonth() + 1) * 100 + date.getDate()
  if (day >= 1201 && day <= 1226) return 'christmas'
  if (day >= 1230 || day <= 102) return 'new-year'
  if (day >= 1025 && day <= 1031) return 'halloween'
  const sunday = easterSunday(date.getFullYear())
  const from = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() - 7)
  const until = new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + 2)
  return date >= from && date < until ? 'easter' : null
}
