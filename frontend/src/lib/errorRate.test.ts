import { describe, expect, it } from 'vitest'
import { wasRead } from './errorRate'

describe('wasRead', () => {
  it('tells a reading from an imported text and from none', () => {
    expect(wasRead({ text: 'Anno', confidence: 0.9 })).toBe(true)
    expect(wasRead({ text: '', confidence: null })).toBe(true)
    expect(wasRead({ text: 'Anno', confidence: null })).toBe(false)
    expect(wasRead({ text: null, confidence: null })).toBe(false)
  })
})
