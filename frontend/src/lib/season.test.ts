import { describe, expect, it } from 'vitest'
import { easterSunday, seasonOf } from './season'

const on = (year: number, month: number, day: number, hour = 12) => seasonOf(new Date(year, month - 1, day, hour))

describe('easterSunday', () => {
  it.each([[2024, 3, 31], [2025, 4, 20], [2026, 4, 5], [2027, 3, 28], [2038, 4, 25]])('%i: %i/%i', (year, month, day) => {
    expect(easterSunday(year)).toEqual(new Date(year, month - 1, day))
  })
})

describe('seasonOf', () => {
  it('starts and ends each season on its day', () => {
    expect([on(2026, 11, 30, 23), on(2026, 12, 1, 0), on(2026, 12, 26, 23), on(2026, 12, 27, 0)])
      .toEqual([null, 'christmas', 'christmas', null])
    expect([on(2026, 12, 29), on(2026, 12, 30), on(2027, 1, 1), on(2027, 1, 2, 23), on(2027, 1, 3, 0)])
      .toEqual([null, 'new-year', 'new-year', 'new-year', null])
    expect([on(2027, 10, 24), on(2027, 10, 25), on(2027, 10, 31, 23), on(2027, 11, 1, 0)])
      .toEqual([null, 'halloween', 'halloween', null])
  })

  it('follows Easter, from Palm Sunday to Easter Monday', () => {
    expect([on(2027, 3, 20, 23), on(2027, 3, 21, 0), on(2027, 3, 28), on(2027, 3, 29, 23), on(2027, 3, 30, 0)])
      .toEqual([null, 'easter', 'easter', 'easter', null])
  })
})
