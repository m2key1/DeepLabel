import { describe, expect, it } from 'vitest'
import { storageFor } from './StorageFolder'

const storage = { home_free: 1, projects: [{ name: 'archive-0007', free: 1 }, { name: 'letters-0042', free: 1 }] }

describe('storageFor', () => {
  it('takes the folder of the project the run is charged to', () => {
    expect(storageFor(storage, 'letters-0042', null)).toBe('letters-0042')
  })
  it('takes the home folder for an account without a project folder', () => {
    expect(storageFor(storage, 'admin', null)).toBe('')
  })
  it('keeps a folder picked by hand, the home folder included', () => {
    expect(storageFor(storage, 'letters-0042', 'archive-0007')).toBe('archive-0007')
    expect(storageFor(storage, 'letters-0042', '')).toBe('')
  })
  it('drops a picked folder that is no longer offered', () => {
    expect(storageFor(storage, 'letters-0042', 'gone-0001')).toBe('letters-0042')
  })
})
