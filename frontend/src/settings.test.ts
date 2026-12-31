import { describe, expect, it } from 'vitest'
import { HOTKEY_ACTIONS, evictedBy, fixedUse, hotkeyDefaults, resolveHotkeys } from './settings'

const doubled = (hotkeys: Record<string, string>) =>
  HOTKEY_ACTIONS.filter((a) => evictedBy(hotkeys, a.id, hotkeys[a.id] ?? '').length > 0).map((a) => a.id)

describe('resolveHotkeys', () => {
  it('leaves the defaults as they are, with no key doubled or fixed', () => {
    const defaults = hotkeyDefaults()
    expect(resolveHotkeys({})).toEqual(defaults)
    expect(doubled(defaults)).toEqual([])
    expect(Object.values(defaults).filter((combo) => fixedUse(combo))).toEqual([])
  })

  it('takes a default off its command when a saved key already uses it', () => {
    const hotkeys = resolveHotkeys({ rotateCw: 'f' })
    expect(hotkeys.rotateCw).toBe('f')
    expect(hotkeys.focusShape).toBe('')
    expect(hotkeys.toolSelect).toBe('v')
  })

  it('keeps one of two saved commands on the same key', () => {
    const hotkeys = resolveHotkeys({ toolHand: 'b', rotateCw: 'b' })
    expect(hotkeys.toolHand).toBe('b')
    expect(hotkeys.rotateCw).toBe('')
  })

  it('lets the page viewer and the map editor share a key', () => {
    const hotkeys = resolveHotkeys({ rotateCw: 'b', mapReduce: 'b' })
    expect(hotkeys.rotateCw).toBe('b')
    expect(hotkeys.mapReduce).toBe('b')
  })

  it('brings renamed commands forward before comparing', () => {
    const hotkeys = resolveHotkeys({ mapDraw: 'f' })
    expect(hotkeys.toolDraw).toBe('f')
    expect(hotkeys.focusShape).toBe('')
  })

  it('drops a saved key that is fixed', () => {
    expect(resolveHotkeys({ toolHand: '1' }).toolHand).toBe('')
  })
})

describe('the transcript keys', () => {
  it('stay with a command that runs anywhere and had them first', () => {
    const hotkeys = resolveHotkeys({ goQueue: 'j' })
    expect(hotkeys.goQueue).toBe('j')
    expect(hotkeys.transcriptNext).toBe('')
    expect(hotkeys.transcriptPrev).toBe('k')
  })

  it('may be keys of the page viewer, which is never open beside the transcript', () => {
    const hotkeys = resolveHotkeys({})
    expect([hotkeys.lineDown, hotkeys.transcriptNext]).toEqual(['j', 'j'])
    expect([hotkeys.focusShape, hotkeys.readingRoom]).toEqual(['f', 'f'])
  })
})

describe('fixedUse', () => {
  it('knows the fixed keys, with or without modifiers', () => {
    expect(fixedUse('1')).toBe('picks a class')
    expect(fixedUse('ctrl+1')).toBe('picks a class')
    expect(fixedUse('shift+?')).toBe('shows the shortcuts')
    expect(fixedUse('+')).toBe('steps through stacked shapes')
    expect(fixedUse('shift++')).toBe('steps through stacked shapes')
    expect(fixedUse('ctrl+z')).toBe('undoes or redoes')
  })

  it('leaves the other keys free', () => {
    expect(['z', 'shift+z', 'f', 'f1', 'ctrl+f', '.', ''].map(fixedUse)).toEqual(Array(7).fill(undefined))
  })
})
