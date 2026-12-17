import { describe, expect, it } from 'vitest'
import { reaches } from './roles'

describe('reaches', () => {
  it('follows the resource role hierarchy from admin down to viewer', () => {
    expect(reaches('editor', 'viewer')).toBe(true)
    expect(reaches('editor', 'editor')).toBe(true)
    expect(reaches('editor', 'manager')).toBe(false)
    expect(reaches('manager', 'editor')).toBe(true)
    expect(reaches('admin', 'manager')).toBe(true)
    expect(reaches('viewer', 'editor')).toBe(false)
  })

  it('refuses an unknown or unresolved role', () => {
    expect(reaches(undefined, 'viewer')).toBe(false)
    expect(reaches('member', 'viewer')).toBe(false)
  })
})
